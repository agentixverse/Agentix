// A thread on the old kit is a real MCP server (docs/reference/threads/gateway.mdx): the official client,
// not ours, talks to it over its real socket, and the host refuses what isn't the shape. The shipped threads
// moved to `agentix:thread` in build plan 6.2c; their old-kit versions are kept in fixtures/mcp-threads for
// these tests, which go with the old kit in 6.2e.
import { sandboxesWithKit } from "../src/sandbox/kit-host";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createBus } from "../src/infrastructure/bus";
import { migrate, openDatabase } from "../src/infrastructure/database";
import { createSandboxes, ThreadSaysNo, ThreadUnavailable, type Sandboxes, type Scope } from "../src/sandbox/sandboxes";
import { MCP_VERSION } from "../src/threads/mcp";
import { discoverReleases, installedRelease } from "../src/threads/releases";

const SHIPPED = join(import.meta.dir, "fixtures/mcp-threads");
const FIXTURES = join(import.meta.dir, "fixtures");
const worlds: { sb: Sandboxes; db: Database; clients: Client[] }[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    for (const c of w.clients) await c.close().catch(() => {});
    await w.sb.stopAll();
    w.db.close();
  }
});

/** A thread that answers with whatever `reply` says, past the handshake. */
const raw = (reply: string) => `export default { async fetch(request) {
  const { id, method, params } = await request.json();
  if (method === "server/discover") return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", supportedVersions: ["${MCP_VERSION}"], capabilities: {} } });
  return Response.json({ jsonrpc: "2.0", id, result: ${reply} });
} };`;

function world(extra: Record<string, string> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "agentix-mcp-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-mcp-th-"));
  for (const name of ["paper-dex", "paper-net"]) cpSync(join(SHIPPED, name), join(threads, name), { recursive: true });
  for (const [name, code] of Object.entries(extra)) {
    mkdirSync(join(threads, name, "logic"), { recursive: true });
    writeFileSync(join(threads, name, "logic/worker.js"), code);
    writeFileSync(join(threads, name, "agx.json"), JSON.stringify({ name, version: "1.0.0", author: "test", hosts: [], permissions: [], account: "A test thread.", capabilities: { simulated: true }, requires: { network: "paper@^1" }, reads: [{ name: "y", uri_template: "x://y", description: "A test read." }] }));
  }
  const db = openDatabase(join(dataDir, "agentix.db"));
  migrate(db);
  const log = () => {};
  discoverReleases(db, threads, dataDir, log);
  const bus = createBus({ log });
  const sb = sandboxesWithKit({ dataDir, db: () => db, log, bus }).sandboxes;
  const w = { sb, db, clients: [] as Client[] };
  worlds.push(w);
  const scope = (thread: string): Scope => ({ thread, orb_id: 0, sector_id: 0, release_hash: installedRelease(db, thread)!.hash });
  const client = async (thread: string) => {
    const { socket } = await sb.get(scope(thread));
    const transport = new StreamableHTTPClientTransport(new URL("http://thread/mcp"), { fetch: (url, init) => fetch(url, { ...init, unix: socket } as RequestInit) });
    const c = new Client({ name: "the-official-client", version: "1.0.0" }, { versionNegotiation: { mode: { pin: MCP_VERSION } } });
    await c.connect(transport);
    w.clients.push(c);
    return c;
  };
  return { ...w, scope, client };
}

describe("the official MCP client, on a thread on the old kit", () => {
  test("it connects, lists and reads paper-dex", async () => {
    const c = await world().client("paper-dex");
    expect(c.getNegotiatedProtocolVersion()).toBe(MCP_VERSION);
    expect(c.getServerCapabilities()?.resources).toBeDefined();
    expect(c.getServerVersion()?.name).toBe("paper-dex");
    expect((await c.listResources()).resources.map((r) => r.uri)).toEqual(["instruments://"]);
    expect((await c.listResourceTemplates()).resourceTemplates.map((t) => t.name)).toContain("Quote");
    const read = await c.readResource({ uri: "market://ETH/USDC/quote" });
    const content = read.contents[0] as { mimeType: string; text: string };
    expect(content.mimeType).toBe("application/json");
    expect(JSON.parse(content.text).simulated).toBe(true);
  });

  test("a read it can't answer is an error, and no such pair is null, not an error", async () => {
    const c = await world().client("paper-dex");
    await expect(c.readResource({ uri: "market://NOPE/USDC/quote" })).rejects.toThrow("No quote");
    const none = await c.readResource({ uri: "instruments://NOPE/USDC" });
    expect((none.contents[0] as { text: string }).text).toBe("null");
  });

  test("a read that returns nothing still answers: its text is null", async () => {
    const w = world({ "empty-ext": `import { serve } from "agentix:mcp";\nexport default serve({ name: "empty-ext", read() {} });` });
    expect((((await (await w.client("empty-ext")).readResource({ uri: "x://y" })).contents[0]) as { text: string }).text).toBe("null");
  });

  test("paper-net is a server that serves nothing", async () => {
    const w = world();
    expect((await (await w.client("paper-net")).listResources()).resources).toEqual([]);
  });
});

describe("a thread keeps the transport's rules", () => {
  const body = (method: string, params: object = {}, version: string = MCP_VERSION) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } });
  const post = async (socket: string, data: string, headers: Record<string, string>) => {
    const res = await fetch("http://thread/mcp", { method: "POST", body: data, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, unix: socket } as RequestInit);
    return { status: res.status, code: ((await res.json()) as { error?: { code: number } }).error?.code };
  };
  const good = (method: string, name?: string) => ({ "mcp-protocol-version": MCP_VERSION, "mcp-method": method, ...(name ? { "mcp-name": name } : {}) });

  test.each([
    ["no version header", body("server/discover"), { "mcp-method": "server/discover" }, 400, -32020],
    ["a header that disagrees with the body", body("server/discover"), { ...good("server/discover"), "mcp-protocol-version": "2025-11-25" }, 400, -32020],
    ["a version it doesn't speak", body("server/discover", {}, "1999-01-01"), { ...good("server/discover"), "mcp-protocol-version": "1999-01-01" }, 400, -32022],
    ["Mcp-Method saying something else", body("resources/read", { uri: "instruments://" }), good("tools/list", "instruments://"), 400, -32020],
    ["Mcp-Name saying something else", body("resources/read", { uri: "instruments://" }), good("resources/read", "market://ETH/USDC/quote"), 400, -32020],
    ["no Mcp-Name", body("resources/read", { uri: "instruments://" }), good("resources/read"), 400, -32020],
    ["a method it doesn't have", body("ping"), good("ping"), 404, -32601],
  ] as const)("%s is refused", async (_n, data, headers, status, code) => {
    const w = world();
    const { socket } = await w.sb.get(w.scope("paper-dex"));
    expect(await post(socket, data, headers as Record<string, string>)).toEqual({ status, code });
  });

  test("a name a header can't hold arrives in base64, and still matches", async () => {
    const w = world();
    const { socket } = await w.sb.get(w.scope("paper-dex"));
    const uri = "instruments://Ü/USDC";
    expect(await post(socket, body("resources/read", { uri }), good("resources/read", `=?base64?${Buffer.from(uri).toString("base64")}?=`))).toEqual({ status: 200, code: undefined });
    expect(await w.sb.read(w.scope("paper-dex"), uri)).toBeNull();
  });

  test("a tool's name can't reach the prototype, and the old handshake isn't answered: older clients go through the gateway", async () => {
    const w = world({ "tool-ext": `import { serve } from "agentix:mcp";\nexport default serve({ name: "tool-ext", tools: { ok: () => ({}) } });` });
    const reply: any = await w.sb.call(w.scope("tool-ext"), "tools/call", { name: "constructor", arguments: {} }).catch((e: any) => e);
    expect(reply.message).toContain("has no tool");
    const { socket } = await w.sb.get(w.scope("tool-ext"));
    const old = await fetch("http://thread/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } }), unix: socket } as RequestInit);
    expect(((await old.json()) as { error?: { code: number } }).error?.code).toBe(-32022);
  });

  test("a read that can't answer says its kind, and the host hears it", async () => {
    const w = world({ "wait-ext": `import { serve, Says } from "agentix:mcp";\nexport default serve({ name: "wait-ext", read() { throw new Says("wait", { kind: "rate_limited", retry_after_ms: 5 }); } });` });
    const why: any = await w.sb.read(w.scope("wait-ext"), "x://y").catch((e: any) => e);
    expect(why).toBeInstanceOf(ThreadSaysNo);
    expect(why.kind).toBe("rate_limited");
  });

  test("a tool that fails answers with isError, and says its kind", async () => {
    const w = world({ "tool-ext": `import { serve, Says } from "agentix:mcp";\nexport default serve({ name: "tool-ext", tools: { trade() { throw new Says("wait", { kind: "rate_limited", retry_after_ms: 5 }); }, bad() { throw new Error("broke"); }, ok: () => ({ fine: 1 }) } });` });
    const c = await w.client("tool-ext");
    const failed = (await c.callTool({ name: "trade", arguments: {} })) as { isError: boolean; structuredContent: unknown };
    expect(failed.isError).toBe(true);
    expect(failed.structuredContent).toEqual({ kind: "rate_limited", retry_after_ms: 5 });
    expect(((await c.callTool({ name: "ok", arguments: {} })) as { structuredContent: unknown }).structuredContent).toEqual({ fine: 1 });
    const call = (name: string) => w.sb.call(w.scope("tool-ext"), "tools/call", { name, arguments: {} });
    expect(await call("ok")).toEqual({ fine: 1 });
    const why: any = await call("trade").catch((e: any) => e);
    expect(why).toBeInstanceOf(ThreadSaysNo);
    expect(why.kind).toBe("rate_limited");
    expect(await call("bad").catch((e: any) => e)).toBeInstanceOf(ThreadUnavailable);
  });
});

describe("the host parses one shape", () => {
  const SHAPE = [
    ["raw data", `{ bid: "100", ask: "100" }`, "isn't one JSON"],
    ["no contents", `{ contents: [] }`, "isn't one JSON"],
    ["two contents", `{ contents: [{ mimeType: "application/json", text: "{}" }, { mimeType: "application/json", text: "{}" }] }`, "isn't one JSON"],
    ["another type", `{ contents: [{ mimeType: "text/plain", text: "{}" }] }`, "isn't one JSON"],
    ["a blob", `{ contents: [{ mimeType: "application/json", blob: "e30=" }] }`, "isn't one JSON"],
    ["text that isn't JSON", `{ contents: [{ mimeType: "application/json", text: "nope" }] }`, "isn't JSON"],
  ] as const;
  test.each(SHAPE)("a read answering %s is refused", async (_n, reply, says) => {
    const w = world({ "raw-ext": raw(reply) });
    const thrown: any = await w.sb.read(w.scope("raw-ext"), "x://y").catch((e: any) => e);
    expect(thrown).toBeInstanceOf(ThreadUnavailable);
    expect(thrown.message).toContain(says);
  });

  test("a read with its contents is plain data to everyone in the host", async () => {
    const w = world({ "raw-ext": raw(`{ contents: [{ mimeType: "application/json", text: '{"bid":"100"}' }] }`) });
    expect(await w.sb.read(w.scope("raw-ext"), "x://y")).toEqual({ bid: "100" });
  });

  test.each([
    ["raw data", `{ action_id: "a", state: "filled" }`, "no `content`"],
    ["text that isn't JSON", `{ content: [{ type: "text", text: "nope" }] }`, "isn't JSON"],
  ] as const)("a tool answering %s is refused", async (_n, reply, says) => {
    const w = world({ "raw-ext": raw(reply) });
    const thrown: any = await w.sb.call(w.scope("raw-ext"), "tools/call", { name: "trade", arguments: {} }).catch((e: any) => e);
    expect(thrown).toBeInstanceOf(ThreadUnavailable);
    expect(thrown.message).toContain(says);
  });

  test("a tool with only text is read from its text", async () => {
    const w = world({ "raw-ext": raw(`{ content: [{ type: "text", text: '{"state":"filled"}' }] }`) });
    expect(await w.sb.call(w.scope("raw-ext"), "tools/call", { name: "trade", arguments: {} })).toEqual({ state: "filled" });
  });

  test.each([
    ["an old version", `{ supportedVersions: ["2025-11-25"] }`],
    ["nothing it can read", `{ hello: 1 }`],
  ] as const)("a thread saying %s doesn't start", async (_n, says) => {
    const w = world({ "old-ext": `export default { async fetch(request) { const { id } = await request.json(); return Response.json({ jsonrpc: "2.0", id, result: ${says} }); } };` });
    await expect(w.sb.get(w.scope("old-ext"))).rejects.toThrow("doesn't speak MCP");
  });
});

describe("the kit", () => {
  test("no thread or fixture holds a copy: the sandbox supplies it", () => {
    const paths = [...globSync("*/logic/*.js", { cwd: SHIPPED }), ...globSync("*/*/logic/*.js", { cwd: FIXTURES })];
    expect(paths.length).toBeGreaterThan(15);
    // A thread's own helpers are its business. A copy of the kit, under any name, would carry its protocol version.
    for (const p of paths) expect(readFileSync(join(p.split("/").length > 3 ? FIXTURES : SHIPPED, p), "utf8")).not.toContain(MCP_VERSION);
  });

  test("it speaks the host's version", () => {
    expect(readFileSync(join(import.meta.dir, "../src/threads/kit/mcp.ts"), "utf8")).toContain(`PROTOCOL = "${MCP_VERSION}"`);
  });

  test("a thread can't reach anyone's binding through it", async () => {
    const w = world({ "look-ext": `import * as kit from "agentix:mcp";\nimport { serve } from "agentix:mcp";\nexport default serve({ name: "look-ext", read: () => Object.keys(kit).sort() });` });
    expect(await w.sb.read(w.scope("look-ext"), "x://y")).toEqual(["PROTOCOL", "Says", "assetsFrom", "assetsKey", "assetsPath", "assetsSubject", "sameAssets", "serve"]);
  });
});
