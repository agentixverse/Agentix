// Flow 03: real workerd, real migrations. These are the old app's actual exploits (reviews 07
// and 16). Each one worked there and must be a refusal here. Mocks are never allowed for this
// boundary, so nothing here fakes workerd.
import type { Database } from "bun:sqlite";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openDatabase } from "../../src/infrastructure/database";
import { createSandboxes, socketFolder, socketFolderPath, STORE_QUOTA_BYTES, storeRoute, ThreadUnavailable, type Sandboxes, type Scope } from "../../src/sandbox/sandboxes";
import { byHash, discoverReleases, installedRelease, listReleases, trustRelease } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";
import { THREAD_KIT_URL } from "../../src/threads/kit/build";
import { createOrb } from "../../src/tradespace/orbs";
import { installSectorThread, sectorThreadModeProblem } from "../../src/tradespace/sector-threads";
import { createSector } from "../../src/tradespace/sectors";
import { createBus, type Bus, type Message } from "../../src/infrastructure/bus";
import { createRooms, type RoomMessage, type Rooms } from "../../src/infrastructure/rooms";
import { CallFailed, CallRefused, createTools, type Tools } from "../../src/infrastructure/tools";
import { createGates } from "../../src/infrastructure/gate";
import { declaredRooms, declaredTool, deliverTool } from "../../src/infrastructure/declared";

const REPO_THREADS = join(import.meta.dir, "../../../threads");

// A thread that tries things, and reports what happened instead of hiding it. Its probes are tools.
const PROBE = `import { thread } from "agentix:thread";
const heard = [];
export default thread({
  tools: {
    probe_env: (_i, env) => ({ keys: Object.keys(env), scope: env.SCOPE, process: typeof process }),
    probe_fetch: async ({ to }) => {
      try { const r = await fetch(to); return { reached: await r.text() }; }
      catch (e) { return { blocked: true }; }
    },
    probe_host: async (params, env) => {
      if (!env.storage) return { nobinding: true };
      try {
        if (params.method !== "PUT") return { status: 200, text: JSON.stringify((await env.storage.read()).data) };
        const version = params.ifMatch ?? (await env.storage.read()).version;
        const wrote = await env.storage.write(JSON.parse(params.body), version);
        return { status: wrote ? 204 : 412 };
      } catch (e) {
        return { status: Number(/\\d+/.exec(e.message)?.[0]), text: e.message };
      }
    },
    probe_delivered: () => heard,
    probe_sleep: async ({ ms }) => { await new Promise((r) => setTimeout(r, ms)); return {}; },
    probe_fill: async ({ bytes }, env) => {
      const current = await env.storage.read();
      return { wrote: await env.storage.write({ pad: "x".repeat(bytes - 10) }, current.version) };
    },
    probe_pad: async ({ bytes }, env) => {
      const r = await env.storage.read();
      return { intact: r.data.pad === "x".repeat(bytes - 10) };
    },
  },
  serves: { statement: (params) => ({ as_of: 1, balances: [{ amount: params?.bad ? "1e18" : "5", asset: "paper:usdc", decimals: 6 }] }) },
  on(room) { heard.push(room); },
});`;

function writeThread(threads: string, name: string, manifest: object, code = PROBE) {
  mkdirSync(join(threads, name, "logic"), { recursive: true });
  writeFileSync(join(threads, name, "logic/worker.js"), code);
  writeFileSync(
    join(threads, name, "agx.json"),
    JSON.stringify({ name, version: "1.0.0", author: "test", hosts: [], permissions: [], account: "A test thread.", capabilities: { simulated: true, ...("network" in manifest ? { statement: {} } : {}) }, listens: [], ...manifest })
  );
}

type World = { dataDir: string; threads: string; db: Database; sandboxes: Sandboxes; bus: Bus; rooms: Rooms; tools: Tools; scope(thread: string, orb: number): Scope; scope2(thread: string, orb: number, sectorId: number): Scope; orb(name: string): number; logs: object[] };
let sharedDefaultWorld: World | null = null;
let sharedOrbSeq = 0;
const worlds: World[] = [];
afterAll(async () => {
  if (sharedDefaultWorld) {
    await sharedDefaultWorld.sandboxes.stopAll();
    sharedDefaultWorld.db.close();
    sharedDefaultWorld = null;
  }
}, 30_000);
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

function world(extra?: (threads: string) => void, opts: { devMode?: boolean; isolated?: boolean } = {}): World {
  if (!extra && !opts.devMode && !opts.isolated) {
    if (!sharedDefaultWorld) {
      sharedDefaultWorld = createFreshWorld();
    }
    const base = sharedDefaultWorld;
    return {
      ...base,
      orb: (name: string) => createOrb(base.db, { command_id: `orb-cmd-${name}-${++sharedOrbSeq}`, sector_id: (base.db.query("SELECT id FROM sectors LIMIT 1").get() as { id: number }).id, name: `${name}-${sharedOrbSeq}`, network: "probe-net" }).orb.id,
    };
  }
  return createFreshWorld(extra, opts);
}
function createFreshWorld(extra?: (threads: string) => void, opts: { devMode?: boolean; isolated?: boolean } = {}): World {
  const dataDir = mkdtempSync(join(tmpdir(), "agentix-sb-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-th-"));
  writeThread(threads, "probe-net", { network: { id: "paper", custody: "thread" }, permissions: ["storage::isolated"] });
  writeThread(threads, "bare-net", { network: { id: "paper", custody: "thread" } });
  writeThread(threads, "probe-two", { network: { id: "paper", custody: "thread" }, permissions: ["storage::isolated"] });
  extra?.(threads);
  const db = openDatabase(join(dataDir, "agentix.db"));
  migrate(db);
  const logs: object[] = [];
  const log = (event: string, detail?: Record<string, unknown>) => void logs.push({ event, ...detail });
  discoverReleases(db, threads, dataDir, log);
  const bus = createBus({ log });
  // The router and `call`, as the host wires them (build plan 6.2a and 6.2b).
  let sandboxes!: Sandboxes;
  const rooms = createRooms({ declared: () => declaredRooms(db), log, onWanted: (id, w) => { if (id !== null) sandboxes.roomsChanged(id, w); } });
  const gates = createGates({ onPaper: () => false, log });
  const tools = createTools({ tool: (name, orb) => declaredTool(db, name, orb), deliver: (t, orb, input, deadline) => deliverTool(db, sandboxes, t, orb, input, deadline), gates, log });
  sandboxes = createSandboxes({ dataDir, db: () => db, log, gates, ...(opts.devMode ? { devMode: true } : {}), kit: { rooms, tools: () => tools, declared: () => declaredRooms(db) } });
  const { sector } = createSector(db, { command_id: "sector-cmd-1", name: "S", mode: "paper" });
  for (const r of listReleases(db)) {
    if (r.state === "installed" && sectorThreadModeProblem(r.manifest, sector.mode) === null) {
      installSectorThread(db, sector.id, r.name);
    }
  }
  const w: World = {
    dataDir,
    threads,
    db,
    sandboxes,
    bus,
    rooms,
    tools,
    logs,
    orb: (name) => createOrb(db, { command_id: `orb-cmd-${name}`, sector_id: sector.id, name, network: "probe-net" }).orb.id,
    scope: (thread, orb) => {
      const inst = db.query<{ instance_id: number | null }, [number]>("SELECT instance_id FROM orbs WHERE id = ?").get(orb);
      return { kind: "instance", instance_id: inst?.instance_id ?? orb, thread, orb_id: orb, sector_id: sector.id, release_hash: installedRelease(db, thread)!.hash };
    },
    scope2: (thread, orb, sectorId) => {
      const inst = db.query<{ instance_id: number | null }, [number]>("SELECT instance_id FROM orbs WHERE id = ?").get(orb);
      return { kind: "instance", instance_id: inst?.instance_id ?? orb, thread, orb_id: orb, sector_id: sectorId, release_hash: installedRelease(db, thread)!.hash };
    },
  };
  if (extra || opts.devMode || opts.isolated) worlds.push(w);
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
    const ra = (await w.sandboxes.call(w.scope("probe-net", a), "probe_env", {})) as any;
    const rb = (await w.sandboxes.call(w.scope("probe-net", b), "probe_env", {})) as any;
    expect(ra.scope.orb_id).toBe(a);
    expect(rb.scope.orb_id).toBe(b);
    expect(w.sandboxes.list().length).toBe(2);
    expect(new Set(w.sandboxes.list().map((s) => s.pid)).size).toBe(2);
  });

  test("a thread's storage is its own: naming another orb in the request does nothing", async () => {
    const w = world();
    const [a, b] = [w.orb("a"), w.orb("b")];
    const net = (o: number) => w.scope("probe-net", o);
    await w.sandboxes.call(net(a), "probe_host", { path: "/storage", method: "PUT", body: JSON.stringify({ secret: "orb-a" }) });
    const fromB = (await w.sandboxes.call(net(b), "probe_host", { path: `/storage?orb_id=${a}` })) as any;
    expect(fromB.text).toBe("{}");
    const fromA = (await w.sandboxes.call(net(a), "probe_host", { path: "/storage" })) as any;
    expect(JSON.parse(fromA.text)).toEqual({ secret: "orb-a" });
  });

  test("two threads can't read each other's storage (threads never call threads)", async () => {
    const w = world();
    const a = w.orb("a");
    const b = createOrb(w.db, { command_id: `orb-cmd-two-${++sharedOrbSeq}`, sector_id: 1, name: `two-${sharedOrbSeq}`, network: "probe-two" }).orb.id;
    await w.sandboxes.call(w.scope("probe-net", a), "probe_host", { path: "/storage", method: "PUT", body: '{"mine":1}' });
    const other = (await w.sandboxes.call(w.scope("probe-two", b), "probe_host", { path: "/storage" })) as any;
    expect(other.text).toBe("{}");
  });

  test("the host's side is out of a thread's reach: it holds only the bindings it asked for", async () => {
    const w = world();
    const env = (await w.sandboxes.call(w.scope("probe-net", w.orb("a")), "probe_env", {})) as any;
    expect(env.keys).not.toContain("HOST");
  });
});

describe("permissions bound what a thread can reach (16 F03)", () => {
  test("a thread with no permissions has no way out at all", async () => {
    const w = world();
    const sector = w.db.query("SELECT id FROM sectors").get() as { id: number };
    const orb = w.db.query("INSERT INTO orbs (sector_id, command_id, network, name, state, created_at) VALUES (?, 'x-cmd-0001', 'bare', 'b', 'created', 1) RETURNING id").get(sector.id) as { id: number };
    const scope: Scope = { kind: "instance", instance_id: orb.id, thread: "bare-net", orb_id: orb.id, sector_id: sector.id, release_hash: installedRelease(w.db, "bare-net")!.hash };
    const env = (await w.sandboxes.call(scope, "probe_env", {})) as any;
    // KIT is the thread's own Durable Object, where its kit socket lives (build plan 6.2c): no way out.
    expect(env.keys.sort()).toEqual(["KIT", "SCOPE", "mode"]);
    expect(((await w.sandboxes.call(scope, "probe_host", { path: "/storage" })) as any).nobinding).toBe(true);
  });

  test("no signing or wallet binding exists for any thread", async () => {
    const w = world();
    const env = (await w.sandboxes.call(w.scope("probe-net", w.orb("a")), "probe_env", {})) as any;
    expect(env.keys.sort()).toEqual(["KIT", "SCOPE", "mode", "storage"]);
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
      expect(await w.sandboxes.call(s, "probe_fetch", { to })).toEqual({ blocked: true });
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
    expect(((await w.sandboxes.call(s, "probe_env", {})) as any).process).toBe("undefined");
  });
});

describe("a thread's storage holds a write of up to 128 MiB (decision 43)", () => {
  test("a 20 MiB write is stored and reads back intact", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    const bytes = 20 * 1024 * 1024;
    expect(await w.sandboxes.call(s, "probe_fill", { bytes }, 60_000)).toEqual({ wrote: true });
    expect(await w.sandboxes.call(s, "probe_pad", { bytes }, 60_000)).toEqual({ intact: true });
  }, 120_000);
});

describe("the process lifecycle (16 F02)", () => {
  test("three callers at once get one worker, and stopping leaves nothing", async () => {
    const w = world(undefined, { isolated: true });
    const s = w.scope("probe-net", w.orb("a"));
    const got = await Promise.all([w.sandboxes.get(s), w.sandboxes.get(s), w.sandboxes.get(s)]);
    expect(new Set(got.map((g) => g.proc.pid)).size).toBe(1);
    expect(w.sandboxes.list().length).toBe(1);
    const pid = got[0]!.proc.pid;
    await w.sandboxes.stopAll();
    expect(alive(pid)).toBe(false);
    expect(readdirSync(join(w.dataDir, "sandboxes"))).toEqual([]);
  });

  test("after a finished stop, the exit leaves a newer host's socket folder alone", async () => {
    // A finished stopAll removed the folder, and then the lock can go to a newer host on the same data folder,
    // which makes the folder again. This host's exit (killWorkers) must not delete it.
    const w = world(undefined, { isolated: true });
    await w.sandboxes.get(w.scope("probe-net", w.orb("a")));
    await w.sandboxes.stopAll();
    const folder = socketFolderPath(w.dataDir);
    expect(existsSync(folder)).toBe(false);
    socketFolder(w.dataDir); // the newer host's
    w.sandboxes.killWorkers();
    expect(existsSync(folder)).toBe(true);
    rmSync(folder, { recursive: true, force: true });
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
    await expect(w.sandboxes.get(w.scope("mute-net", w.orb("a")))).rejects.toThrow("doesn't speak agentix:thread");
    expect(w.sandboxes.list()).toEqual([]);
  });

  test("a worker killed from outside is replaced on the next call, and its storage is still there", async () => {
    const w = world(undefined, { isolated: true });
    const s = w.scope("probe-net", w.orb("a"));
    await w.sandboxes.call(s, "probe_host", { path: "/storage", method: "PUT", body: '{"kept":true}' });
    const first = await pidOf(w, s);
    process.kill(first, "SIGKILL");
    while (w.sandboxes.list().length) await Bun.sleep(10);
    const again = (await w.sandboxes.call(s, "probe_host", { path: "/storage" })) as any;
    expect(JSON.parse(again.text)).toEqual({ kept: true });
    expect(await pidOf(w, s)).not.toBe(first);
  });

  // kit/thread rule 3: one message's handler isn't awaited before the next.
  test("a slow call doesn't hold up the next one on the same worker", async () => {
    const w = world();
    const one = w.scope("probe-net", w.orb("a"));
    await w.sandboxes.get(one);
    const slow = w.sandboxes.call(one, "probe_sleep", { ms: 1500 });
    const started = Date.now();
    await w.sandboxes.call(one, "probe_env", {});
    expect(Date.now() - started).toBeLessThan(1000);
    await slow;
  });

  test("a hung thread is marked unhealthy after three timeouts, and recovers when it answers", async () => {
    const w = world(undefined, { isolated: true });
    const s = w.scope("probe-net", w.orb("a"));
    const state = () => w.sandboxes.list()[0]!.state;
    for (let i = 0; i < 3; i++) {
      await expect(w.sandboxes.call(s, "probe_sleep", { ms: 400 }, 30)).rejects.toThrow("didn't answer");
    }
    expect(state()).toBe("unhealthy");
    await w.sandboxes.call(s, "probe_env", {});
    expect(state()).toBe("ready");
  });
});

describe("a release is its bytes (16 F04)", () => {
  test("a revoked release doesn't start, for an orb or for anyone, and a revoking one still does", async () => {
    const w = world(undefined, { isolated: true });
    const a = w.orb("a");
    const scope = w.scope("probe-net", a);
    const revoke = (state: string) => w.db.run("UPDATE thread_registry SET state = ? WHERE hash = ?", [state, scope.release_hash]);
    revoke("revoking");
    await expect(w.sandboxes.get(scope)).resolves.toBeDefined();
    await w.sandboxes.stopFor(a);
    revoke("revoked");
    await expect(w.sandboxes.get(scope)).rejects.toThrow("you revoked your trust");
    await expect(w.sandboxes.get({ kind: "public", thread: scope.thread, release_hash: scope.release_hash })).rejects.toBeInstanceOf(ThreadUnavailable);
  });

  test("changing a stored release's code stops it starting", async () => {
    const w = world(undefined, { isolated: true });
    const s = w.scope("probe-net", w.orb("a"));
    writeFileSync(join(w.dataDir, "releases", s.release_hash, "logic/worker.js"), PROBE + "\n// tampered");
    await expect(w.sandboxes.get(s)).rejects.toThrow("doesn't match its hash");
  });

  test("a changed byte in a binary file is a changed release, even if it isn't valid text", async () => {
    const w = world(undefined, { isolated: true });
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
    const w = world(undefined, { isolated: true });
    const a = w.orb("a");
    const old = w.scope("probe-net", a);
    const threads = w.threads;
    writeFileSync(join(threads, "probe-net/logic/worker.js"), `${PROBE}\n// NEW CODE\n`);
    discoverReleases(w.db, threads, w.dataDir, () => {});
    expect(byHash(w.db, old.release_hash)!.state).toBe("superseded");
    expect(installedRelease(w.db, "probe-net")!.hash).not.toBe(old.release_hash);
    await expect(w.sandboxes.call(old, "nothing", {})).rejects.toThrow("has no tool");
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
    const { orb } = createOrb(w.db, { command_id: "orb-cmd-real", sector_id: 1, name: "r", network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] });
    await w.sandboxes.openPaperAccount(orb.id);
    await w.sandboxes.openPaperAccount(orb.id);
    const bal = await w.sandboxes.statementOf(orb.id, null);
    expect(bal.balances).toEqual([{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }]);
    expect(bal.simulated).toBe(true);

    const venue = w.scope("paper-net", orb.id); // the orb's one thread, with the paper venue in front
    const qty = { amount: "250000000000000000", asset: "paper:eth", decimals: 18 };
    const trade = { name: "trade", arguments: { action_id: "act_1", effect: "open", thread: "paper-net", spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty } } };
    const first = (await w.sandboxes.call(venue, trade.name, trade.arguments)) as any;
    expect(first.action_id).toBe("act_1");
    expect(first.filled).toEqual(qty);
    await w.sandboxes.stop((await w.sandboxes.get(venue)));
    const replay = (await w.sandboxes.call(venue, trade.name, trade.arguments)) as any;
    expect(replay.price).toBe(first.price);
    const stored = JSON.parse((w.db.query("SELECT data FROM instance_storage WHERE instance_id = ? AND kind = 'paper'").get(orb.instance_id!) as { data: string }).data);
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
      cpSync(join(import.meta.dir, "../fixtures/paper-threads"), t, { recursive: true });
    });

  test("a real thread on a paper orb refuses every tool, however it is asked, and nothing reaches it", async () => {
    const w = paperWorld();
    const { orb, thread } = onPaper(w);
    // The entry answers: its order tools are never reached, whatever is asked or however.
    await w.sandboxes.call(thread, "open_account", { starting: [{ amount: "1000000", asset: "erc20:usdc", decimals: 6 }] });
    for (const name of ["trade", "cancel"]) {
      await w.sandboxes.call(thread, name, { action_id: `act_${name}`, target: "act_x", effect: "open", spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1", asset: "erc20:eth", decimals: 18 } } }).catch(() => {});
    }
    for (const name of ["transfer", "sign", "anything"]) await expect(w.sandboxes.call(thread, name, {})).rejects.toThrow("has no tool");
    expect(w.db.query("SELECT data FROM instance_storage WHERE instance_id = ? AND kind = 'thread'").get(orb.instance_id!)).toBeNull();
    expect(((await w.sandboxes.ask(thread, "instruments", {})) as unknown[]).length).toBeGreaterThan(0);
  }, 30_000);

  test("the entry's account and its settings stay out of the thread's reach", async () => {
    const w = paperWorld();
    const { thread } = onPaper(w);
    const given = ((await w.sandboxes.ask(thread, "probe_env", {})) as { keys: string[] }).keys;
    for (const name of ["account", "PAPER", "orb"]) expect(given).not.toContain(name); // it asked for no read:orb, and this is the entry's
  }, 30_000);

  test("the same thread on a live orb does take tools", async () => {
    const w = paperWorld();
    const { sector } = createSector(w.db, { command_id: "sector-cmd-live", name: "L", mode: "live" });
    installSectorThread(w.db, sector.id, "real-net");
    const { orb } = createOrb(w.db, { command_id: "orb-cmd-live", sector_id: sector.id, name: "r", network: "real-net" });
    const reply = (await w.sandboxes.call(w.scope2("real-net", orb.id, sector.id), "trade", { action_id: "act_live" })) as any;
    expect(reply.action_id).toBe("act_live");
  }, 30_000);
});

describe("things at the same time", () => {
  const paperOrb = async (w: World, id: string) => {
    const { orb } = createOrb(w.db, { command_id: id, sector_id: 1, name: "r", network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }], costs: { fee_in: "quote" } });
    await w.sandboxes.openPaperAccount(orb.id);
    return { orb, venue: w.scope("paper-net", orb.id) };
  };
  const heldEth = (w: World, orbId: number) => JSON.parse((w.db.query("SELECT data FROM instance_storage WHERE instance_id = (SELECT instance_id FROM orbs WHERE id = ?) AND kind = 'paper'").get(orbId) as { data: string }).data);

  test("twenty trades at once on one sandbox: twenty in the book, none lost", async () => {
    const w = world((t) => cpSync(REPO_THREADS, t, { recursive: true }));
    const { orb, venue } = await paperOrb(w, "orb-cmd-many");
    const qty = { amount: "1", asset: "paper:eth", decimals: 18 };
    const trade = (i: number) => ({ name: "trade", arguments: { action_id: `act_${i}`, effect: "open", thread: "paper-net", spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty } } });
    const replies = (await Promise.all(Array.from({ length: 20 }, (_, i) => w.sandboxes.call(venue, trade(i).name, trade(i).arguments, 30_000)))) as any[];
    expect(replies.every((r) => r.state === "filled")).toBe(true);
    const stored = heldEth(w, orb.id);
    expect(Object.keys(stored.actions).length).toBe(20);
    expect(stored.balances["paper:eth"].amount).toBe("20");
  }, 40_000);

  test("the same trade twenty times at once is still one trade", async () => {
    const w = world((t) => cpSync(REPO_THREADS, t, { recursive: true }));
    const { orb, venue } = await paperOrb(w, "orb-cmd-same");
    const trade = { name: "trade", arguments: { action_id: "act_same", effect: "open", thread: "paper-net", spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 18 } } } };
    await Promise.all(Array.from({ length: 20 }, () => w.sandboxes.call(venue, trade.name, trade.arguments)));
    expect(heldEth(w, orb.id).balances["paper:eth"].amount).toBe("1");
  }, 40_000);

  test("two writes from one version: one wins, one is refused, none lost silently", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    const put = (body: string) => w.sandboxes.call(s, "probe_host", { path: "/storage", method: "PUT", body, ifMatch: '"0"' });
    const results = (await Promise.all([put('{"who":"a"}'), put('{"who":"b"}')])) as any[];
    expect(results.map((r) => r.status).sort()).toEqual([204, 412]);
  });

  test("a call while its worker is stopping gets a fresh worker", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    const first = await w.sandboxes.get(s);
    const going = w.sandboxes.stop(first);
    const again = await w.sandboxes.call(s, "probe_env", {});
    await going;
    expect((again as any).scope.orb_id).toBe(s.orb_id);
    expect(await pidOf(w, s)).not.toBe(first.proc.pid);
  });

  test("stopped, then asked again right away: a fresh worker, and its storage is still there", async () => {
    const w = world();
    const s = w.scope("probe-net", w.orb("a"));
    await w.sandboxes.call(s, "probe_host", { path: "/storage", method: "PUT", body: '{"kept":1}' });
    const before = await pidOf(w, s);
    await w.sandboxes.stopFor(s.orb_id!, s.thread);
    const r = (await w.sandboxes.call(s, "probe_host", { path: "/storage" })) as any;
    expect(JSON.parse(r.text)).toEqual({ kept: 1 });
    expect(await pidOf(w, s)).not.toBe(before);
  });

  test("a downgrade in the folder stays waiting, and the installed release stays", async () => {
    const w = world(undefined, { isolated: true });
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
    const w = world(undefined, { isolated: true });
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
import { thread, publish, Says } from "agentix:thread";
let wanted = [];
const heard = [];
export default thread({
  tools: {
    double: ({ n }) => ({ n: n * 2 }),
    heard: () => ({ rooms: wanted, heard }),
    says: () => { throw new Says("the venue says wait", { kind: "rate_limited", retry_after_ms: 1000 }); },
    boom: () => { throw new Error("broken"); },
    bad: () => ({ n: "not a number" }),
    rain: ({ city, mm }) => { publish("data.probe-kit.rain." + city, [mm === undefined ? {} : { mm }], { time: 1_700_000_000_000 }); return { n: 0 }; },
    secret: () => ({ n: 1 }),
  },
  onRooms(rooms) { wanted = rooms; },
  // A clock message: it reads its venue afterwards, which here takes 300 ms.
  async on(room, body, _env, _error, at) {
    if (room === "clock.1s") await new Promise((r) => setTimeout(r, 300));
    heard.push({ room, body, time: at?.time });
  },
});`;
const obj = { type: "object" };
const num = { type: "object", required: ["n"], properties: { n: { type: "number" } } };
const KIT_MANIFEST = {
  rooms: { "data.probe-kit.rain.{city}": { body: { type: "object", required: ["mm"], properties: { mm: { type: "number" } } } } },
  tools: { double: { input: obj, output: num }, heard: { input: obj, output: obj }, says: { input: obj, output: obj }, boom: { input: obj, output: obj }, bad: { input: obj, output: num }, rain: { input: obj, output: num } },
  listens: [{ room: "clock.1s", last: 3 }],
};
function instanceIdOf(w: World, thread: string): number {
  const row = w.db.query<{ id: number }, [string]>("SELECT id FROM instances WHERE thread = ? ORDER BY id LIMIT 1").get(thread);
  if (row) return row.id;
  return installSectorThread(w.db, 1, thread).instance_id!;
}
function targetOf(w: World, thread: string, instanceId?: number) {
  const releaseHash = installedRelease(w.db, thread)!.hash;
  if (instanceId !== undefined) {
    return { host: true as const, target: { kind: "instance" as const, instanceId, sectorId: 1, thread, releaseHash, orbId: null } };
  }
  return { host: true as const, target: { kind: "public" as const, thread, releaseHash } };
}

function kitWorld() {
  return world((threads) => writeThread(threads, "probe-kit", KIT_MANIFEST, KIT_THREAD));
}
const settle = async (w: World) => {
  await Bun.sleep(50);
  await w.rooms.drain();
};

describe("a thread on the kit", () => {
  test("publishes a room and answers a tool, in the same host as a shipped thread", async () => {
    // proves: threads/kit/overview.2, threads/kit/publish.3
    const w = kitWorld();
    const orb = w.orb("a");
    const kitId = instanceIdOf(w, "probe-kit");
    const kitHost = targetOf(w, "probe-kit", kitId);
    // The shipped kind: MCP, on the old kit.
    expect(((await w.sandboxes.call(w.scope("probe-net", orb), "probe_env", {})) as any).scope.orb_id).toBe(orb);
    // The kit kind, beside it.
    expect(await w.tools.call("probe-kit.double", { n: 21 }, kitHost)).toEqual({ n: 42 });
    const got: RoomMessage[] = [];
    w.rooms.subscribe("data.probe-kit.rain.miami", { last: 5, who: "host", instanceId: kitId }, (m) => void got.push(m));
    await w.tools.call("probe-kit.rain", { city: "miami", mm: 3 }, kitHost);
    await settle(w);
    // proves: threads/rooms/overview.1
    expect(got.map((m) => ("body" in m ? m.body : m))).toEqual([[{ mm: 3 }]]);
    expect(got[0]).toMatchObject({ time: 1_700_000_000_000 });
    expect(got[0]!.source).toBe("probe-kit@1.0.0");
  });

  test("a publish outside its rooms, or a body that doesn't fit, is refused by the host and delivered to nobody", async () => {
    // proves: threads/kit/publish.1, threads/kit/publish.2, threads/kit/overview.1
    const w = kitWorld();
    const kitId = instanceIdOf(w, "probe-kit");
    const kitHost = targetOf(w, "probe-kit", kitId);
    const got: RoomMessage[] = [];
    w.rooms.subscribe("data.probe-kit.rain.miami", { last: 5, who: "host", instanceId: kitId }, (m) => void got.push(m));
    await w.tools.call("probe-kit.rain", { city: "miami" }, kitHost); // no mm: doesn't fit
    await settle(w);
    expect(got).toEqual([]);
    expect(w.logs).toContainEqual(expect.objectContaining({ event: "kit-publish-refused", room: "data.probe-kit.rain.miami" }));
  });

  test("it hears which of its rooms have listeners with each `last`, and joins `listens` at start with its declared last", async () => {
    // proves: threads/kit/thread.1, threads/kit/thread.4, threads/kit/overview.4
    const w = kitWorld();
    const kitId = instanceIdOf(w, "probe-kit");
    const kitHost = targetOf(w, "probe-kit", kitId);
    await w.tools.call("probe-kit.double", { n: 1 }, kitHost); // it starts
    w.rooms.subscribe("data.probe-kit.rain.miami", { last: 7, who: "host", instanceId: kitId }, () => {});
    w.rooms.publish({ thread: "host", orb: 0, source: "host" }, "clock.1s", [{ interval: "1s", time: 1_700_000_000_000 }], { time: 1_700_000_000_000 });
    await settle(w);
    // proves: threads/kit/thread.3
    // Its read on the clock message takes 300 ms, and the next message doesn't wait for it.
    const t0 = performance.now();
    expect(await w.tools.call("probe-kit.double", { n: 2 }, kitHost)).toEqual({ n: 4 });
    expect(performance.now() - t0).toBeLessThan(200);
    await Bun.sleep(400);
    const seen = (await w.tools.call("probe-kit.heard", {}, kitHost)) as any;
    expect(seen.rooms).toEqual([{ name: "data.probe-kit.rain.miami", last: 7, city: "miami" }]);
    expect(seen.heard).toEqual([{ room: "clock.1s", body: [{ interval: "1s", time: 1_700_000_000_000 }], time: 1_700_000_000_000 }]);
    expect(w.rooms.listeners()).toContainEqual(expect.objectContaining({ room: "clock.1s", last: 3 }));
  });

  test("Says is the one error shape; anything else counts as the thread failing", async () => {
    // proves: threads/kit/says.1, threads/kit/says.2, threads/kit/overview.4
    const w = kitWorld();
    const kitHost = targetOf(w, "probe-kit");
    await expect(w.tools.call("probe-kit.boom", {}, kitHost)).rejects.toMatchObject({ error: { kind: "invalid" } });
    await expect(w.tools.call("probe-kit.bad", {}, kitHost)).rejects.toMatchObject({ error: { kind: "invalid", message: expect.stringContaining("output") } });
    await expect(w.tools.call("probe-kit.says", {}, kitHost)).rejects.toMatchObject({ error: { kind: "rate_limited", message: "the venue says wait", retry_after_ms: 1000 } });
    // It said wait: the gate is shut, and a routine read is answered at once, without reaching it.
    const after = w.tools.call("probe-kit.double", { n: 1 }, kitHost);
    await expect(after).rejects.toBeInstanceOf(CallFailed);
    await expect(after).rejects.toMatchObject({ error: { kind: "rate_limited" } });
  });

  test("a call to a tool the manifest doesn't declare never reaches the thread", async () => {
    // proves: threads/kit/overview.1, threads/kit/call.3
    const w = kitWorld();
    const kitHost = targetOf(w, "probe-kit");
    // The thread's code has `secret`; its manifest doesn't, so it doesn't exist.
    await expect(w.tools.call("probe-kit.secret", {}, kitHost)).rejects.toBeInstanceOf(CallRefused);
  });

  test("it calls only what `calls` names, through the host", async () => {
    // proves: threads/kit/call.1, threads/rooms/overview.11, threads/manifest.2
    // 12.6d: threads never call other threads — manifest `calls` is rejected and `call` is removed from `agentix:thread`.
    const withCalls = Manifest.safeParse({
      name: "probe-kit",
      version: "1.0.0",
      author: "test",
      hosts: [],
      permissions: [],
      capabilities: { simulated: true },
      calls: ["probe-kit.double"],
    });
    expect(withCalls.success).toBe(false);
    const kitMod = await import(THREAD_KIT_URL);
    expect("call" in kitMod).toBe(false);
  });
});

const KIT_NET = `
import { thread, Says } from "agentix:thread";
const ETH = ["paper:eth", "paper:usdc"];
export default thread({
  tools: { double: ({ n }) => ({ n: n * 2 }) },
  serves: {
    instruments: () => [{ assets: ETH, display: "ETH/USDC", kind: "spot", base: "paper:eth", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", lot_step: "0.0001", min_qty: "0.0001", tick_size: "0.01" }],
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
    await w.sandboxes.call(venue, "open_account", { starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] });
    const qty = { amount: "250000000000000000", asset: "paper:eth", decimals: 18 };
    const report = (await w.sandboxes.call(venue, "trade", { action_id: "act_k1", effect: "open", spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty } })) as any;
    expect(report).toMatchObject({ action_id: "act_k1", state: "filled", filled: qty, simulated: true });
    const status = (await w.sandboxes.call(venue, "status", { action_id: "act_k1" })) as any;
    expect(status.state).toBe("filled");
    const statement = (await w.sandboxes.call(venue, "statement", {})) as any;
    expect(statement.balances.find((b: any) => b.asset === "paper:eth").amount).not.toBe("0");
    // Not a money route: the thread answers it.
    expect(await w.tools.call("kit-net.double", { n: 5 }, { host: true, target: { kind: "instance", instanceId: orb.instance_id!, sectorId: orb.sector_id, thread: "kit-net", releaseHash: orb.threads[0]!.release_hash, orbId: orb.id } })).toEqual({ n: 10 });
  });
});

// ── Build plan 6.2c: the shipped threads on the kit, the store, and a venue that pushes ──

describe("paper-net's bars, from its store", () => {
  const ETH = ["paper:eth", "paper:usdc"];
  const paperWorld = () => world((t) => cpSync(REPO_THREADS, t, { recursive: true }));
  const bars = (w: World, input: object) => w.tools.call("paper-net.bars", input, targetOf(w, "paper-net")) as Promise<any>;

  test("from and to are required, from is in and to is out, by open time, and only closed bars", async () => {
    // proves: threads/tools/bars.1, threads/tools/bars.2, threads/tools/bars.6
    const w = paperWorld();
    await expect(bars(w, { assets: ETH, interval: "1h" })).rejects.toMatchObject({ error: { kind: "invalid" } });
    const H = 3_600_000;
    const from = Date.UTC(2026, 1, 1);
    const got = await bars(w, { assets: ETH, interval: "1h", from, to: from + 3 * H });
    expect(got.items.map((i: any) => i.time)).toEqual([from + 2 * H, from + H, from]);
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
    expect(Object.keys(a.items[0]).sort()).toEqual(["body", "time", "visible_at"]);
  });

  test("it serves bars from its store, every bar it published kept there, and gaps filled from the venue", async () => {
    // proves: threads/tools/bars.4, threads/rooms/bar.4, threads/bindings/store.1
    const w = paperWorld();
    const { orb } = createOrb(w.db, { command_id: "orb-cmd-paper-bars-1", sector_id: 1, name: "p1", network: "paper-net", starting: [{ amount: "1000", asset: "paper:usdc", decimals: 6 }] });
    await w.tools.call("paper-net.instruments", {}, targetOf(w, "paper-net", orb.instance_id!)); // it starts
    const room = "market.paper-net.paper:eth-paper:usdc.bar.1h";
    w.rooms.subscribe(room, { last: 3, who: "host", instanceId: orb.instance_id! }, () => {});
    await Bun.sleep(200);
    const tick = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    w.rooms.publish({ thread: "host", orb: 0, source: "host" }, "clock.1h", [{ interval: "1h", time: tick }], { time: tick });
    await Bun.sleep(500);
    const kept = w.db.query("SELECT key, value FROM thread_store WHERE thread = 'paper-net' AND key LIKE 'bars/paper-net/1h/%'").all() as { key: string; value: string }[];
    expect(kept.length).toBeGreaterThan(0);
    // What it keeps is what it serves: change a kept bar, and the next answer is the kept one.
    const row = kept[0]!;
    const items = JSON.parse(row.value);
    const first = items[0];
    items[0] = { ...first, body: { ...first.body, close: 12345 } };
    w.db.query("UPDATE thread_store SET value = ? WHERE thread = 'paper-net' AND key = ?").run(JSON.stringify(items), row.key);
    const got = await bars(w, { assets: ETH, interval: "1h", from: first.time - 2 * 3_600_000, to: first.time + 3_600_000 });
    expect(got.items[0]).toMatchObject({ time: first.time, body: { close: 12345 } });
    // The two before it weren't published: filled from the venue.
    expect(got.items).toHaveLength(3);
  });

  test("a bar room publishes on its clock, closed bars only, as long as its longest listener asked", async () => {
    // proves: threads/rooms/bar.1, threads/rooms/bar.2, threads/rooms/bar.3, threads/kit/thread.1
    const w = paperWorld();
    const { orb } = createOrb(w.db, { command_id: "orb-cmd-paper-bars-2", sector_id: 1, name: "p2", network: "paper-net", starting: [{ amount: "1000", asset: "paper:usdc", decimals: 6 }] });
    await w.tools.call("paper-net.instruments", {}, targetOf(w, "paper-net", orb.instance_id!)); // it starts
    const room = "market.paper-net.paper:eth-paper:usdc.bar.1h";
    const got: RoomMessage[] = [];
    w.rooms.subscribe(room, { last: 3, who: "host", instanceId: orb.instance_id! }, (m) => void got.push(m));
    w.rooms.subscribe(room, { last: 5, who: "host", instanceId: orb.instance_id! }, () => {});
    await Bun.sleep(200);
    const tick = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    w.rooms.publish({ thread: "host", orb: 0, source: "host" }, "clock.1h", [{ interval: "1h", time: tick }], { time: tick });
    await Bun.sleep(500);
    await w.rooms.drain();
    const last = got.at(-1)!;
    const list = ("body" in last ? last.body : []) as { time: number; close: number }[];
    // Newest first: index 0 is the bar that just closed, and the envelope's time is its open time.
    expect(list).toHaveLength(5);
    expect(list[0]!.time).toBe(tick - 3_600_000);
    expect(last).toMatchObject({ time: tick - 3_600_000 });
    for (let i = 1; i < list.length; i++) expect(list[i]!.time).toBe(list[i - 1]!.time - 3_600_000);
    for (const b of list) expect(typeof b.close).toBe("number");
  });
});

describe("the store", () => {
  const put = (db: Database, key: string, value: string, quota?: number) => storeRoute(db, "rain", new Request(`http://host/store?key=${encodeURIComponent(key)}`, { method: "PUT", body: value }), quota);

  test("keys of the thread's own choosing, one store per thread", async () => {
    // proves: threads/bindings/store.1
    const w = world();
    expect((await put(w.db, "a/1", "one")).status).toBe(200);
    expect(await (await storeRoute(w.db, "rain", new Request("http://host/store?key=a%2F1"))).text()).toBe("one");
    expect((await storeRoute(w.db, "other", new Request("http://host/store?key=a%2F1"))).status).toBe(404);
    expect(await (await storeRoute(w.db, "rain", new Request("http://host/store/keys?prefix=a/"))).json()).toEqual(["a/1"]);
  });

  test("a write past the thread's limit fails, saying so, and the rest is kept", async () => {
    // proves: threads/bindings/store.2
    const w = world();
    expect((await put(w.db, "a", "x".repeat(60), 100)).status).toBe(200);
    const over = await put(w.db, "b", "x".repeat(60), 100);
    expect(over.status).toBe(507);
    expect(await over.text()).toContain("full");
    // Rewriting a key counts its new size, not both.
    expect((await put(w.db, "a", "x".repeat(90), 100)).status).toBe(200);
    expect(STORE_QUOTA_BYTES).toBe(100 * 1024 * 1024);
  });

  // A body of `chunks` KiB chunks. `pulled` counts the chunks the route read; the stream is pulled only when read.
  const counting = (chunks: number) => {
    const seen = { pulled: 0 };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (seen.pulled >= chunks) return controller.close();
          seen.pulled++;
          controller.enqueue(new Uint8Array(1024).fill(120));
        },
      },
      { highWaterMark: 0 }
    );
    return { body, seen };
  };

  test("a write declared over the thread's limit is refused with nothing read", async () => {
    // proves: threads/bindings/store.2
    const w = world();
    const { body, seen } = counting(50);
    const req = new Request("http://host/store?key=big", { method: "PUT", body, headers: { "content-length": String(50 * 1024) } } as RequestInit);
    expect((await storeRoute(w.db, "rain", req, 10 * 1024)).status).toBe(507);
    expect(seen.pulled).toBe(0);
  });

  test("a write that turns out over the thread's limit is refused as soon as its count passes it", async () => {
    // proves: threads/bindings/store.2
    const w = world();
    const { body, seen } = counting(50);
    expect((await storeRoute(w.db, "rain", new Request("http://host/store?key=big", { method: "PUT", body }), 10 * 1024)).status).toBe(507);
    expect(seen.pulled).toBe(11); // ten KiB fit; the eleventh chunk takes it over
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
    socket.addEventListener("message", (e) => publish("data.push-feed.ticks", [{ v: String(e.data) }], { time: 1700000000000 }));
  },
});`;
    const w = world((t) => writeThread(t, "push-feed", { hosts: [`http://127.0.0.1:${venue.port}`], rooms: { "data.push-feed.ticks": { body: { type: "object" } } } }, PUSH), { devMode: true });
    const got: string[] = [];
    // It reaches this machine, so it waits for your trust at install, as any such release does.
    for (const r of listReleases(w.db)) if (r.name === "push-feed" && r.state === "scanned") trustRelease(w.db, r.hash);
    const installed = installSectorThread(w.db, 1, "push-feed");
    const pushInstId = installed.instance_id!;
    await w.sandboxes.get({ kind: "instance", instance_id: pushInstId, thread: "push-feed", orb_id: null, sector_id: 1, release_hash: installedRelease(w.db, "push-feed")!.hash }).catch(() => {});
    w.rooms.subscribe("data.push-feed.ticks", { last: 1, who: "host", instanceId: pushInstId }, (m) => void ("body" in m && got.push((m.body[0] as { v: string }).v)));
    await Bun.sleep(1500);
    await w.rooms.drain();
    // Nothing from the host after it was told its room had a listener: each push reached the room.
    expect(got.length).toBeGreaterThanOrEqual(3);
    expect(got[0]).toBe("v1");
  });
});
