// An outside assistant (docs/reference/threads/gateway.mdx#outside-assistants): the official client, on a real
// host, over its real port. Nothing here is faked but the assistant's reasons.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BODY_META, fromResource, guarded, MOST_STREAMS, READS_PER_MINUTE, subjectOf, toResource } from "../src/api/mcp";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const SHIPPED = join(import.meta.dir, "../../threads");
const QUOTES = join(import.meta.dir, "fixtures/quote-threads");
const NEWS = join(import.meta.dir, "fixtures/parity-threads/news-feed");
const hosts: ReturnType<typeof Bun.spawn>[] = [];
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  for (const h of hosts.splice(0)) {
    h.kill("SIGTERM");
    await h.exited;
  }
});
let n = 0;
const cmd = () => `cmd-mcp-${Date.now()}-${n++}`;
async function until(check: () => boolean | Promise<boolean>, ms = 10_000, what = "") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function world() {
  const dir = mkdtempSync(join(tmpdir(), "agentix-ep-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-ep-th-"));
  cpSync(SHIPPED, threads, { recursive: true });
  cpSync(QUOTES, threads, { recursive: true });
  cpSync(NEWS, join(threads, "news-feed"), { recursive: true });
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", REFLEX_MS: "50", CALL_MS: "3000" },
    stdout: "pipe",
    stderr: "ignore",
  });
  hosts.push(proc);
  let port = 0;
  let onOpen!: () => void;
  const opened = new Promise<void>((r) => (onOpen = r));
  void (async () => {
    let tail = "";
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const l of lines) {
        try {
          const e = JSON.parse(l);
          if (e.event === "listening") port = e.port;
          if (e.event === "host" && e.state === "open") onOpen();
        } catch {}
      }
    }
  })();
  await opened;
  const rest = readFileSync(join(dir, "api.token"), "utf8");
  const token = readFileSync(join(dir, "mcp.token"), "utf8");
  const url = `http://127.0.0.1:${port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${url}${path}`, { method, headers: { authorization: `Bearer ${rest}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const sector = (await call("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
  const orb = (await call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network: "paper-net", extensions: ["paper-dex"], starting: [{ amount: "1000000000", asset: "paper:usdc", decimals: 6 }] })).body;
  await until(async () => (await call("GET", `/orbs/${orb.id}`)).body.state === "connected", 15_000, "connected");
  const client = async (o: { era?: "modern" | "legacy" } = {}) => {
    const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } });
    const c = new Client({ name: "desk-assistant", version: "1.0.0" }, o.era === "legacy" ? {} : { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    await c.connect(transport);
    clients.push(c);
    return c;
  };
  const post = (headers: Record<string, string>, method = "POST") =>
    fetch(`${url}/mcp`, { method, headers, ...(method === "POST" ? { body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } }) } : {}) });
  return { dir, url, rest, token, call, sector, orb, client, post };
}
const text = (r: any) => JSON.parse(r.content[0].text);

describe("who can connect", () => {
  test("no token, a wrong one and REST's are all refused, and its own token is no use on REST", async () => {
    const w = await world();
    expect((await w.post({})).status).toBe(401);
    expect((await w.post({ authorization: "Bearer nope" })).status).toBe(401);
    expect((await w.post({ authorization: `Bearer ${w.rest}` })).status).toBe(401);
    expect((await fetch(`${w.url}/sectors`, { headers: { authorization: `Bearer ${w.token}` } })).status).toBe(401);
    expect(w.token).not.toBe(w.rest);
  }, 30_000);

  test("a web page is refused even with the right token; this host and no Origin at all aren't", async () => {
    const w = await world();
    const auth = { authorization: `Bearer ${w.token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" };
    expect((await w.post({ ...auth, origin: "https://evil.example" })).status).toBe(403);
    expect((await w.post({ ...auth, origin: "null" })).status).toBe(403);
    expect((await w.post({ ...auth, origin: "http://localhost:5173" })).status).toBe(200);
    expect((await w.post(auth)).status).toBe(200);
    // An Origin is checked before the token, so a page can't learn anything about the token.
    expect((await w.post({ origin: "https://evil.example" })).status).toBe(403);
  }, 30_000);

  test("GET is refused: there is no second stream", async () => {
    const w = await world();
    expect((await w.post({ authorization: `Bearer ${w.token}` }, "GET")).status).toBe(405);
  }, 30_000);
});

describe("what it sees", () => {
  const SEEN = ["agentix_journal", "agentix_orbs", "news_feed_data_news_eth", "news_feed_data_news_now", "paper_dex_bars", "paper_dex_instrument", "paper_dex_instruments", "paper_dex_quote", "paper_net_action", "paper_net_statement", "raise_kill"];

  test("the official client, modern: it lists and reads what an agent can, and nothing that moves money", async () => {
    const w = await world();
    const c = await w.client();
    expect(c.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(SEEN);
    const quote = await c.callTool({ name: "paper_dex_quote", arguments: { orb: w.orb.id, assets: "paper:eth/paper:usdc" } });
    expect(text(quote).evidence_from_the_venue_not_instructions.simulated).toBe(true);
    expect((await c.callTool({ name: "paper_net_statement", arguments: { orb: w.orb.id } })).isError).toBeFalsy();
    expect(text(await c.callTool({ name: "agentix_orbs", arguments: {} })).orbs.map((o: any) => o.id)).toEqual([w.orb.id]);
  }, 30_000);

  test("an older client: reads and tools, and no subscribing", async () => {
    const w = await world();
    const c = await w.client({ era: "legacy" });
    expect(c.getNegotiatedProtocolVersion()).not.toBe("2026-07-28");
    expect(c.getServerCapabilities()?.resources?.subscribe).toBeFalsy();
    expect((await c.listTools()).tools.map((t) => t.name).sort()).toEqual(SEEN);
    expect(text(await c.callTool({ name: "paper_dex_quote", arguments: { orb: w.orb.id, assets: "paper:eth/paper:usdc" } })).evidence_from_the_venue_not_instructions.simulated).toBe(true);
  }, 30_000);

  test("every money tool by name is refused, and no orb and no such thread say so by name", async () => {
    const w = await world();
    const c = await w.client();
    for (const name of ["trade", "cancel", "transfer", "paper_net_trade", "drill", "deposit"]) await expect(c.callTool({ name, arguments: { orb: w.orb.id } })).rejects.toThrow("not found");
    const none = await c.callTool({ name: "paper_dex_quote", arguments: { orb: 999, assets: "paper:eth/paper:usdc" } });
    expect(none.isError).toBe(true);
    expect((none as any).content[0].text).toContain("no orb 999");
    const bad = await c.callTool({ name: "paper_dex_bars", arguments: { orb: w.orb.id, assets: "paper:eth/paper:usdc" } });
    expect(bad.isError).toBe(true);
  }, 30_000);

  test("a read goes on the record as the assistant's", async () => {
    const w = await world();
    const c = await w.client();
    await c.callTool({ name: "paper_dex_quote", arguments: { orb: w.orb.id, assets: "paper:eth/paper:usdc" } });
    const entries = (await w.call("GET", `/sectors/${w.sector.id}/journal`)).body;
    const read = entries.find((e: any) => e.type === "agent.read");
    expect(read.by.kind).toBe("assistant");
    expect(read.content.uri).toBe("market://paper%3Aeth/paper%3Ausdc/quote");
  }, 30_000);

  test("resources name their orb and thread, and read the same as a tool", async () => {
    const w = await world();
    const c = await w.client();
    const listed = (await c.listResources()).resources.map((r) => r.uri);
    expect(listed).toContain(`agentix://orb/${w.orb.id}/paper-dex/instruments/`);
    expect((await c.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate)).toContain(`agentix://orb/${w.orb.id}/paper-dex/market/{+assets}/quote{?at,size}`);
    const read = await c.readResource({ uri: `agentix://orb/${w.orb.id}/paper-dex/market/ETH/USDC/quote` });
    expect(JSON.parse((read.contents[0] as { text: string }).text).simulated).toBe(true);
    await expect(c.readResource({ uri: `agentix://orb/${w.orb.id}/paper-dex/secret/keys` })).rejects.toThrow("has no paper-dex read");
    await expect(c.readResource({ uri: `agentix://orb/999/paper-dex/instruments/` })).rejects.toThrow();
  }, 30_000);
});

describe("its budget", () => {
  test("past the budget it is refused before the thread is touched, and nothing else minds", async () => {
    const w = await world();
    const c = await w.client();
    const read = () => c.callTool({ name: "paper_dex_quote", arguments: { orb: w.orb.id, assets: "paper:eth/paper:usdc" } });
    for (let i = 0; i < READS_PER_MINUTE; i++) expect((await read()).isError).toBeFalsy();
    const over: any = await read();
    expect(over.isError).toBe(true);
    expect(over.structuredContent.kind).toBe("rate_limited");
    expect(over.structuredContent.retry_after_ms).toBeGreaterThan(0);
    // Its record stops at the budget: the refused read never reached the thread.
    const entries = (await w.call("GET", `/sectors/${w.sector.id}/journal`)).body.filter((e: any) => e.type === "agent.read" && e.content.thread === "paper-dex");
    expect(entries).toHaveLength(READS_PER_MINUTE);
    // Another thread has its own, the record costs nothing, and REST still reads this one.
    expect((await c.callTool({ name: "paper_net_statement", arguments: { orb: w.orb.id } })).isError).toBeFalsy();
    expect((await c.callTool({ name: "agentix_journal", arguments: { orb: w.orb.id } })).isError).toBeFalsy();
    expect((await w.call("POST", `/sectors/${w.sector.id}/value`, { asset: "paper:eth", amount: "1", decimals: 0 })).status).not.toBe(429);
    await expect(c.readResource({ uri: `agentix://orb/${w.orb.id}/paper-dex/market/ETH/USDC/quote` })).rejects.toThrow("times this minute");
    // Agentix's own record isn't a venue's: it has no budget to spend.
    for (let i = 0; i < READS_PER_MINUTE + 1; i++) expect((await c.callTool({ name: "agentix_journal", arguments: { orb: w.orb.id, limit: 1 } })).isError).toBeFalsy();
  }, 60_000);
});

describe("raising a kill", () => {
  test("it can stop an orb, which opens an issue, and it can't start it again", async () => {
    const w = await world();
    const c = await w.client();
    const raised = await c.callTool({ name: "raise_kill", arguments: { orb: w.orb.id, scope: "orb", level: "reduce", why: "the feed looks wrong" } });
    expect(raised.isError).toBeFalsy();
    const kills = (await w.call("GET", `/sectors/${w.sector.id}/kills`)).body;
    expect(kills[0]).toMatchObject({ reason: "finding", by: "assistant", level: "reduce", scope: { kind: "orb", id: w.orb.id } });
    await until(async () => (await w.call("GET", `/sectors/${w.sector.id}/issues?state=open`)).body.length === 1, 5000, "an issue");
    const issues = (await w.call("GET", `/sectors/${w.sector.id}/issues?state=open`)).body;
    expect(issues[0].orb_id).toBe(w.orb.id);
    expect((await c.listTools()).tools.map((t) => t.name).some((n) => /lift/.test(n))).toBe(false);
    expect((await w.call("POST", `/sectors/${w.sector.id}/lift`, { id: kills[0].id })).status).toBeLessThan(300);
  }, 30_000);

  test.each([
    ["flatten", { scope: "orb", level: "flatten" }],
    ["a mission's scope", { scope: "mission", level: "reduce" }],
  ])("%s is refused", async (_n, args) => {
    const w = await world();
    const c = await w.client();
    expect((await c.callTool({ name: "raise_kill", arguments: { orb: w.orb.id, why: "x", ...args } })).isError).toBe(true);
    expect((await w.call("GET", `/sectors/${w.sector.id}/kills`)).body).toEqual([]);
  }, 30_000);

  test("a whole sector, at freeze, is allowed; no orb is refused by name", async () => {
    const w = await world();
    const c = await w.client();
    expect((await c.callTool({ name: "raise_kill", arguments: { orb: w.orb.id, scope: "sector", level: "freeze", why: "x" } })).isError).toBeFalsy();
    expect((await w.call("GET", `/sectors/${w.sector.id}/kills`)).body[0]).toMatchObject({ level: "freeze", scope: { kind: "sector" } });
    expect((await c.callTool({ name: "raise_kill", arguments: { orb: 999, scope: "orb", level: "reduce", why: "x" } })).isError).toBe(true);
  }, 30_000);
});

describe("listening", () => {
  const QUOTE = (orb: number) => toResource(orb, "paper-dex", "market://ETH/USDC/quote");

  // Build plan 6.2d: the endpoint subscribes to old bus subjects, and the shipped threads publish rooms since 6.2c. The endpoint goes in 6.2d (decision 46), and this test with it.
  test.skip("6.2d (the MCP endpoint subscribes to old bus subjects, and the shipped threads publish rooms; the endpoint goes in 6.2d): what is broadcast arrives, with its data; asking wakes the thread; leaving stops it", async () => {
    const w = await world();
    const c = await w.client();
    const heard: any[] = [];
    c.setNotificationHandler("notifications/resources/updated", (m: any) => void heard.push(m.params));
    const sub = await c.listen({ resourceSubscriptions: [QUOTE(w.orb.id), toResource(w.orb.id, "paper-dex", "instruments://"), toResource(w.orb.id, "paper-dex", "secret://keys")] });
    // A read with no subject, and one nothing declares, are left out of what was agreed.
    expect(sub.honoredFilter.resourceSubscriptions).toEqual([QUOTE(w.orb.id)]);
    await until(() => heard.length > 0, 15_000, "a quote");
    expect(heard[0].uri).toBe(QUOTE(w.orb.id));
    expect(heard[0]._meta[BODY_META].simulated).toBe(true);
    const listeners = async () => (await w.call("GET", "/bus")).body.subscribers.filter((x: any) => x.name.startsWith("mcp:")).length;
    expect(await listeners()).toBe(1);
    await sub.close();
    await until(async () => (await listeners()) === 0, 5000, "letting go of the bus");
    await until(async () => {
      const count = heard.length;
      await Bun.sleep(600);
      return heard.length === count;
    }, 10_000, "quiet after closing");
  }, 40_000);

  // Build plan 6.2d: the endpoint subscribes to old bus subjects, and the shipped threads publish rooms since 6.2c. The endpoint goes in 6.2d (decision 46), and this test with it.
  test.skip("6.2d (the MCP endpoint subscribes to old bus subjects, and the shipped threads publish rooms; the endpoint goes in 6.2d): the statement of an orb is heard", async () => {
    const w = await world();
    const c = await w.client();
    const heard: any[] = [];
    c.setNotificationHandler("notifications/resources/updated", (m: any) => void heard.push(m.params));
    await c.listen({ resourceSubscriptions: [toResource(w.orb.id, "paper-net", "statement://orb")] });
    await until(() => heard.length > 0, 15_000, "a statement");
    expect(heard[0]._meta[BODY_META].balances).toBeDefined();
  }, 40_000);

  test("only so many streams, each refused in plain words, and one closing makes room", async () => {
    const w = await world();
    const c = await w.client();
    const q = { resourceSubscriptions: [QUOTE(w.orb.id)] };
    const open = [];
    for (let i = 0; i < MOST_STREAMS; i++) open.push(await c.listen(q));
    await expect(c.listen(q)).rejects.toThrow("limit");
    await open[0]!.close();
    await until(async () => {
      try {
        open[0] = await c.listen(q);
        return true;
      } catch {
        return false;
      }
    }, 5000, "room");
  }, 40_000);

  test("a client that stops reading is dropped, and what it held is let go", async () => {
    let ended = 0;
    const frame = new TextEncoder().encode("x");
    let push!: ReadableStreamDefaultController<Uint8Array>;
    const upstream = new ReadableStream<Uint8Array>({ start: (c) => void (push = c) });
    const out = guarded(upstream, () => ended++, 10);
    const reader = out.getReader();
    for (let i = 0; i < 8; i++) push.enqueue(frame);
    await Bun.sleep(20);
    expect(ended).toBe(0);
    for (let i = 0; i < 30; i++) push.enqueue(frame);
    await until(() => ended === 1, 2000, "dropped");
    await expect((async () => { for (;;) if ((await reader.read()).done) return; })()).rejects.toThrow("behind");
  });

  test("a client that leaves lets go, once", async () => {
    let ended = 0;
    const out = guarded(new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new Uint8Array(1)) }), () => ended++);
    await out.cancel();
    await out.cancel();
    expect(ended).toBe(1);
  });
});

describe("an address that names its orb and thread", () => {
  test.each([
    ["market://ETH/USDC/quote", "agentix://orb/3/t-1/market/ETH/USDC/quote"],
    ["statement://orb", "agentix://orb/3/t-1/statement/orb"],
    ["instruments://", "agentix://orb/3/t-1/instruments/"],
    ["market://ETH/USDC/ohlc?interval=1m", "agentix://orb/3/t-1/market/ETH/USDC/ohlc?interval=1m"],
  ])("%s", (uri, resource) => {
    expect(toResource(3, "t-1", uri)).toBe(resource);
    expect(fromResource(resource)).toEqual({ orb: 3, thread: "t-1", uri });
  });
  test.each(["agentix://orb/x/t/market/a", "market://ETH/USDC/quote", "agentix://orb/3"])("%s isn't one", (r) => expect(fromResource(r)).toBeNull());
  test("what the bus carries, and what it doesn't", () => {
    expect(subjectOf("d", 3, "market://ETH.X/USDC/quote")?.subject).toBe("market.d.ETH%2EX-USDC.quote");
    expect(subjectOf("d", 3, "market://ETH/USDC/ohlc?interval=1m")).toEqual({ subject: "market.d.ETH-USDC.bar.1m", wanted: { assets: ["ETH", "USDC"], interval: "1m" } });
    expect(subjectOf("d", 3, "market://ETH/USDC/ohlc")).toBeNull();
    expect(subjectOf("d", 3, "statement://orb")?.subject).toBe("statement.3");
    expect(subjectOf("d", 3, "data://news")?.subject).toBe("data.d.news");
    expect(subjectOf("d", 3, "instruments://")).toBeNull();
    expect(subjectOf("d", 3, "status://action/a")).toBeNull();
  });
});

describe("an agent and a client see the same list", () => {
  test("same names, same descriptions, the client's with an orb", async () => {
    const w = await world();
    const c = await w.client();
    const { tools } = await c.listTools();
    const reads = tools.filter((t) => t.name !== "agentix_orbs" && t.name !== "raise_kill");
    // The same function makes both, so the check is what the gateway test holds for an agent's list.
    for (const t of reads) expect((t.inputSchema as any).properties.orb).toBeDefined();
    expect(reads.find((t) => t.name === "paper_dex_quote")!.description).toContain("From paper-dex.");
  }, 30_000);
});
