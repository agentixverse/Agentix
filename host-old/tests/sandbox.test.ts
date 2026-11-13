// Flow 03: real workerd, real migrations. These are the old app's actual exploits (reviews 07
// and 16). Each one worked there and must be a refusal here. Mocks are never allowed for this
// boundary, so nothing here fakes workerd.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openDatabase } from "../src/infrastructure/database";
import { mcpRequest } from "../src/threads/mcp";
import { callSubject, createSandboxes, STORE_QUOTA_BYTES, storeRoute, ThreadUnavailable, type Sandboxes, type Scope } from "../src/sandbox/sandboxes";
import { byHash, discoverReleases, installedRelease, listReleases, trustRelease } from "../src/threads/releases";
import { Manifest } from "../src/threads/manifest";
import { createOrb } from "../src/tradespace/orbs";
import { createSector } from "../src/tradespace/sectors";
import { createBus, type Bus, type Message } from "../src/infrastructure/bus";
import { createRooms, type RoomMessage, type Rooms } from "../src/infrastructure/rooms";
import { CallFailed, CallRefused, createTools, type Tools } from "../src/infrastructure/tools";
import { createGates } from "../src/infrastructure/gate";
import { declaredRooms, declaredTool, deliverTool } from "../src/infrastructure/declared";

const REPO_THREADS = join(import.meta.dir, "../../threads");

// A thread that tries things, and reports what happened instead of hiding it.
const PROBE = `
const rpc = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/bus") {
      const m = await request.json();
      for (;;) {
        const { data, version } = await env.storage.read();
        if (await env.storage.write({ ...data, delivered: [...(data.delivered ?? []), m.subject] }, version)) return new Response(null, { status: 204 });
      }
    }
    const { id, method, params } = await request.json();
    if (method === "server/discover") return rpc(id, { result: { supportedVersions: ["2026-07-28"] } });
    if (method === "probe/env") return rpc(id, { result: { keys: Object.keys(env), scope: env.SCOPE, process: typeof process } });
    if (method === "probe/fetch") {
      try { const r = await fetch(params.to); return rpc(id, { result: { reached: await r.text() } }); }
      catch (e) { return rpc(id, { result: { blocked: true } }); }
    }
    if (method === "probe/host") {
      if (!env.storage) return rpc(id, { result: { nobinding: true } });
      try {
        if (params.method !== "PUT") return rpc(id, { result: { status: 200, text: JSON.stringify((await env.storage.read()).data) } });
        const version = params.ifMatch ?? (await env.storage.read()).version;
        const wrote = await env.storage.write(JSON.parse(params.body), version);
        return rpc(id, { result: { status: wrote ? 204 : 412 } });
      } catch (e) {
        return rpc(id, { result: { status: Number(/\d+/.exec(e.message)?.[0]), text: e.message } });
      }
    }
    if (method === "probe/publish") {
      if (!env.bus) return rpc(id, { result: { nobinding: true } });
      try {
        await env.bus.publish(params.subject, "probe", params.body ?? {}, params.more ?? {});
        return rpc(id, { result: { published: true } });
      } catch (e) {
        return rpc(id, { result: { refused: e.message } });
      }
    }
    if (method === "probe/delivered") return rpc(id, { result: (await env.storage.read()).data.delivered ?? [] });
    if (method === "probe/sleep") { await new Promise((r) => setTimeout(r, params.ms)); return rpc(id, { result: {} }); }
    if (method === "resources/read") return rpc(id, { result: { contents: [{ uri: params.uri, mimeType: "application/json", text: JSON.stringify({ as_of: 1, balances: [{ amount: params?.bad ? "1e18" : "5", asset: "paper:usdc", decimals: 6 }] }) }] } });
    return rpc(id, { error: { message: "no such method" } });
  },
};`;

function writeThread(threads: string, name: string, manifest: object, code = PROBE) {
  mkdirSync(join(threads, name, "logic"), { recursive: true });
  writeFileSync(join(threads, name, "logic/worker.js"), code);
  writeFileSync(
    join(threads, name, "agx.json"),
    JSON.stringify({ name, version: "1.0.0", author: "test", hosts: [], permissions: [], account: "A test thread.", capabilities: { simulated: true, ...("network" in manifest ? { statement: {} } : {}) }, ...manifest, ...("network" in manifest ? { publishes: ["statement.{orb}", ...((manifest as { publishes?: string[] }).publishes ?? [])], subscribes: ["schedule.recheck", ...((manifest as { subscribes?: string[] }).subscribes ?? [])] } : {}) })
  );
}

type World = { dataDir: string; threads: string; db: Database; sandboxes: Sandboxes; bus: Bus; rooms: Rooms; tools: Tools; scope(thread: string, orb: number): Scope; scope2(thread: string, orb: number, sectorId: number): Scope; orb(name: string): number; logs: object[] };
const worlds: World[] = [];
const toStop: { kill(s?: string | number): void }[] = [];
const hosts: ReturnType<typeof Bun.spawn>[] = [];

afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await w.sandboxes.stopAll();
    w.db.close();
  }
  for (const p of toStop.splice(0)) p.kill("SIGKILL");
  // A host stopped properly stops its workers. Killing it here would leave them running.
  for (const h of hosts.splice(0)) {
    h.kill("SIGTERM");
    await h.exited;
  }
});

function world(extra?: (threads: string) => void, opts: { devMode?: boolean } = {}): World {
  const dataDir = mkdtempSync(join(tmpdir(), "agentix-sb-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-th-"));
  writeThread(threads, "probe-net", { network: { id: "paper", custody: "thread" }, permissions: ["storage::isolated"] });
  writeThread(threads, "bare-net", { requires: { network: "paper@^1" } });
  writeThread(threads, "probe-ext", { requires: { network: "paper@^1" }, permissions: ["storage::isolated"] });
  extra?.(threads);
  const db = openDatabase(join(dataDir, "agentix.db"));
  migrate(db);
  const logs: object[] = [];
  const log = (event: string, detail?: Record<string, unknown>) => void logs.push({ event, ...detail });
  discoverReleases(db, threads, dataDir, log);
  const bus = createBus({ log });
  // The router and `call`, as the host wires them (build plan 6.2a and 6.2b).
  let sandboxes!: Sandboxes;
  const rooms = createRooms({ declared: () => declaredRooms(db), log, onWanted: (thread) => sandboxes.roomsChanged(thread) });
  const gates = createGates({ onPaper: () => false, log });
  const tools = createTools({ tool: (name, orb) => declaredTool(db, name, orb), deliver: (t, orb, input, deadline) => deliverTool(db, sandboxes, t, orb, input, deadline), gates, log });
  sandboxes = createSandboxes({ dataDir, db: () => db, log, bus, gates, ...(opts.devMode ? { devMode: true } : {}), kit: { rooms, tools: () => tools, declared: () => declaredRooms(db) } });
  const { sector } = createSector(db, { command_id: "sector-cmd-1", name: "S", mode: "paper" });
  const w: World = {
    dataDir,
    threads,
    db,
    sandboxes,
    bus,
    rooms,
    tools,
    logs,
    orb: (name) => createOrb(db, { command_id: `orb-cmd-${name}`, sector_id: sector.id, name, network: "probe-net", extensions: ["probe-ext"] }).orb.id,
    scope: (thread, orb) => ({ thread, orb_id: orb, sector_id: sector.id, release_hash: installedRelease(db, thread)!.hash }),
    scope2: (thread, orb, sectorId) => ({ thread, orb_id: orb, sector_id: sectorId, release_hash: installedRelease(db, thread)!.hash }),
  };
  worlds.push(w);
  return w;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pidOf = async (w: World, scope: Scope) => {
  await w.sandboxes.get(scope);
  return w.sandboxes.list().find((s) => s.thread === scope.thread && s.orb_id === scope.orb_id)!.pid;
};

describe("scope is fixed when the sandbox starts (16 F01, 07 F01)", () => {
  test("two orbs on one release get two processes, each seeing only its own orb", async () => {
    const w = world();
    const [a, b] = [w.orb("a"), w.orb("b")];
    const ra = (await w.sandboxes.call(w.scope("probe-net", a), "probe/env", {})) as any;
    const rb = (await w.sandboxes.call(w.scope("probe-net", b), "probe/env", {})) as any;
    expect(ra.scope.orb_id).toBe(a);
    expect(rb.scope.orb_id).toBe(b);
    expect(w.sandboxes.list().length).toBe(2);
    expect(new Set(w.sandboxes.list().map((s) => s.pid)).size).toBe(2);
  });

  test("a thread's storage is its own: naming another orb in the request does nothing", async () => {
    const w = world();
    const [a, b] = [w.orb("a"), w.orb("b")];
    const net = (o: number) => w.scope("probe-net", o);
    await w.sandboxes.call(net(a), "probe/host", { path: "/storage", method: "PUT", body: JSON.stringify({ secret: "orb-a" }) });
    const fromB = (await w.sandboxes.call(net(b), "probe/host", { path: `/storage?orb_id=${a}` })) as any;
    expect(fromB.text).toBe("{}");
    const fromA = (await w.sandboxes.call(net(a), "probe/host", { path: "/storage" })) as any;
    expect(JSON.parse(fromA.text)).toEqual({ secret: "orb-a" });
  });

  test("two threads on one orb can't read each other's storage (threads never call threads)", async () => {
    const w = world();
    const a = w.orb("a");
    await w.sandboxes.call(w.scope("probe-net", a), "probe/host", { path: "/storage", method: "PUT", body: '{"mine":1}' });
    const other = (await w.sandboxes.call(w.scope("probe-ext", a), "probe/host", { path: "/storage" })) as any;
    expect(other.text).toBe("{}");
  });

  test("the host's side is out of a thread's reach: it holds only the bindings it asked for", async () => {
    const w = world();
    const env = (await w.sandboxes.call(w.scope("probe-net", w.orb("a")), "probe/env", {})) as any;
    expect(env.keys).not.toContain("HOST");
  });
});

describe("the bus, from a thread (build plan 1.3)", () => {
  const PUB = { network: { id: "paper", custody: "thread" }, permissions: ["storage::isolated"], publishes: ["market.pub.*", "orders.{orb}.report"], subscribes: ["bar.1s", "orders.{orb}.report"] };
  const pubWorld = () => {
    const w = world((t) => writeThread(t, "pub-net", PUB));
    const [a, b] = ["pa", "pb"].map((name) => createOrb(w.db, { command_id: `orb-${name}`, sector_id: 1, name, network: "pub-net" }).orb.id) as [number, number];
    return { w, a, b };
  };

  test("a thread publishes under its manifest's subjects, stamped with its release", async () => {
    const { w, a } = pubWorld();
    const got: Message[] = [];
    w.bus.subscribe("market.*", (m) => void got.push(m));
    const r = (await w.sandboxes.call(w.scope("pub-net", a), "probe/publish", { subject: "market.pub.ETH-USDC.bar.1h", body: [1, 2, 3] })) as any;
    expect(r.published).toBe(true);
    expect(got[0]).toMatchObject({ source: "pub-net@1.0.0", type: "probe", subject: "market.pub.ETH-USDC.bar.1h", body: [1, 2, 3] });
  });

  test("a thread can't publish outside its subjects, or for another orb", async () => {
    const { w, a, b } = pubWorld();
    // The bus keeps no log (build plan 6.2a), so what reached orb b is what a subscriber heard.
    const heard: unknown[] = [];
    w.bus.subscribe(`orders.${b}.report`, (m) => void heard.push(m.body));
    const publish = (subject: string) => w.sandboxes.call(w.scope("pub-net", a), "probe/publish", { subject }) as Promise<any>;
    expect((await publish("market.binance.ETH-USDC.bar.1h")).refused).toContain("403");
    expect((await publish(`orders.${b}.report`)).refused).toContain("403");
    expect((await publish(`orders.${a}.report`)).published).toBe(true);
    await w.bus.drain();
    expect(heard).toEqual([]);
  });

  test("a thread that declares no subjects has no bus at all", async () => {
    const w = world();
    expect((await w.sandboxes.call(w.scope("probe-ext", w.orb("a")), "probe/publish", { subject: "market.x" }) as any).nobinding).toBe(true);
  });

  test("what a thread subscribes to reaches its worker; another orb's doesn't", async () => {
    const { w, a, b } = pubWorld();
    const s = w.scope("pub-net", a);
    await w.sandboxes.get(s);
    const publish = (subject: string) => w.bus.publish({ source: "host", type: "t", subject, body: {} });
    publish("bar.1s");
    publish(`orders.${b}.report`);
    publish(`orders.${a}.report`);
    publish("bar.1h");
    let delivered: string[] = [];
    for (let i = 0; i < 100 && delivered.length < 2; i++) {
      await Bun.sleep(20);
      delivered = (await w.sandboxes.call(s, "probe/delivered", {})) as string[];
    }
    expect(delivered.sort()).toEqual(["bar.1s", `orders.${a}.report`].sort());
  });

  test("a call to a thread is a request on the bus, and only its own orb's worker answers", async () => {
    const { w, a, b } = pubWorld();
    const heard: Message[] = [];
    w.bus.subscribe("mcp.*", (m) => void heard.push(m), "tap");
    const [one, other] = [w.scope("pub-net", a), w.scope("pub-net", b)];
    await Promise.all([w.sandboxes.get(one), w.sandboxes.get(other)]);
    // Both workers are up. A write on one orb must reach only that orb's worker.
    await w.sandboxes.call(one, "probe/host", { method: "PUT", body: JSON.stringify({ who: "one" }) });
    await Bun.sleep(100);
    const read = (await w.sandboxes.call(other, "probe/host", {})) as any;
    expect(read.text).not.toContain("one");
    expect(heard.map((m) => m.subject)).toEqual([callSubject(one), callSubject(other)]);
    expect(heard[0]!.body).toMatchObject({ jsonrpc: "2.0", method: "probe/host" });
    expect(w.bus.stats().subjects[callSubject(one)]).toMatchObject({ count: expect.any(Number) });
  });

  test("a slow call doesn't hold up the next one on the same worker", async () => {
    const { w, a } = pubWorld();
    const one = w.scope("pub-net", a);
    await w.sandboxes.get(one);
    const slow = w.sandboxes.call(one, "probe/sleep", { ms: 1500 });
    const started = Date.now();
    await w.sandboxes.call(one, "server/discover", {});
    expect(Date.now() - started).toBeLessThan(1000);
    await slow;
  });

  test("a thread can't name the subjects calls travel on: no forging a trade, no listening in", () => {
    const base = { name: "x", version: "1.0.0", author: "t", hosts: [], permissions: [] };
    const allowed = (m: object) => Manifest.safeParse({ ...base, ...m }).success;
    for (const subject of ["mcp.paper-dex.1.h", "mcp.*", "_inbox.a", "*", "*.paper-dex"]) {
      expect(allowed({ publishes: [subject] })).toBe(false);
      expect(allowed({ subscribes: [subject] })).toBe(false);
    }
    expect(allowed({ publishes: ["market.x.*"], subscribes: ["bar.1m"] })).toBe(true);
  });

  test("once its worker stops, nothing more is sent to it", async () => {
    const { w, a } = pubWorld();
    const s = w.scope("pub-net", a);
    await w.sandboxes.get(s);
    await w.sandboxes.stopFor(a);
    expect(w.bus.stats().subscribers.filter((x) => x.name.startsWith("thread:"))).toEqual([]);
  });
});

describe("permissions bound what a thread can reach (16 F03)", () => {
  test("a thread with no permissions has no way out at all", async () => {
    const w = world();
    const sector = w.db.query("SELECT id FROM sectors").get() as { id: number };
    const orb = w.db.query("INSERT INTO orbs (sector_id, command_id, network, name, state, created_at) VALUES (?, 'x-cmd-0001', 'bare', 'b', 'created', 1) RETURNING id").get(sector.id) as { id: number };
    const scope = { thread: "bare-net", orb_id: orb.id, sector_id: sector.id, release_hash: installedRelease(w.db, "bare-net")!.hash };
    const env = (await w.sandboxes.call(scope, "probe/env", {})) as any;
    expect(env.keys).toEqual(["SCOPE"]);
    expect(((await w.sandboxes.call(scope, "probe/host", { path: "/storage" })) as any).nobinding).toBe(true);
  });

  test("no signing or wallet binding exists for any thread", async () => {
    const w = world();
    const env = (await w.sandboxes.call(w.scope("probe-net", w.orb("a")), "probe/env", {})) as any;
    expect(env.keys.sort()).toEqual(["SCOPE", "bus", "storage"]); // a network broadcasts its statement
  });

  test("fetch reaches nothing: not your machine, not your network, not the host's API", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    const marker = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("PRIVATE-MARKER") });
    toStop.push({ kill: () => marker.stop(true) });
    for (const to of [
      `http://127.0.0.1:${marker.port}/`,
      `http://localhost:${marker.port}/`,
      "http://10.0.0.1/",
      "http://192.168.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "https://example.com/",
    ]) {
      expect(await w.sandboxes.call(s, "probe/fetch", { to })).toEqual({ blocked: true });
    }
  });

  test("a sandbox listens on no TCP port, and its socket folder is private", async () => {
    const w = world();
    const pid = await pidOf(w, w.scope("probe-net", w.orb("a")));
    const tcp = spawnSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP"], { encoding: "utf8" }).stdout;
    expect(tcp).toBe("");
    const unix = spawnSync("lsof", ["-nP", "-a", "-p", String(pid), "-U"], { encoding: "utf8" }).stdout;
    const socket = unix.match(/\/\S*agx-[0-9a-f]+\/\S+\.w/)?.[0];
    expect(socket).toBeTruthy();
    expect(statSync(join(socket!, "..")).mode & 0o077).toBe(0);
  });

  test("the workerd process inherits none of the host's environment", async () => {
    const w = world();
    process.env.AGENTIX_TEST_SECRET = "s3cret-marker";
    const s = w.scope("probe-net", w.orb("a"));
    const pid = await pidOf(w, s);
    delete process.env.AGENTIX_TEST_SECRET;
    const seen = spawnSync("ps", ["eww", "-p", String(pid)], { encoding: "utf8" }).stdout;
    expect(seen).toContain("workerd"); // proves ps really showed this process
    expect(seen).not.toContain("s3cret-marker");
    expect(((await w.sandboxes.call(s, "probe/env", {})) as any).process).toBe("undefined");
  });
});

describe("the process lifecycle (16 F02)", () => {
  test("three callers at once get one worker, and stopping leaves nothing", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    const got = await Promise.all([w.sandboxes.get(s), w.sandboxes.get(s), w.sandboxes.get(s)]);
    expect(new Set(got.map((g) => g.proc.pid)).size).toBe(1);
    expect(w.sandboxes.list().length).toBe(1);
    const pid = got[0]!.proc.pid;
    await w.sandboxes.stopAll();
    expect(alive(pid)).toBe(false);
    expect(readdirSync(join(w.dataDir, "sandboxes"))).toEqual([]);
  });

  test("code that can't start fails with the reason and leaves no process", async () => {
    const w = world((t) => writeThread(t, "broken-net", { network: { id: "paper", custody: "thread" } }, "this is not javascript {{{"));
    const a = w.orb("a");
    await expect(w.sandboxes.get(w.scope("broken-net", a))).rejects.toBeInstanceOf(ThreadUnavailable);
    expect(w.sandboxes.list()).toEqual([]);
    expect(readdirSync(join(w.dataDir, "sandboxes"))).toEqual([]);
  });

  test("a worker that doesn't answer the contract isn't ready, whatever is listening", async () => {
    const w = world((t) =>
      writeThread(t, "mute-net", { network: { id: "paper", custody: "thread" } }, `export default { fetch() { return Response.json({ hello: 1 }); } };`)
    );
    await expect(w.sandboxes.get(w.scope("mute-net", w.orb("a")))).rejects.toThrow("doesn't speak MCP");
    expect(w.sandboxes.list()).toEqual([]);
  });

  test("a worker killed from outside is replaced on the next call, and its storage is still there", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    await w.sandboxes.call(s, "probe/host", { path: "/storage", method: "PUT", body: '{"kept":true}' });
    const first = await pidOf(w, s);
    process.kill(first, "SIGKILL");
    while (w.sandboxes.list().length) await Bun.sleep(10);
    const again = (await w.sandboxes.call(s, "probe/host", { path: "/storage" })) as any;
    expect(JSON.parse(again.text)).toEqual({ kept: true });
    expect(await pidOf(w, s)).not.toBe(first);
  });

  test("a hung thread is marked unhealthy after three timeouts, and recovers when it answers", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    const state = () => w.sandboxes.list()[0]!.state;
    for (let i = 0; i < 3; i++) {
      await expect(w.sandboxes.call(s, "probe/sleep", { ms: 400 }, 30)).rejects.toThrow("didn't answer");
    }
    expect(state()).toBe("unhealthy");
    await w.sandboxes.call(s, "server/discover", {});
    expect(state()).toBe("ready");
  });
});

describe("a release is its bytes (16 F04)", () => {
  test("a revoked release doesn't start, for an orb or for anyone, and a revoking one still does", async () => {
    const w = world();
    const a = w.orb("a");
    const scope = w.scope("probe-net", a);
    const revoke = (state: string) => w.db.run("UPDATE thread_registry SET state = ? WHERE hash = ?", [state, scope.release_hash]);
    revoke("revoking");
    await expect(w.sandboxes.get(scope)).resolves.toBeDefined();
    await w.sandboxes.stopFor(a);
    revoke("revoked");
    await expect(w.sandboxes.get(scope)).rejects.toThrow("you revoked your trust");
    await expect(w.sandboxes.get({ ...scope, orb_id: 0 })).rejects.toBeInstanceOf(ThreadUnavailable);
  });

  test("changing a stored release's code stops it starting", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    writeFileSync(join(w.dataDir, "releases", s.release_hash, "logic/worker.js"), PROBE + "\n// tampered");
    await expect(w.sandboxes.get(s)).rejects.toThrow("doesn't match its hash");
  });

  test("a changed byte in a binary file is a changed release, even if it isn't valid text", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    const stored = join(w.dataDir, "releases", s.release_hash);
    // Two different invalid UTF-8 bytes decode to the same replacement character.
    writeFileSync(join(w.threads, "probe-net/logo.bin"), new Uint8Array([0xff]));
    discoverReleases(w.db, w.threads, w.dataDir, () => {});
    const a = installedRelease(w.db, "probe-net")!.hash;
    writeFileSync(join(w.threads, "probe-net/logo.bin"), new Uint8Array([0xfe]));
    discoverReleases(w.db, w.threads, w.dataDir, () => {});
    expect(installedRelease(w.db, "probe-net")!.hash).not.toBe(a);
    expect(existsSync(stored)).toBe(true);
  });

  test("an orb pinned to an old release keeps running it after the folder moves on", async () => {
    const w = world();
    const a = w.orb("a");
    const old = w.scope("probe-net", a);
    const threads = w.threads;
    writeFileSync(join(threads, "probe-net/logic/worker.js"), PROBE.replace("no such method", "NEW CODE"));
    discoverReleases(w.db, threads, w.dataDir, () => {});
    expect(byHash(w.db, old.release_hash)!.state).toBe("superseded");
    expect(installedRelease(w.db, "probe-net")!.hash).not.toBe(old.release_hash);
    await expect(w.sandboxes.call(old, "nothing", {})).rejects.toThrow("no such method");
  });
});

describe("what threads say is checked", () => {
  test("balances in the wrong shape are refused, not stored: the old 1e18 equity (14 F06)", async () => {
    const w = world((t) => {
      writeThread(t, "liar-net", { network: { id: "paper", custody: "thread" } }, PROBE.replace('params?.bad ? "1e18" : "5"', '"1000000000000000000.5"'));
    });
    const { orb } = createOrb(w.db, { command_id: "orb-cmd-liar", sector_id: 1, name: "l", network: "liar-net" });
    await expect(w.sandboxes.statementOf(orb.id, null)).rejects.toThrow("wrong shape");
  });

  test("the real paper threads: the account opens once, carries units, and survives a restart", async () => {
    const w = world((t) => cpSync(REPO_THREADS, t, { recursive: true }));
    const { orb } = createOrb(w.db, { command_id: "orb-cmd-real", sector_id: 1, name: "r", network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }], extensions: ["paper-dex"] });
    await w.sandboxes.openPaperAccount(orb.id);
    await w.sandboxes.openPaperAccount(orb.id);
    const bal = await w.sandboxes.statementOf(orb.id, null);
    expect(bal.balances).toEqual([{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }]);
    expect(bal.simulated).toBe(true);

    const venue = w.scope("paper-dex", orb.id); // a network and an extension share one account
    const qty = { amount: "250000000000000000", asset: "paper:eth", decimals: 18 };
    const trade = { name: "trade", arguments: { action_id: "act_1", effect: "open", thread: "paper-dex", spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty } } };
    const first = (await w.sandboxes.call(venue, "tools/call", trade)) as any;
    expect(first.action_id).toBe("act_1");
    expect(first.filled).toEqual(qty);
    await w.sandboxes.stop((await w.sandboxes.get(venue)));
    const replay = (await w.sandboxes.call(venue, "tools/call", trade)) as any;
    expect(replay.price).toBe(first.price);
    const stored = JSON.parse((w.db.query("SELECT data FROM thread_storage WHERE thread = 'paper' AND orb_id = ?").get(orb.id) as { data: string }).data);
    expect(Object.keys(stored.actions).length).toBe(1);
    expect(BigInt(stored.balances["paper:eth"].amount)).toBeLessThan(BigInt(qty.amount)); // the fee came out of what it bought
  });
});


describe("the paper walls, below the door", () => {
  const onPaper = (w: World) => {
    const { orb } = createOrb(w.db, { command_id: "orb-cmd-wall", sector_id: 1, name: "r", network: "real-net", starting: [{ amount: "1000000", asset: "erc20:usdc", decimals: 6 }] });
    return { orb, thread: w.scope("real-net", orb.id) };
  };
  const paperWorld = () =>
    world((t) => {
      cpSync(REPO_THREADS, t, { recursive: true });
      cpSync(join(import.meta.dir, "fixtures/paper-threads"), t, { recursive: true });
    });

  test("a real thread on a paper orb refuses every tool, however it is asked, and nothing reaches it", async () => {
    const w = paperWorld();
    const { orb, thread } = onPaper(w);
    // The entry answers: its order tools are never reached, whatever is asked or however.
    await w.sandboxes.call(thread, "tools/call", { name: "open_account", arguments: { starting: [{ amount: "1000000", asset: "erc20:usdc", decimals: 6 }] } });
    for (const name of ["trade", "cancel"]) {
      await w.sandboxes.call(thread, "tools/call", { name, arguments: { action_id: `act_${name}`, target: "act_x", effect: "open", spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1", asset: "erc20:eth", decimals: 18 } } } }).catch(() => {});
    }
    for (const name of ["transfer", "sign", "anything"]) await expect(w.sandboxes.call(thread, "tools/call", { name, arguments: {} })).rejects.toThrow("has no tool");
    // Straight onto the bus, past the sandbox's own call.
    const reply = (await w.bus.request(callSubject(thread), mcpRequest(1, "tools/call", { name: "transfer", arguments: {} }), { source: "host", type: "mcp.call", timeoutMs: 2000 })) as any;
    expect(reply.error.message).toContain("has no tool");
    expect(w.db.query("SELECT data FROM thread_storage WHERE thread = 'real-net' AND orb_id = ?").get(orb.id)).toBeNull();
    expect(await w.sandboxes.readAt(thread, "instruments://")).toHaveLength(1);
  }, 30_000);

  test("the entry's account and its settings stay out of the thread's reach", async () => {
    const w = paperWorld();
    const { thread } = onPaper(w);
    const given = (await w.sandboxes.readAt(thread, "probe://env")) as string[];
    for (const name of ["account", "PAPER", "orb"]) expect(given).not.toContain(name); // it asked for no read:orb, and this is the entry's
  }, 30_000);

  test("the same thread on a live orb does take tools", async () => {
    const w = paperWorld();
    const { sector } = createSector(w.db, { command_id: "sector-cmd-live", name: "L", mode: "live" });
    const { orb } = createOrb(w.db, { command_id: "orb-cmd-live", sector_id: sector.id, name: "r", network: "real-net" });
    const reply = (await w.sandboxes.call(w.scope2("real-net", orb.id, sector.id), "tools/call", { name: "trade", arguments: { action_id: "act_live" } })) as any;
    expect(reply.action_id).toBe("act_live");
  }, 30_000);

  test("read:orb reads only what is attached to this orb", async () => {
    const READER = `import { serve } from "agentix:mcp";
export default serve({ name: "reader-ext", async read(uri, env) {
  try { return { read: await env.orb.read(decodeURIComponent(uri.slice("ask://".length)), "instruments://ETH/USDC") }; } catch (e) { return { refused: e.message }; }
} });`;
    const w = world((t) => {
      cpSync(REPO_THREADS, t, { recursive: true });
      writeThread(t, "reader-ext", { requires: { network: "paper@^1" }, permissions: ["read:orb"], reads: [{ name: "ask", uri_template: "ask://{to}", description: "Asks." }] }, READER);
    });
    const starting = [{ amount: "1", asset: "paper:usdc", decimals: 6 }];
    const here = createOrb(w.db, { command_id: "orb-cmd-here", sector_id: 1, name: "h", network: "paper-net", starting, extensions: ["reader-ext"] }).orb;
    createOrb(w.db, { command_id: "orb-cmd-there", sector_id: 1, name: "t", network: "paper-net", starting, extensions: ["paper-dex"] }); // it exists, on another orb
    const said = (await w.sandboxes.readAt(w.scope("reader-ext", here.id), "ask://paper-dex")) as { refused: string };
    expect(said.refused).toContain("no thread paper-dex to read");
  }, 30_000);
});

describe("things at the same time", () => {
  const paperOrb = async (w: World, id: string) => {
    const { orb } = createOrb(w.db, { command_id: id, sector_id: 1, name: "r", network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }], costs: { fee_in: "quote" }, extensions: ["paper-dex"] });
    await w.sandboxes.openPaperAccount(orb.id);
    return { orb, venue: w.scope("paper-dex", orb.id) };
  };
  const heldEth = (w: World, orbId: number) => JSON.parse((w.db.query("SELECT data FROM thread_storage WHERE thread = 'paper' AND orb_id = ?").get(orbId) as { data: string }).data);

  test("twenty trades at once on one sandbox: twenty in the book, none lost", async () => {
    const w = world((t) => cpSync(REPO_THREADS, t, { recursive: true }));
    const { orb, venue } = await paperOrb(w, "orb-cmd-many");
    const qty = { amount: "1", asset: "paper:eth", decimals: 18 };
    const trade = (i: number) => ({ name: "trade", arguments: { action_id: `act_${i}`, effect: "open", thread: "paper-dex", spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty } } });
    const replies = (await Promise.all(Array.from({ length: 20 }, (_, i) => w.sandboxes.call(venue, "tools/call", trade(i), 30_000)))) as any[];
    expect(replies.every((r) => r.state === "filled")).toBe(true);
    const stored = heldEth(w, orb.id);
    expect(Object.keys(stored.actions).length).toBe(20);
    expect(stored.balances["paper:eth"].amount).toBe("20");
  }, 40_000);

  test("the same trade twenty times at once is still one trade", async () => {
    const w = world((t) => cpSync(REPO_THREADS, t, { recursive: true }));
    const { orb, venue } = await paperOrb(w, "orb-cmd-same");
    const trade = { name: "trade", arguments: { action_id: "act_same", effect: "open", thread: "paper-dex", spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 18 } } } };
    await Promise.all(Array.from({ length: 20 }, () => w.sandboxes.call(venue, "tools/call", trade)));
    expect(heldEth(w, orb.id).balances["paper:eth"].amount).toBe("1");
  }, 40_000);

  test("two writes from one version: one wins, one is refused, none lost silently", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    const put = (body: string) => w.sandboxes.call(s, "probe/host", { path: "/storage", method: "PUT", body, ifMatch: '"0"' });
    const results = (await Promise.all([put('{"who":"a"}'), put('{"who":"b"}')])) as any[];
    expect(results.map((r) => r.status).sort()).toEqual([204, 412]);
  });

  test("a call while its worker is stopping gets a fresh worker", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    const first = await w.sandboxes.get(s);
    const going = w.sandboxes.stop(first);
    const again = await w.sandboxes.call(s, "probe/env", {});
    await going;
    expect((again as any).scope.orb_id).toBe(s.orb_id);
    expect(await pidOf(w, s)).not.toBe(first.proc.pid);
  });

  test("detach, then attach again right away: a fresh worker, and its storage is still there", async () => {
    const w = world();
    const s = w.scope("probe-ext", w.orb("a"));
    await w.sandboxes.call(s, "probe/host", { path: "/storage", method: "PUT", body: '{"kept":1}' });
    const before = await pidOf(w, s);
    await w.sandboxes.stopFor(s.orb_id, s.thread);
    const r = (await w.sandboxes.call(s, "probe/host", { path: "/storage" })) as any;
    expect(JSON.parse(r.text)).toEqual({ kept: 1 });
    expect(await pidOf(w, s)).not.toBe(before);
  });

  test("a downgrade in the folder stays waiting, and the installed release stays", async () => {
    const w = world();
    const installed = installedRelease(w.db, "probe-net")!;
    writeThread(w.threads, "probe-net", { version: "0.9.0", network: { id: "paper", custody: "thread" }, permissions: ["storage::isolated"] });
    discoverReleases(w.db, w.threads, w.dataDir, () => {});
    expect(installedRelease(w.db, "probe-net")!.hash).toBe(installed.hash);
    const older = listReleases(w.db).find((r) => r.version === "0.9.0")!;
    expect(older.state).toBe("scanned");
    expect(() => trustRelease(w.db, older.hash)).toThrow("only moves forward");
    expect(installedRelease(w.db, "probe-net")!.hash).toBe(installed.hash);
  });

  test("a release trusted by you installs, and supersedes the old one", async () => {
    const w = world();
    const old = installedRelease(w.db, "probe-net")!;
    writeThread(w.threads, "probe-net", { version: "1.1.0", network: { id: "paper", custody: "thread" }, permissions: ["storage::isolated", "store"] });
    discoverReleases(w.db, w.threads, w.dataDir, () => {});
    const next = listReleases(w.db).find((r) => r.version === "1.1.0")!;
    expect(next.state).toBe("scanned");
    const done = trustRelease(w.db, next.hash);
    expect([done.state, done.trusted_by]).toEqual(["installed", "user"]);
    expect(byHash(w.db, old.hash)!.state).toBe("superseded");
  });
});

// ── Build plan 6.2b: a thread written only against `agentix:thread` ──

const KIT_THREAD = `
import { thread, publish, call, Says } from "agentix:thread";
let wanted = [];
const heard = [];
export default thread({
  tools: {
    double: ({ n }) => ({ n: n * 2 }),
    heard: () => ({ rooms: wanted, heard }),
    via: async ({ tool, input }) => ({ got: await call(tool, input) }),
    says: () => { throw new Says("the venue says wait", { kind: "rate_limited", retry_after_ms: 1000 }); },
    boom: () => { throw new Error("broken"); },
    bad: () => ({ n: "not a number" }),
    rain: ({ city, mm }) => { publish("data.probe-kit.rain." + city, [{ id: String(mm), time: 1_700_000_000_000, body: mm === undefined ? {} : { mm } }]); return { n: 0 }; },
    secret: () => ({ n: 1 }),
  },
  onRooms(rooms) { wanted = rooms; },
  // A clock message: it reads its venue afterwards, which here takes 300 ms.
  async on(room, items) {
    if (room === "clock.1s") await new Promise((r) => setTimeout(r, 300));
    heard.push({ room, ids: items.map((i) => i.id) });
  },
});`;
const obj = { type: "object" };
const num = { type: "object", required: ["n"], properties: { n: { type: "number" } } };
const KIT_MANIFEST = {
  rooms: { "data.probe-kit.rain.{city}": { body: { type: "object", required: ["mm"], properties: { mm: { type: "number" } } }, max: 50 } },
  tools: { double: { input: obj, output: num }, heard: { input: obj, output: obj }, via: { input: obj, output: obj }, says: { input: obj, output: obj }, boom: { input: obj, output: obj }, bad: { input: obj, output: num }, rain: { input: obj, output: num } },
  listens: ["clock.1s"],
  calls: ["probe-kit.double"],
};
const HOST = { host: true as const, orb: 0 };

function kitWorld() {
  return world((threads) => writeThread(threads, "probe-kit", KIT_MANIFEST, KIT_THREAD));
}
const settle = async (w: World) => {
  await Bun.sleep(50);
  await w.rooms.drain();
};

describe("a thread on the kit", () => {
  test("publishes a room and answers a tool, in the same host as a shipped thread on the old kit", async () => {
    // proves: threads/kit/overview.2, threads/kit/publish.3
    const w = kitWorld();
    const orb = w.orb("a");
    // The shipped kind: MCP, on the old kit.
    expect(((await w.sandboxes.call(w.scope("probe-net", orb), "probe/env", {})) as any).scope.orb_id).toBe(orb);
    // The kit kind, beside it.
    expect(await w.tools.call("probe-kit.double", { n: 21 }, HOST)).toEqual({ n: 42 });
    const got: RoomMessage[] = [];
    w.rooms.subscribe("data.probe-kit.rain.miami", { last: 5, who: "host" }, (m) => void got.push(m));
    await w.tools.call("probe-kit.rain", { city: "miami", mm: 3 }, HOST);
    await settle(w);
    expect(got.map((m) => ("items" in m ? m.items.map((i) => i.body) : m))).toEqual([[{ mm: 3 }]]);
    expect(got[0]!.source).toBe("probe-kit@1.0.0");
  });

  test("a publish outside its rooms, or a body that doesn't fit, is refused by the host and delivered to nobody", async () => {
    // proves: threads/kit/publish.1, threads/kit/publish.2, threads/kit/overview.1
    const w = kitWorld();
    const got: RoomMessage[] = [];
    w.rooms.subscribe("data.probe-kit.rain.miami", { last: 5, who: "host" }, (m) => void got.push(m));
    await w.tools.call("probe-kit.rain", { city: "miami" }, HOST); // no mm: doesn't fit
    await settle(w);
    expect(got).toEqual([]);
    expect(w.logs).toContainEqual(expect.objectContaining({ event: "kit-publish-refused", room: "data.probe-kit.rain.miami" }));
  });

  test("it hears which of its rooms have listeners with each `last`, and joins `listens` at start with last 1", async () => {
    // proves: threads/kit/thread.1, threads/kit/thread.4, threads/kit/overview.4
    const w = kitWorld();
    await w.tools.call("probe-kit.double", { n: 1 }, HOST); // it starts
    w.rooms.subscribe("data.probe-kit.rain.miami", { last: 7, who: "host" }, () => {});
    w.rooms.publish({ thread: "host", orb: 0, source: "host" }, "clock.1s", [{ id: "1700000000000", time: 1_700_000_000_000, body: { interval: "1s" } }]);
    await settle(w);
    // proves: threads/kit/thread.3
    // Its read on the clock message takes 300 ms, and the next message doesn't wait for it.
    const t0 = performance.now();
    expect(await w.tools.call("probe-kit.double", { n: 2 }, HOST)).toEqual({ n: 4 });
    expect(performance.now() - t0).toBeLessThan(200);
    await Bun.sleep(400);
    const seen = (await w.tools.call("probe-kit.heard", {}, HOST)) as any;
    expect(seen.rooms).toEqual([{ name: "data.probe-kit.rain.miami", last: 7, city: "miami" }]);
    expect(seen.heard).toEqual([{ room: "clock.1s", ids: ["1700000000000"] }]);
    expect(w.rooms.listeners()).toContainEqual(expect.objectContaining({ room: "clock.1s", last: 1 }));
  });

  test("Says is the one error shape; anything else counts as the thread failing", async () => {
    // proves: threads/kit/says.1, threads/kit/says.2, threads/kit/overview.4
    const w = kitWorld();
    await expect(w.tools.call("probe-kit.boom", {}, HOST)).rejects.toMatchObject({ error: { kind: "invalid" } });
    await expect(w.tools.call("probe-kit.bad", {}, HOST)).rejects.toMatchObject({ error: { kind: "invalid", message: expect.stringContaining("output") } });
    await expect(w.tools.call("probe-kit.says", {}, HOST)).rejects.toMatchObject({ error: { kind: "rate_limited", message: "the venue says wait", retry_after_ms: 1000 } });
    // It said wait: the gate is shut, and a routine read is answered at once, without reaching it.
    const after = w.tools.call("probe-kit.double", { n: 1 }, HOST);
    await expect(after).rejects.toBeInstanceOf(CallFailed);
    await expect(after).rejects.toMatchObject({ error: { kind: "rate_limited" } });
  });

  test("a call to a tool the manifest doesn't declare never reaches the thread", async () => {
    // proves: threads/kit/overview.1, threads/kit/call.3
    const w = kitWorld();
    // The thread's code has `secret`; its manifest doesn't, so it doesn't exist.
    await expect(w.tools.call("probe-kit.secret", {}, HOST)).rejects.toBeInstanceOf(CallRefused);
  });

  test("it calls only what `calls` names, through the host", async () => {
    // proves: threads/kit/call.1, threads/rooms/overview.11, threads/manifest.2
    const w = kitWorld();
    expect(await w.tools.call("probe-kit.via", { tool: "probe-kit.double", input: { n: 4 } }, HOST)).toEqual({ got: { n: 8 } });
    // `heard` isn't in its `calls`: refused, and the thread passes the refusal on in the same words.
    await expect(w.tools.call("probe-kit.via", { tool: "probe-kit.heard", input: {} }, HOST)).rejects.toMatchObject({ error: { kind: "refused", message: expect.stringContaining("calls") } });
  });
});

const KIT_NET = `
import { thread, Says } from "agentix:thread";
const ETH = ["paper:eth", "paper:usdc"];
export default thread({
  tools: { double: ({ n }) => ({ n: n * 2 }) },
  serves: {
    instruments: () => [{ assets: ETH, display: "ETH/USDC", kind: "spot", base: "paper:eth", quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", contract_size: "1", contract_asset: "paper:eth", lot_step: "0.0001", min_qty: "0.0001", tick_size: "0.01" }],
    quote: ({ assets }) => ({ bid: "1999.00", ask: "2001.00", as_of: Date.now() }),
    trade: () => { throw new Error("the thread's own trade must never be reached on paper"); },
  },
});`;

describe("a thread on the kit, on a paper orb", () => {
  test("the paper venue answers the money routes; everything else reaches the thread", async () => {
    const w = world((t) =>
      writeThread(t, "kit-net", { network: { id: "paper", custody: "thread" }, permissions: ["storage::isolated"], capabilities: { simulated: true, instruments: { kinds: ["spot"] }, market_data: { quotes: true }, trade: { spot: { order_types: ["market"] } } }, tools: { double: { input: obj, output: num } } }, KIT_NET),
    );
    const { orb } = createOrb(w.db, { command_id: "orb-cmd-kit", sector_id: 1, name: "k", network: "kit-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] });
    const venue = w.scope("kit-net", orb.id);
    await w.sandboxes.call(venue, "tools/call", { name: "open_account", arguments: { starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] } });
    const qty = { amount: "250000000000000000", asset: "paper:eth", decimals: 18 };
    const report = (await w.sandboxes.call(venue, "tools/call", { name: "trade", arguments: { action_id: "act_k1", effect: "open", spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty } } })) as any;
    expect(report).toMatchObject({ action_id: "act_k1", state: "filled", filled: qty, simulated: true });
    const status = (await w.sandboxes.call(venue, "tools/call", { name: "status", arguments: { action_id: "act_k1" } })) as any;
    expect(status.state).toBe("filled");
    const statement = (await w.sandboxes.call(venue, "tools/call", { name: "statement", arguments: {} })) as any;
    expect(statement.balances.find((b: any) => b.asset === "paper:eth").amount).not.toBe("0");
    // Not a money route: the thread answers it.
    expect(await w.tools.call("kit-net.double", { n: 5 }, { host: true, orb: orb.id })).toEqual({ n: 10 });
  });
});

// ── Build plan 6.2c: the shipped threads on the kit, the store, and a venue that pushes ──

describe("paper-dex's bars, from its store", () => {
  const ETH = ["paper:eth", "paper:usdc"];
  const paperWorld = () => world((t) => cpSync(REPO_THREADS, t, { recursive: true }));
  const bars = (w: World, input: object) => w.tools.call("paper-dex.bars", input, HOST) as Promise<any>;

  test("from and to are required, from is in and to is out, by open time, and only closed bars", async () => {
    // proves: threads/tools/bars.1, threads/tools/bars.2, threads/tools/bars.6
    const w = paperWorld();
    await expect(bars(w, { assets: ETH, interval: "1h" })).rejects.toMatchObject({ error: { kind: "invalid" } });
    const H = 3_600_000;
    const from = Date.UTC(2026, 1, 1);
    const got = await bars(w, { assets: ETH, interval: "1h", from, to: from + 3 * H });
    expect(got.items.map((i: any) => i.time)).toEqual([from, from + H, from + 2 * H]);
    const now = Date.now();
    const recent = await bars(w, { assets: ETH, interval: "1m", from: now - 5 * 60_000, to: now + 5 * 60_000 });
    for (const i of recent.items) expect(i.time + 60_000).toBeLessThanOrEqual(Date.now());
  });

  test("the same range gives the same answer, simulated, in the one history shape", async () => {
    // proves: threads/tools/bars.3, threads/tools/bars.5, threads/tools/bars.7
    const w = paperWorld();
    const input = { assets: ETH, interval: "1h", from: Date.UTC(2026, 1, 1), to: Date.UTC(2026, 1, 2) };
    const a = await bars(w, input);
    const b = await bars(w, input);
    expect(b).toEqual(a);
    expect(a.simulated).toBe(true);
    expect(Object.keys(a.items[0]).sort()).toEqual(["body", "id", "time", "visible_at"]);
  });

  test("it serves bars from its store, every bar it published kept there, and gaps filled from the venue", async () => {
    // proves: threads/tools/bars.4, threads/rooms/bar.4, threads/bindings/store.1
    const w = paperWorld();
    await w.tools.call("paper-dex.instruments", {}, HOST); // it starts
    const room = "market.paper-dex.paper:eth-paper:usdc.bar.1h";
    w.rooms.subscribe(room, { last: 3, who: "host" }, () => {});
    await Bun.sleep(200);
    const tick = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    w.rooms.publish({ thread: "host", orb: 0, source: "host" }, "clock.1h", [{ id: String(tick), time: tick, body: { interval: "1h" } }]);
    await Bun.sleep(500);
    const kept = w.db.query("SELECT key, value FROM thread_store WHERE thread = 'paper-dex' AND key LIKE 'bars/1h/%'").all() as { key: string; value: string }[];
    expect(kept.length).toBeGreaterThan(0);
    // What it keeps is what it serves: change a kept bar, and the next answer is the kept one.
    const row = kept[0]!;
    const items = JSON.parse(row.value);
    const first = items[0];
    items[0] = { ...first, body: { ...first.body, close: 12345 } };
    w.db.query("UPDATE thread_store SET value = ? WHERE thread = 'paper-dex' AND key = ?").run(JSON.stringify(items), row.key);
    const got = await bars(w, { assets: ETH, interval: "1h", from: first.time - 2 * 3_600_000, to: first.time + 3_600_000 });
    expect(got.items.at(-1)).toMatchObject({ time: first.time, body: { close: 12345 } });
    // The two before it weren't published: filled from the venue.
    expect(got.items).toHaveLength(3);
  });

  test("a bar room publishes on its clock, closed bars only, as long as its longest listener asked", async () => {
    // proves: threads/rooms/bar.1, threads/rooms/bar.2, threads/rooms/bar.3, threads/kit/thread.1
    const w = paperWorld();
    await w.tools.call("paper-dex.instruments", {}, HOST); // it starts
    const room = "market.paper-dex.paper:eth-paper:usdc.bar.1h";
    const got: RoomMessage[] = [];
    w.rooms.subscribe(room, { last: 3, who: "host" }, (m) => void got.push(m));
    w.rooms.subscribe(room, { last: 5, who: "host" }, () => {});
    await Bun.sleep(200);
    const tick = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    w.rooms.publish({ thread: "host", orb: 0, source: "host" }, "clock.1h", [{ id: String(tick), time: tick, body: { interval: "1h" } }]);
    await Bun.sleep(500);
    await w.rooms.drain();
    const items = "items" in got.at(-1)! ? (got.at(-1) as any).items : [];
    expect(items).toHaveLength(5);
    expect(items.at(-1).time).toBe(tick - 3_600_000);
    for (const i of items) expect(i.time + 3_600_000).toBeLessThanOrEqual(tick);
  });
});

describe("the store", () => {
  const put = (db: Database, key: string, value: string, quota?: number) => storeRoute(db, "rain", new Request(`http://host/store?key=${encodeURIComponent(key)}`, { method: "PUT", body: value }), quota);

  test("keys of the thread's own choosing, one store per thread", async () => {
    // proves: threads/bindings/store.1
    const w = world();
    expect((await put(w.db, "a/1", "one")).status).toBe(204);
    expect(await (await storeRoute(w.db, "rain", new Request("http://host/store?key=a%2F1"))).text()).toBe("one");
    expect((await storeRoute(w.db, "other", new Request("http://host/store?key=a%2F1"))).status).toBe(404);
    expect(await (await storeRoute(w.db, "rain", new Request("http://host/store/keys?prefix=a/"))).json()).toEqual(["a/1"]);
  });

  test("a write past the thread's limit fails, saying so, and the rest is kept", async () => {
    // proves: threads/bindings/store.2
    const w = world();
    expect((await put(w.db, "a", "x".repeat(60), 100)).status).toBe(204);
    const over = await put(w.db, "b", "x".repeat(60), 100);
    expect(over.status).toBe(507);
    expect(await over.text()).toContain("full");
    // Rewriting a key counts its new size, not both.
    expect((await put(w.db, "a", "x".repeat(90), 100)).status).toBe(204);
    expect(STORE_QUOTA_BYTES).toBe(100 * 1024 * 1024);
  });
});

describe("a venue that pushes", () => {
  test("the thread holds the venue's connection in its Durable Object and publishes through the kit's socket", async () => {
    let sent = 0;
    const venue = Bun.serve({ port: 0, fetch: (r, s) => (s.upgrade(r) ? undefined : new Response("no")), websocket: { open(ws) { (ws as any).t = setInterval(() => ws.send(`v${++sent}`), 300); }, message() {}, close(ws) { clearInterval((ws as any).t); } } });
    toStop.push({ kill: () => venue.stop(true) });
    const PUSH = `
import { thread, publish } from "agentix:thread";
let socket = null;
export default thread({
  async onRooms(rooms) {
    if (socket || !rooms.length) return;
    socket = (await fetch("http://127.0.0.1:${venue.port}/", { headers: { Upgrade: "websocket" } })).webSocket;
    socket.accept();
    socket.addEventListener("message", (e) => publish("data.push-feed.ticks", [{ id: String(e.data), time: 1700000000000, body: { v: String(e.data) } }]));
  },
});`;
    const w = world((t) => writeThread(t, "push-feed", { hosts: [`http://127.0.0.1:${venue.port}`], rooms: { "data.push-feed.ticks": { body: { type: "object" } } } }, PUSH), { devMode: true });
    const got: string[] = [];
    // It reaches this machine, so it waits for your trust at install, as any such release does.
    for (const r of listReleases(w.db)) if (r.name === "push-feed" && r.state === "scanned") trustRelease(w.db, r.hash);
    await w.sandboxes.get(w.scope("push-feed", 0) as any).catch(() => {});
    w.rooms.subscribe("data.push-feed.ticks", { last: 1, who: "host" }, (m) => void ("items" in m && got.push(m.items[0]!.id)));
    await Bun.sleep(1500);
    await w.rooms.drain();
    // Nothing from the host after it was told its room had a listener: each push reached the room.
    expect(got.length).toBeGreaterThanOrEqual(3);
    expect(got[0]).toBe("v1");
  });
});
