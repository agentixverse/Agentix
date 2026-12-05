import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { createRooms, type Declared, type RoomMessage } from "../../src/infrastructure/rooms";
import { declaredRooms, HOST_ROOMS } from "../../src/infrastructure/declared";
import { createSector } from "../../src/tradespace/sectors";
import { createOrb, connected } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { sandboxesWithKit } from "../../src/sandbox/kit-host";
import { startProgram } from "../../src/composer/runtime";
import { sweepComposerProcs } from "../../src/sandbox/composer-spawn";
import { storeProgram } from "../../src/composer/store";
import { storeFiles } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

function seedRelease(
  db: ReturnType<typeof freshDb>,
  opts: {
    hash: string;
    name: string;
    version?: string;
    network?: { id: string; custody: "thread" | "wallet" };
    capabilities?: Record<string, unknown>;
    tools?: Record<string, unknown>;
  },
) {
  const manifest = {
    name: opts.name,
    version: opts.version ?? "1.0.0",
    author: "test",
    hosts: [],
    permissions: ["storage::isolated"],
    ...(opts.network ? { network: opts.network } : {}),
    capabilities: opts.capabilities ?? {
      ...(opts.network
        ? {
            simulated: false,
            trade: { spot: { order_types: ["market"] } },
            statement: { positions: true },
          }
        : {
            data: { topics: [{ name: "events", body: { type: "object" }, history_days: 7 }] },
          }),
    },
    ...(opts.tools ? { tools: opts.tools } : {}),
  };
  db.run(
    "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'installed', ?)",
    [opts.hash, opts.name, manifest.version, JSON.stringify(manifest), Date.now()],
  );
  return manifest;
}

function writeTestThread(dataDir: string, name: string, version: string, workerCode: string, manifestExtra: Record<string, unknown> = {}) {
  const manifest = Manifest.parse({
    name,
    version,
    author: "test",
    hosts: [],
    permissions: ["storage::isolated"],
    capabilities: {
      data: { topics: [{ name: "events", body: { type: "object" }, history_days: 0 }] },
    },
    tools: {
      ping: { input: { type: "object" }, output: { type: "object" } },
      slow: { input: { type: "object" }, output: { type: "object" } },
    },
    ...manifestExtra,
  });
  const hash = storeFiles(dataDir, manifest, { "agx.json": Buffer.from(JSON.stringify(manifest)), "logic/worker.js": Buffer.from(workerCode) });
  return { manifest, hash };
}

describe("12.6c instance-scoped rooms, Composer round-trip & worker lifecycle", () => {
  test("P2 & P3: two orbs on one venue + one feed under two keys round-trip through Composer WASM", async () => {
    const db = freshDb();
    const dataDir = mkdtempSync(join(tmpdir(), "agx-126c-p2p3-"));
    const owner = Symbol("p2p3");
    try {
      seedRelease(db, { hash: "h-hsk-1", name: "hsk-chain", network: { id: "hsk", custody: "wallet" } });
      seedRelease(db, { hash: "h-feed-1", name: "feed" });

      const { sector } = createSector(db, { command_id: "s1", name: "live-1", mode: "live" });
      installSectorThread(db, sector.id, "hsk-chain");
      const feedInst = installSectorThread(db, sector.id, "feed").instance_id!;

      const { orb: orbA } = createOrb(db, { command_id: "oA", sector_id: sector.id, name: "A", network: "hsk-chain" });
      const { orb: orbB } = createOrb(db, { command_id: "oB", sector_id: sector.id, name: "B", network: "hsk-chain" });
      connected(db, orbA.id, "0xAAA");
      connected(db, orbB.id, "0xBBB");

      // Create a deployment with bindings: main -> orbA, hedge -> orbB, feed -> feedInst
      const now = Date.now();
      const strategyFile = JSON.stringify({
        agentix: 2,
        name: "dual-orb-rooms",
        uses: {
          main: { orb: "hsk-chain" },
          hedge: { orb: "hsk-chain" },
          feed: { thread: "feed" },
        },
        inputs: {},
        rooms: {
          acct_main: { from: "main", room: "statement.hsk-chain", last: 1 },
          acct_hedge: { from: "hedge", room: "statement.hsk-chain", last: 1 },
          feed_a: { from: "feed", room: "data.feed.events", last: 1 },
          feed_b: { from: "feed", room: "data.feed.events", last: 1 },
        },
        tree: { id: "root", kind: "line", children: [{ id: "w", kind: "wait", if: "false" }] },
      });
      const surface = JSON.stringify({
        orbs: {
          main: { thread: "hsk-chain", rooms: ["statement.hsk-chain"] },
          hedge: { thread: "hsk-chain", rooms: ["statement.hsk-chain"] },
        },
        threads: {
          feed: { rooms: ["data.feed.events"] },
        },
      });
      db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'th1', 'dual', ?)", [now]);
      db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'fh1', ?)", [now]);
      db.run(
        "INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, file, surface, surface_hash, created_at) VALUES (1, ?, 1, 'deployed', 'd1', 'dh1', ?, ?, 'sh1', ?)",
        [sector.id, strategyFile, surface, now],
      );
      const depId = 1;
      storeProgram(db, depId, strategyFile, surface, "sh1");
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'main', ?)", [depId, orbA.instance_id!]);
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'hedge', ?)", [depId, orbB.instance_id!]);
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'feed', ?)", [depId, feedInst]);

      const rooms = createRooms({ declared: () => declaredRooms(db), log: () => {} });
      const subCalls: { room: string; instanceId: number | null }[] = [];
      const delivered: unknown[] = [];

      const prog = await startProgram({
        owner,
        db,
        deploymentId: depId,
        sectorId: sector.id,
        orbId: orbA.id,
        dataDir,
        checkFile: async () => ({ passed: true }),
        sendDoorAsk: async () => ({ status: "done" }),
        subscribeRoom: (room, last, onMessage, opts) => {
          subCalls.push({ room, instanceId: opts?.instanceId ?? null });
          return rooms.subscribe(room, { last, who: "host", instanceId: opts?.instanceId ?? null, name: `composer:${depId}` }, (m) => {
            if ("body" in m) onMessage({ room: m.room, body: m.body, time: m.time, visible_at: m.visible_at });
          });
        },
      });

      // Intercept handle.take to observe exact DataEvent payloads delivered to Composer WASM
      const origTake = prog.handle.take.bind(prog.handle);
      prog.handle.take = async (ev: unknown) => {
        delivered.push(ev);
        return origTake(ev);
      };

      // Verify subscriptions: 2 distinct (instanceId, statement.hsk-chain) + 1 shared (feedInst, data.feed.events)
      expect(subCalls.filter((s) => s.room === "statement.hsk-chain").map((s) => s.instanceId).sort()).toEqual(
        [orbA.instance_id!, orbB.instance_id!].sort(),
      );
      expect(subCalls.filter((s) => s.room === "data.feed.events")).toEqual([
        { room: "data.feed.events", instanceId: feedInst },
      ]);

      // Publish statement on orbA only -> only acct_main receives it
      const stmtA = { as_of: 1000, balances: [], positions: [] };
      rooms.publish({ thread: "hsk-chain", instanceId: orbA.instance_id!, source: "hsk-chain@1.0.0" }, "statement.hsk-chain", [stmtA], { time: 1000 });
      await rooms.drain();
      await prog.drain();

      const mainEvents = delivered.filter((e: any) => e.kind === "data" && e.key === "acct_main");
      const hedgeEvents = delivered.filter((e: any) => e.kind === "data" && e.key === "acct_hedge");
      expect(mainEvents.length).toBe(1);
      expect((mainEvents[0] as any).body).toEqual([stmtA]);
      expect(hedgeEvents.length).toBe(0);

      // Publish statement on orbB -> only acct_hedge receives it
      const stmtB = { as_of: 2000, balances: [], positions: [] };
      rooms.publish({ thread: "hsk-chain", instanceId: orbB.instance_id!, source: "hsk-chain@1.0.0" }, "statement.hsk-chain", [stmtB], { time: 2000 });
      await rooms.drain();
      await prog.drain();

      const hedgeEventsAfter = delivered.filter((e: any) => e.kind === "data" && e.key === "acct_hedge");
      expect(hedgeEventsAfter.length).toBe(1);
      expect((hedgeEventsAfter[0] as any).body).toEqual([stmtB]);

      // Publish one event on feed -> BOTH feed_a and feed_b receive it
      rooms.publish({ thread: "feed", instanceId: feedInst, source: "feed@1.0.0" }, "data.feed.events", [{ tick: 42 }], { time: 3000 });
      await rooms.drain();
      await prog.drain();

      const feedAEvents = delivered.filter((e: any) => e.kind === "data" && e.key === "feed_a");
      const feedBEvents = delivered.filter((e: any) => e.kind === "data" && e.key === "feed_b");
      expect(feedAEvents.length).toBe(1);
      expect(feedBEvents.length).toBe(1);
      expect((feedAEvents[0] as any).body).toEqual([{ tick: 42 }]);
      expect((feedBEvents[0] as any).body).toEqual([{ tick: 42 }]);

      await prog.stop();
    } finally {
      await sweepComposerProcs(owner);
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("P4: two sectors running the same data thread are isolated in rooms", async () => {
    const db = freshDb();
    seedRelease(db, { hash: "h-reactive-1", name: "reactive" });
    const { sector: s1 } = createSector(db, { command_id: "s1", name: "lasna", mode: "live" });
    const { sector: s2 } = createSector(db, { command_id: "s2", name: "mainnet", mode: "live" });
    const inst1 = installSectorThread(db, s1.id, "reactive").instance_id!;
    const inst2 = installSectorThread(db, s2.id, "reactive").instance_id!;
    expect(inst1).not.toBe(inst2);

    const rooms = createRooms({ declared: () => declaredRooms(db), log: () => {} });
    const got1: unknown[] = [];
    const got2: unknown[] = [];

    rooms.subscribe("data.reactive.events", { last: 1, who: "host", instanceId: inst1 }, (m: RoomMessage) => {
      if ("body" in m) got1.push(m.body);
    });
    rooms.subscribe("data.reactive.events", { last: 1, who: "host", instanceId: inst2 }, (m: RoomMessage) => {
      if ("body" in m) got2.push(m.body);
    });

    rooms.publish({ thread: "reactive", instanceId: inst1, source: "reactive@1.0.0" }, "data.reactive.events", [{ sector: 1 }], { time: 1000 });
    rooms.publish({ thread: "reactive", instanceId: inst2, source: "reactive@1.0.0" }, "data.reactive.events", [{ sector: 2 }], { time: 2000 });
    await rooms.drain();

    expect(got1).toEqual([[{ sector: 1 }]]);
    expect(got2).toEqual([[{ sector: 2 }]]);
  });

  test("P6: cold start on first listener, 4 listeners share 1 worker, idle out after last leaves", async () => {
    const db = freshDb();
    const root = mkdtempSync(join(tmpdir(), "agx-126c-p6-"));
    const threadsDir = join(root, "threads");
    const dataDir = join(root, "data");
    mkdirSync(threadsDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    const workerCode = `
import { thread, publish } from "agentix:thread";
export { KitObject } from "agentix:thread";
const bootId = Math.random().toString(36).slice(2);
export default thread({
  tools: {
    async ping() { return { bootId }; },
  },
  onRooms(list) {
    for (const r of list) {
      if (r.name === "data.testfeed.events") {
        publish("data.testfeed.events", [{ bootId }], { time: Date.now() });
      }
    }
  },
});
`;
    const rel = writeTestThread(dataDir, "testfeed", "1.0.0", workerCode);
    db.run(
      "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'installed', ?)",
      [rel.hash, "testfeed", "1.0.0", JSON.stringify(rel.manifest), Date.now()],
    );
    const { sector } = createSector(db, { command_id: "s1", name: "live-1", mode: "live" });
    const instId = installSectorThread(db, sector.id, "testfeed").instance_id!;

    let resolveStopped!: () => void;
    const stoppedPromise = new Promise<void>((r) => (resolveStopped = r));
    const { sandboxes, rooms } = sandboxesWithKit({
      db: () => db,
      dataDir,
      log: (event, detail) => {
        if (event === "sandbox" && detail?.state === "stopped") resolveStopped();
      },
      idleMs: 100,
    });

    try {
      let resolveFirst!: (bootId: string) => void;
      const firstBootPromise = new Promise<string>((r) => (resolveFirst = r));
      // 1st listener cold-starts the worker via onWanted
      const off1 = rooms.subscribe("data.testfeed.events", { last: 1, who: "host", instanceId: instId }, (m) => {
        if ("body" in m && m.body[0]) resolveFirst((m.body[0] as { bootId: string }).bootId);
      });

      const firstBootId = await firstBootPromise;

      // 3 more listeners join -> all 4 share 1 worker (same bootId)
      const off2 = rooms.subscribe("data.testfeed.events", { last: 1, who: "host", instanceId: instId }, () => {});
      const off3 = rooms.subscribe("data.testfeed.events", { last: 1, who: "host", instanceId: instId }, () => {});
      const off4 = rooms.subscribe("data.testfeed.events", { last: 1, who: "host", instanceId: instId }, () => {});

      const scope = { kind: "instance" as const, instance_id: instId, release_hash: rel.hash, thread: "testfeed", orb_id: null, sector_id: sector.id };
      const ping1 = (await sandboxes.ask(scope, "ping", {})) as { bootId: string };
      expect(ping1.bootId).toBe(firstBootId);

      // Stopping 1 listener keeps it running
      off1();
      expect(rooms.wanted(instId).length).toBe(1);
      const ping2 = (await sandboxes.ask(scope, "ping", {})) as { bootId: string };
      expect(ping2.bootId).toBe(firstBootId);

      // Stopping remaining 3 listeners drops wanted rooms -> worker idles out and next call starts a fresh worker
      off2();
      off3();
      off4();
      expect(rooms.wanted(instId)).toEqual([]);
      await stoppedPromise;

      const ping3 = (await sandboxes.ask(scope, "ping", {})) as { bootId: string };
      expect(ping3.bootId).not.toBe(firstBootId);
    } finally {
      await sandboxes.stopAll();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("P6b: a clock.*-polling data thread idles out and detaches clock listener after its last consumer leaves", async () => {
    const db = freshDb();
    const root = mkdtempSync(join(tmpdir(), "agx-126c-p6b-"));
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });

    const workerCode = `
import { thread, publish } from "agentix:thread";
export { KitObject } from "agentix:thread";
const bootId = Math.random().toString(36).slice(2);
let wanted = [];
export default thread({
  tools: {
    async ping() { return { bootId }; },
  },
  onRooms(list) {
    wanted = list;
  },
  on(room) {
    if (room === "clock.1s" && wanted.some((r) => r.name === "data.pollfeed.events")) {
      publish("data.pollfeed.events", [{ bootId, polled: true }], { time: Date.now() });
    }
  },
});
`;
    const rel = writeTestThread(dataDir, "pollfeed", "1.0.0", workerCode, {
      listens: [{ room: "clock.1s", last: 1 }],
    });
    db.run(
      "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'installed', ?)",
      [rel.hash, "pollfeed", "1.0.0", JSON.stringify(rel.manifest), Date.now()],
    );
    const { sector } = createSector(db, { command_id: "s-poll", name: "live-poll", mode: "live" });
    const instId = installSectorThread(db, sector.id, "pollfeed").instance_id!;

    let resolveReady!: () => void;
    const readyPromise = new Promise<void>((r) => (resolveReady = r));
    let resolveStopped!: () => void;
    const stoppedPromise = new Promise<void>((r) => (resolveStopped = r));
    const { sandboxes, rooms } = sandboxesWithKit({
      db: () => db,
      dataDir,
      log: (event, detail) => {
        if (event === "sandbox" && detail?.state === "ready") resolveReady();
        if (event === "sandbox" && detail?.state === "stopped") resolveStopped();
      },
      idleMs: 100,
    });

    try {
      let resolvePolled!: (item: { bootId: string; polled: boolean }) => void;
      const polledPromise = new Promise<{ bootId: string; polled: boolean }>((r) => (resolvePolled = r));

      const off = rooms.subscribe("data.pollfeed.events", { last: 1, who: "host", instanceId: instId }, (m) => {
        if ("body" in m && m.body[0]) resolvePolled(m.body[0] as { bootId: string; polled: boolean });
      });

      await readyPromise;
      expect(rooms.listeners().some((l) => l.room === "clock.1s" && l.name === `kit:pollfeed:${instId}`)).toBe(true);

      rooms.publish({ thread: "host", orb: 0, source: "host" }, "clock.1s", [{ interval: "1s", time: Date.now() }], { time: Date.now() });
      const polled = await polledPromise;
      expect(polled.polled).toBe(true);

      // Unsubscribe the last consumer -> clock.1s listen must NOT keep this data worker alive forever
      off();
      expect(rooms.wanted(instId)).toEqual([]);
      await stoppedPromise;
      expect(rooms.listeners().some((l) => l.room === "clock.1s" && l.name === `kit:pollfeed:${instId}`)).toBe(false);
    } finally {
      await sandboxes.stopAll();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("P7: upgrade drain waits for in-flight call on old release and stops it before starting new release", async () => {
    const db = freshDb();
    const root = mkdtempSync(join(tmpdir(), "agx-126c-p7-"));
    const threadsDir = join(root, "threads");
    const dataDir = join(root, "data");
    mkdirSync(threadsDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    const codeV1 = `
import { thread } from "agentix:thread";
export { KitObject } from "agentix:thread";
let releaseSlow;
export default thread({
  tools: {
    async ping() { return { version: "1.0.0" }; },
    async slow() {
      await new Promise((r) => { releaseSlow = r; });
      return { version: "1.0.0", doneAt: Date.now() };
    },
    async release() {
      if (releaseSlow) releaseSlow();
      return { ok: true };
    },
  },
});
`;
    const codeV2 = `
import { thread } from "agentix:thread";
export { KitObject } from "agentix:thread";
export default thread({
  tools: {
    async ping() { return { version: "2.0.0", answeredAt: Date.now() }; },
    async slow() { return { version: "2.0.0", answeredAt: Date.now() }; },
  },
});
`;
    const rel1 = writeTestThread(dataDir, "upgrader", "1.0.0", codeV1);
    db.run(
      "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'installed', ?)",
      [rel1.hash, "upgrader", "1.0.0", JSON.stringify(rel1.manifest), Date.now()],
    );
    const { sector } = createSector(db, { command_id: "s1", name: "live-1", mode: "live" });
    const instId = installSectorThread(db, sector.id, "upgrader").instance_id!;

    const timeline: string[] = [];
    const { sandboxes } = sandboxesWithKit({
      db: () => db,
      dataDir,
      log: (event, detail) => {
        if (event === "sandbox" && detail?.state) timeline.push(String(detail.state));
      },
    });

    try {
      const scope1 = { kind: "instance" as const, instance_id: instId, release_hash: rel1.hash, thread: "upgrader", orb_id: null, sector_id: sector.id };
      const p1 = (await sandboxes.ask(scope1, "ping", {})) as { version: string };
      expect(p1.version).toBe("1.0.0");

      // Start an in-flight slow call on release 1
      const slowPromise = (sandboxes.ask(scope1, "slow", {}) as Promise<{ version: string; doneAt: number }>).then((res) => {
        timeline.push("slow-done");
        return res;
      });
      await Promise.resolve();

      // Write release 2 on disk & in DB while slow call is in flight
      const rel2 = writeTestThread(dataDir, "upgrader", "2.0.0", codeV2);
      db.run("UPDATE thread_registry SET state = 'superseded' WHERE hash = ?", [rel1.hash]);
      db.run(
        "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'installed', ?)",
        [rel2.hash, "upgrader", "2.0.0", JSON.stringify(rel2.manifest), Date.now()],
      );
      db.run("UPDATE instances SET release_hash = ? WHERE id = ?", [rel2.hash, instId]);

      const scope2 = { kind: "instance" as const, instance_id: instId, release_hash: rel2.hash, thread: "upgrader", orb_id: null, sector_id: sector.id };
      const p2Promise = sandboxes.ask(scope2, "ping", {}) as Promise<{ version: string; answeredAt: number }>;

      // Release the in-flight slow call on v1; drainAndStop must have waited for it
      await sandboxes.ask(scope1, "release", {});

      const [slowRes, p2Res] = await Promise.all([slowPromise, p2Promise]);
      expect(slowRes.version).toBe("1.0.0");
      expect(p2Res.version).toBe("2.0.0");
      // Release 1's slow call finishes and release 1 stops completely BEFORE release 2 starts!
      const slowDoneIdx = timeline.indexOf("slow-done");
      const firstStoppedIdx = timeline.indexOf("stopped");
      const secondStartingIdx = timeline.lastIndexOf("starting");
      expect(slowDoneIdx).toBeGreaterThan(-1);
      expect(firstStoppedIdx).toBeGreaterThan(-1);
      expect(secondStartingIdx).toBeGreaterThan(firstStoppedIdx);
      expect(p2Res.answeredAt).toBeGreaterThanOrEqual(slowRes.doneAt);
    } finally {
      await sandboxes.stopAll();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("paper-venue rooms use statement.{thread} and orders.{thread}.report without {orb}", () => {
    const patterns = HOST_ROOMS.map((r) => r.pattern);
    expect(patterns).toContain("statement.{thread}");
    expect(patterns).toContain("orders.{thread}.report");
    expect(patterns.some((p) => p.includes("{orb}"))).toBe(false);

    const rooms = createRooms({ declared: () => HOST_ROOMS as Declared[], log: () => {} });
    const stmt = { as_of: 1000, balances: [], positions: [] };
    const m = rooms.publish({ thread: "host", instanceId: 77, source: "paper@hsk-chain@1.0.0" }, "statement.hsk-chain", [stmt], { time: 1000 });
    expect(m.room).toBe("statement.hsk-chain");
    expect(rooms.newest("statement.hsk-chain", 77)).not.toBeNull();
    expect(rooms.newest("statement.hsk-chain", 88)).toBeNull();
  });
});
