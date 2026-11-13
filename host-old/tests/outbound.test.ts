// A thread's way out (docs/reference/threads/hosts.mdx). Real workerd, against servers on this machine.
// It is workerd's own rule that decides: these tests hold us to handing it the right one.
import { sandboxesWithKit } from "../src/sandbox/kit-host";
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBus } from "../src/infrastructure/bus";
import { loadConfig } from "../src/infrastructure/config";
import { migrate, openDatabase } from "../src/infrastructure/database";
import { workerdConfig } from "../src/sandbox/config";
import { createSandboxes, type Sandboxes } from "../src/sandbox/sandboxes";
import { Manifest } from "../src/threads/manifest";
import { discoverReleases, installedRelease } from "../src/threads/releases";
import { scan } from "../src/threads/scan";

const worlds: { sb: Sandboxes; db: Database; stop?: () => void }[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    w.stop?.();
    await w.sb.stopAll();
    w.db.close();
  }
});

// Asks for whatever it is told, and says what happened. The address is never in its code.
const CALLER = `import { serve } from "agentix:mcp";
export default serve({ name: "out-ext",
  async read(uri) {
    const to = decodeURIComponent(uri.slice("go://".length));
    try {
      const r = await fetch(to, to.includes("/ws") ? { headers: { Upgrade: "websocket" } } : {});
      return { reached: r.webSocket ? "websocket" : await r.text() };
    } catch (e) { return { failed: e.message.slice(0, 80) }; }
  },
});`;

function world(o: { devMode?: boolean; offline?: boolean; hosts?: string[]; trusted?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "agentix-out-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-out-th-"));
  mkdirSync(join(threads, "out-ext/logic"), { recursive: true });
  writeFileSync(join(threads, "out-ext/logic/worker.js"), CALLER);
  writeFileSync(join(threads, "out-ext/agx.json"), JSON.stringify({ name: "out-ext", version: "1.0.0", author: "t", hosts: o.hosts ?? [], permissions: [], capabilities: { simulated: true }, requires: { network: "paper@^1" }, reads: [{ name: "go", uri_template: "go://{to}", description: "Goes." }] }));
  const db = openDatabase(join(dataDir, "agentix.db"));
  migrate(db);
  discoverReleases(db, threads, dataDir, () => {});
  // A flagged release waits for you; these tests are about what it can reach once you say yes.
  db.run("UPDATE thread_registry SET state = 'installed' WHERE name = 'out-ext'");
  const bus = createBus({ log: () => {} });
  const sb = sandboxesWithKit({ dataDir, db: () => db, log: () => {}, bus, ...(o.devMode ? { devMode: true } : {}), ...(o.offline ? { offline: true } : {}) }).sandboxes;
  const marker = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req, s) { if (new URL(req.url).pathname === "/ws" && s.upgrade(req)) return; return new Response("LOCAL-MARKER"); }, websocket: { message() {} } });
  const w = { sb, db, stop: () => marker.stop(true) };
  worlds.push(w);
  const scope = { thread: "out-ext", orb_id: 0, sector_id: 0, release_hash: installedRelease(db, "out-ext")!.hash };
  const go = (to: string) => sb.readAt(scope, `go://${encodeURIComponent(to)}`) as Promise<{ reached?: string; failed?: string }>;
  return { ...w, go, port: marker.port, scope };
}

const PUBLIC = ["https://api.example.com"];

describe("what a thread reaches", () => {
  test("no hosts: nothing at all, in either mode", async () => {
    for (const devMode of [false, true]) {
      const w = world({ devMode });
      expect((await w.go(`http://127.0.0.1:${w.port}/`)).reached).toBeUndefined();
      await w.sb.stopAll();
    }
  });

  test("with hosts: never your machine or network, by address or by a name that points there", async () => {
    const w = world({ hosts: PUBLIC });
    for (const to of [`http://127.0.0.1:${w.port}/`, `http://localhost:${w.port}/`, "http://10.0.0.1/", "http://192.168.0.1/", "http://169.254.169.254/latest/meta-data/"]) {
      const said = await w.go(to);
      expect([to, said.reached]).toEqual([to, undefined]);
    }
  });

  test("a local address it declared is refused outside dev mode too", async () => {
    const w = world({ hosts: ["http://127.0.0.1:9"] });
    expect((await w.go(`http://127.0.0.1:${w.port}/`)).reached).toBeUndefined();
  });

  test("dev mode opens your machine to a thread with hosts", async () => {
    const w = world({ devMode: true, hosts: PUBLIC });
    expect((await w.go(`http://127.0.0.1:${w.port}/`)).reached).toBe("LOCAL-MARKER");
    expect((await w.go(`http://localhost:${w.port}/`)).reached).toBe("LOCAL-MARKER");
    expect((await w.go(`http://127.0.0.1:${w.port}/ws`)).reached).toBe("websocket");
  });

  test("offline reaches nothing, even in dev mode: how agx test sees a venue down", async () => {
    const w = world({ devMode: true, offline: true, hosts: PUBLIC });
    expect((await w.go(`http://127.0.0.1:${w.port}/`)).reached).toBeUndefined();
  });

  test("a call that fails is one the thread catches, and the sandbox stays up", async () => {
    const w = world({ devMode: true, hosts: PUBLIC });
    expect((await w.go("http://no-such-host.invalid/")).failed).toBeTruthy();
    expect((await w.go(`http://127.0.0.1:1/`)).failed).toBeTruthy();
    expect((await w.go(`http://127.0.0.1:${w.port}/`)).reached).toBe("LOCAL-MARKER");
  });

  test("dev mode is the host's, read at each start, and in no release", () => {
    expect(loadConfig({ AGENTIX_DEV_MODE: "1" }).devMode).toBe(true);
    expect(loadConfig({}).devMode).toBe(false);
    expect(loadConfig({ AGENTIX_DEV_MODE: "true" }).devMode).toBe(false);
  });

  test("the config says just what each gets", () => {
    const of = (outbound: "public" | "dev" | null) => workerdConfig({ modules: ["worker.js"], socket: "s", hostSocket: null, bindings: [], outbound });
    expect(of(null)).toContain('globalOutbound = "blocked"');
    expect(of(null)).not.toContain('name = "out"');
    expect(of("public")).toContain('allow = ["public"]');
    expect(of("public")).toContain('globalOutbound = "out"');
    expect(of("public")).toContain("trustBrowserCas = true");
    expect(of("dev")).toContain('allow = ["public", "private", "local"]');
  });
});

describe("what you see at install", () => {
  const report = (hosts: string[], code = "", capabilities: object = {}) => scan(Manifest.parse({ name: "t", version: "1.0.0", author: "t", permissions: capabilities && "credentials" in capabilities ? ["secrets"] : [], hosts, ...("credentials" in capabilities ? { network: { id: "n", custody: "thread" }, publishes: ["statement.{orb}"], subscribes: ["schedule.recheck"], account: "A test." } : { requires: { network: "n@^1" } }), capabilities: { simulated: true, ...("credentials" in capabilities ? { statement: {} } : {}), ...capabilities } }), { "logic/worker.js": code }).flags;

  test.each([
    ["https to a name", "https://api.example.com", []],
    ["plain http", "http://data.example.org", ["isn't encrypted"]],
    ["local, by name", "http://localhost:8545", ["only works in dev mode"]],
    ["local, by address", "http://127.0.0.1:8545", ["only works in dev mode"]],
    ["your network", "http://192.168.1.5", ["only works in dev mode"]],
    ["your network, 172", "http://172.20.0.5", ["only works in dev mode"]],
    ["not your network, 172", "https://172.32.0.5", ["has no name"]],
    ["a raw address", "https://8.8.8.8", ["has no name"]],
    ["plain http to a raw address", "http://8.8.8.8", ["isn't encrypted", "has no name"]],
    ["an IPv6 address", "https://[2001:db8::1]", ["has no name"]],
    ["a local IPv6 address", "http://[::1]:8545", ["only works in dev mode"]],
  ] as const)("%s", (_n, host, says) => {
    const flags = report([host]);
    expect(flags).toHaveLength(says.length);
    for (const s of says) expect(flags.some((f) => f.includes(s))).toBe(true);
  });

  test("plain http on a thread that holds your login says so", () => {
    expect(report(["http://data.example.org"], "", { credentials: { kinds: ["api_key"] } }).some((f) => f.includes("your login could travel"))).toBe(true);
    expect(report(["https://data.example.org"], "", { credentials: { kinds: ["api_key"] } })).toEqual([]);
  });

  test("an address in the code the manifest doesn't list is flagged, by origin", () => {
    expect(report(["https://a.example"], 'fetch("https://a.example/v1")')).toEqual([]);
    expect(report(["https://a.example"], 'new WebSocket("wss://a.example/s")')).toEqual([]);
    expect(report(["https://a.example"], 'fetch("http://a.example/v1")')).toEqual(["logic/worker.js: undeclared address http://a.example"]);
    expect(report(["https://a.example"], 'fetch("https://a.example:8443/")')).toEqual(["logic/worker.js: undeclared address https://a.example:8443"]);
    expect(report(["https://a.example"], 'new WebSocket("wss://b.example/s")')).toEqual(["logic/worker.js: undeclared address https://b.example"]);
  });

  test("the report says what it can't see", () => {
    expect(scan(Manifest.parse({ name: "t", version: "1.0.0", author: "t", permissions: [], hosts: [], requires: { network: "n@^1" } }), {}).not_checked.join(" ")).toContain("nothing stops one reaching any public address");
  });
});
