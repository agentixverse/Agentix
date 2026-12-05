//! Composer room subscription wiring (12.6 wiring fixes 1+2):
//! - Grouping by (instance, room) with max depth + per-key newest-first windows + per-source (`from`) events.
//! - Demand drops when the larger reader leaves (both in-place via `setLast` on lane stop and across deployments).
//! - Lifecycle reconciliation: stopped lane detaches on sync while healthy siblings continue; broken binding
//!   refuses naming handle/reason and cuts off stale listeners (never subscribes as host).
//! - Upgrade reusing the same room key (`prices`) on different accounts (`main` on orb A vs `hedge` on orb B)
//!   keeps sources unmixed and per-version windows intact through real workerd + Composer WASM.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { createRooms } from "../../src/infrastructure/rooms";
import { declaredRooms } from "../../src/infrastructure/declared";
import { createSector } from "../../src/tradespace/sectors";
import { createOrb, connected } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { startProgram, type RunningProgram } from "../../src/composer/runtime";
import { sweepComposerProcs } from "../../src/sandbox/composer-spawn";
import { fileHash, storeProgram } from "../../src/composer/store";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

function seedRelease(
  db: ReturnType<typeof freshDb>,
  hash: string,
  name: string,
  opts: { network?: { id: string; custody: "thread" | "wallet" }; dataTopic?: string } = {},
) {
  const manifest = {
    name,
    version: "1.0.0",
    author: "test",
    hosts: [],
    permissions: ["storage::isolated"],
    ...(opts.network ? { network: opts.network } : {}),
    capabilities: opts.network
      ? {
          simulated: false,
          trade: { spot: { order_types: ["market"] } },
          statement: { positions: true },
        }
      : {
          data: { topics: [{ name: opts.dataTopic ?? "events", body: { type: "object" }, history_days: 0 }] },
        },
  };
  db.run(
    "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, '1.0.0', ?, 'installed', ?)",
    [hash, name, JSON.stringify(manifest), Date.now()],
  );
}

type Setup = {
  db: ReturnType<typeof freshDb>;
  rooms: ReturnType<typeof createRooms>;
  subCalls: { room: string; last: number; instanceId: number | null }[];
  delivered: Record<string, unknown>[];
  stop: () => Promise<void>;
  depId: number;
  instanceA: number;
  instanceB: number;
  feedInst: number;
  file: string;
  surface: string;
  prog: RunningProgram;
};

async function flush(rooms: ReturnType<typeof createRooms>, prog: RunningProgram) {
  await rooms.drain();
  await prog.drain();
}

async function setup(opts: { handles: { main: "A" | "B"; hedge: "A" | "B" }; withClock?: boolean; file?: string }): Promise<Setup> {
  const db = freshDb();
  seedRelease(db, "h-hsk-1", "hsk-chain", { network: { id: "hsk", custody: "wallet" } });
  seedRelease(db, "h-feed-1", "feed", { dataTopic: "events" });
  const { sector } = createSector(db, { command_id: "s1", name: "live-1", mode: "live" });
  installSectorThread(db, sector.id, "hsk-chain");
  const feedInst = installSectorThread(db, sector.id, "feed").instance_id!;
  const { orb: orbA } = createOrb(db, { command_id: "oA", sector_id: sector.id, name: "A", network: "hsk-chain" });
  const { orb: orbB } = createOrb(db, { command_id: "oB", sector_id: sector.id, name: "B", network: "hsk-chain" });
  connected(db, orbA.id, "0xAAA");
  connected(db, orbB.id, "0xBBB");

  const file =
    opts.file ??
    JSON.stringify({
      agentix: 2,
      name: "wiring-rooms",
      uses: { main: { orb: "hsk-chain" }, hedge: { orb: "hsk-chain" } },
      inputs: {},
      rooms: {
        acct_main: { from: "main", room: "statement.hsk-chain", last: 1 },
        acct_hedge: { from: "hedge", room: "statement.hsk-chain", last: 100 },
        ...(opts.withClock ? { tick: { from: "main", room: "clock.1s", last: 1, wake: "each" } } : {}),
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

  const now = Date.now();
  const depId = 1;
  db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'th1', 'dual', ?)", [now]);
  db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'fh1', ?)", [now]);
  db.run(
    "INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, file, surface, surface_hash, created_at) VALUES (1, ?, 1, 'deployed', 'd1', 'dh1', ?, ?, 'sh1', ?)",
    [sector.id, file, surface, now],
  );
  storeProgram(db, depId, file, surface, "sh1");
  const inst = (h: "A" | "B") => (h === "A" ? orbA.instance_id! : orbB.instance_id!);
  db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'main', ?)", [depId, inst(opts.handles.main)]);
  db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'hedge', ?)", [depId, inst(opts.handles.hedge)]);

  const rooms = createRooms({ declared: () => declaredRooms(db), log: () => {} });
  const subCalls: Setup["subCalls"] = [];
  const delivered: Record<string, unknown>[] = [];
  const owner = Symbol("wiring-rooms");
  const dataDir = mkdtempSync(join(tmpdir(), "agx-wiring-rooms-"));
  const prog = await startProgram({
    owner,
    db,
    deploymentId: depId,
    sectorId: sector.id,
    orbId: orbA.id,
    dataDir,
    checkFile: async () => ({ passed: true }),
    sendDoorAsk: async () => ({ status: "done" }),
    subscribeRoom: (room, last, onMessage, o) => {
      subCalls.push({ room, last, instanceId: o?.instanceId ?? null });
      return rooms.subscribe(room, { last, who: "host", instanceId: o?.instanceId ?? null, name: `composer:${depId}` }, (m) => {
        if ("body" in m) onMessage({ room: m.room, body: m.body, time: m.time, visible_at: m.visible_at, sent: m.sent });
      });
    },
  });
  const origTake = prog.handle.take.bind(prog.handle);
  prog.handle.take = async (ev: unknown) => {
    delivered.push(ev as Record<string, unknown>);
    return origTake(ev);
  };
  return {
    db,
    rooms,
    subCalls,
    delivered,
    stop: async () => {
      await prog.stop();
      await sweepComposerProcs(owner);
      rmSync(dataDir, { recursive: true, force: true });
    },
    depId,
    instanceA: orbA.instance_id!,
    instanceB: orbB.instance_id!,
    feedInst,
    file,
    surface,
    prog,
  };
}

describe("composer room subscriptions: grouping, windows, lifecycle", () => {
  test("two handles on one (instance, room) share one subscription at max depth, slice per-key windows, and drop demand when larger reader stops", async () => {
    const s = await setup({ handles: { main: "A", hedge: "A" }, withClock: true });
    try {
      const stmt = s.subCalls.filter((c) => c.room === "statement.hsk-chain");
      expect(stmt).toEqual([{ room: "statement.hsk-chain", last: 100, instanceId: s.instanceA }]);
      expect(s.rooms.wanted(s.instanceA)).toEqual([{ room: "statement.hsk-chain", last: 100 }]);
      expect(s.subCalls.find((c) => c.room === "clock.1s")).toEqual({ room: "clock.1s", last: 1, instanceId: null });

      const rows = Array.from({ length: 120 }, (_, i) => ({ as_of: 1000 + i, balances: [], positions: [] }));
      s.rooms.publish({ thread: "hsk-chain", instanceId: s.instanceA, source: "hsk-chain@1.0.0" }, "statement.hsk-chain", rows, { time: 2000 });
      await flush(s.rooms, s.prog);

      const main = s.delivered.filter((e) => e.key === "acct_main");
      const hedge = s.delivered.filter((e) => e.key === "acct_hedge");
      expect(main).toHaveLength(1);
      expect(main[0]!.body as unknown[]).toHaveLength(1);
      expect(main[0]!.from).toBe("main");
      expect(hedge).toHaveLength(1);
      expect(hedge[0]!.body as unknown[]).toHaveLength(100);
      expect(hedge[0]!.from).toBe("hedge");

      // Stopping the 100-item reader (`hedge`) lowers producer demand from 100 -> 1 in-place (no resubscribe!)
      s.db.run("UPDATE deployment_bindings SET stopped_at = ? WHERE deployment_id = ? AND handle = 'hedge'", [Date.now(), s.depId]);
      await s.prog.syncRooms();
      expect(s.subCalls.filter((c) => c.room === "statement.hsk-chain")).toHaveLength(1);
      expect(s.rooms.wanted(s.instanceA)).toEqual([{ room: "statement.hsk-chain", last: 1 }]);

      s.rooms.publish({ thread: "host", instanceId: null, source: "host" }, "clock.1s", [{ interval: "1s", time: 4000 }], { time: 4000 });
      await flush(s.rooms, s.prog);
      expect(s.delivered.some((e) => e.kind === "clock")).toBe(true);
    } finally {
      await s.stop();
    }
  });

  test("shared data feed across two deployments: demand is max(1, 100)=100 and drops to 1 when the 100-item deployment stops", async () => {
    const db = freshDb();
    seedRelease(db, "h-feed-1", "feed", { dataTopic: "events" });
    const { sector } = createSector(db, { command_id: "s-feed", name: "live-feed", mode: "live" });
    const feedInst = installSectorThread(db, sector.id, "feed").instance_id!;
    const surface = JSON.stringify({ threads: { feed: { rooms: ["data.feed.events"] } } });
    const makeFile = (last: number) =>
      JSON.stringify({
        agentix: 2,
        name: `feed-${last}`,
        uses: { feed: { thread: "feed" } },
        rooms: { ev: { from: "feed", room: "data.feed.events", last } },
        tree: { id: "root", kind: "line", children: [{ id: "w", kind: "wait", if: "false" }] },
      });

    const now = Date.now();
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'th1', 'feed', ?)", [now]);
    db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'fh1', ?)", [now]);
    for (const [depId, last] of [[1, 1], [2, 100]] as const) {
      const f = makeFile(last);
      db.run(
        "INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, file, surface, surface_hash, created_at) VALUES (?, ?, 1, 'deployed', ?, ?, ?, ?, 'sh1', ?)",
        [depId, sector.id, `d${depId}`, `dh${depId}`, f, surface, now],
      );
      storeProgram(db, depId, f, surface, "sh1");
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'feed', ?)", [depId, feedInst]);
    }

    const rooms = createRooms({ declared: () => declaredRooms(db), log: () => {} });
    const owner = Symbol("shared-feed");
    const dir1 = mkdtempSync(join(tmpdir(), "agx-feed-1-"));
    const dir2 = mkdtempSync(join(tmpdir(), "agx-feed-2-"));
    const subFor = (depId: number) => (room: string, last: number, onMessage: (m: { room: string; body?: unknown[]; time?: number; visible_at?: number; sent?: number }) => void, o?: { instanceId?: number | null }) =>
      rooms.subscribe(room, { last, who: "host", instanceId: o?.instanceId ?? null, name: `composer:${depId}` }, (m) => {
        if ("body" in m) onMessage({ room: m.room, body: m.body, time: m.time, visible_at: m.visible_at, sent: m.sent });
      });

    const p1 = await startProgram({ owner, db, deploymentId: 1, sectorId: sector.id, orbId: 0, dataDir: dir1, checkFile: async () => ({ passed: true }), sendDoorAsk: async () => ({ status: "done" }), subscribeRoom: subFor(1) });
    const p2 = await startProgram({ owner, db, deploymentId: 2, sectorId: sector.id, orbId: 0, dataDir: dir2, checkFile: async () => ({ passed: true }), sendDoorAsk: async () => ({ status: "done" }), subscribeRoom: subFor(2) });
    try {
      expect(rooms.wanted(feedInst)).toEqual([{ room: "data.feed.events", last: 100 }]);
      await p2.stop();
      expect(rooms.wanted(feedInst)).toEqual([{ room: "data.feed.events", last: 1 }]);
      await p1.stop();
      expect(rooms.wanted(feedInst)).toEqual([]);
    } finally {
      await p1.stop().catch(() => {});
      await p2.stop().catch(() => {});
      await sweepComposerProcs(owner);
      rmSync(dir1, { recursive: true, force: true });
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  test("a stopped lane detaches on sync while its healthy sibling keeps delivering", async () => {
    const s = await setup({ handles: { main: "A", hedge: "B" } });
    try {
      expect(s.subCalls).toHaveLength(2);
      s.db.run("UPDATE deployment_bindings SET stopped_at = ? WHERE deployment_id = ? AND handle = 'hedge'", [Date.now(), s.depId]);
      await s.prog.syncRooms();
      // No re-subscribe for the sibling: reconcile is diff-based, not blind.
      expect(s.subCalls).toHaveLength(2);
      expect(s.rooms.wanted(s.instanceB)).toEqual([]);
      expect(s.rooms.wanted(s.instanceA)).toEqual([{ room: "statement.hsk-chain", last: 1 }]);

      s.rooms.publish({ thread: "hsk-chain", instanceId: s.instanceA, source: "hsk-chain@1.0.0" }, "statement.hsk-chain", [{ as_of: 1000, balances: [], positions: [] }], { time: 1000 });
      await flush(s.rooms, s.prog);
      expect(s.delivered.filter((e) => e.key === "acct_main")).toHaveLength(1);
      expect(s.delivered.filter((e) => e.key === "acct_hedge")).toHaveLength(0);

      // Even a publish on the stopped instance delivers nothing now.
      s.rooms.publish({ thread: "hsk-chain", instanceId: s.instanceB, source: "hsk-chain@1.0.0" }, "statement.hsk-chain", [{ as_of: 2000, balances: [], positions: [] }], { time: 2000 });
      await flush(s.rooms, s.prog);
      expect(s.delivered.filter((e) => e.key === "acct_hedge")).toHaveLength(0);
    } finally {
      await s.stop();
    }
  });

  test("corruption mid-sync (missing binding with a live listener) refuses naming the handle and detaches everything", async () => {
    const s = await setup({ handles: { main: "A", hedge: "A" } });
    try {
      s.db.run("DELETE FROM deployment_bindings WHERE deployment_id = ? AND handle = 'main'", [s.depId]);
      let err: unknown;
      try {
        await s.prog.syncRooms();
      } catch (e) {
        err = e;
      }
      expect(err instanceof Error && err.message).toContain("main");
      expect(s.rooms.wanted(s.instanceA)).toEqual([]);
      // Nothing subscribed as host, nothing still delivering:
      s.rooms.publish({ thread: "hsk-chain", instanceId: s.instanceA, source: "hsk-chain@1.0.0" }, "statement.hsk-chain", [{ as_of: 1000, balances: [], positions: [] }], { time: 1000 });
      await flush(s.rooms, s.prog);
      expect(s.delivered).toHaveLength(0);
    } finally {
      await s.stop();
    }
  });

  test("an upgrade's deeper window updates depth in place (no resubscribe, no replay)", async () => {
    const s = await setup({ handles: { main: "A", hedge: "A" } });
    try {
      const deepFile = s.file.replace('"acct_main":{"from":"main","room":"statement.hsk-chain","last":1}', '"acct_main":{"from":"main","room":"statement.hsk-chain","last":100}');
      expect(deepFile).not.toBe(s.file);
      await s.prog.addVersion({ hash: "fh2", file: deepFile, surface: s.surface });
      expect(s.subCalls).toHaveLength(1);
      expect(s.subCalls[0]!.last).toBe(100);

      // One publish -> exactly one event per key (no duplicate replay from a rejoin).
      const rows = [
        { as_of: 1001, balances: [], positions: [] },
        { as_of: 1002, balances: [], positions: [] },
        { as_of: 1003, balances: [], positions: [] },
      ];
      s.rooms.publish({ thread: "hsk-chain", instanceId: s.instanceA, source: "hsk-chain@1.0.0" }, "statement.hsk-chain", rows, { time: 1000 });
      await flush(s.rooms, s.prog);
      expect(s.delivered.filter((e) => e.key === "acct_main")).toHaveLength(1);
      expect(s.delivered.find((e) => e.key === "acct_main")!.body as unknown[]).toHaveLength(3);
    } finally {
      await s.stop();
    }
  });

  test("upgrade reusing the same room key (`prices`) on two different accounts keeps sources unmixed and windows per-version in workerd", async () => {
    const v1 = JSON.stringify({
      agentix: 2,
      name: "v1-main",
      uses: { main: { orb: "hsk-chain" }, hedge: { orb: "hsk-chain" } },
      rooms: { prices: { from: "main", room: "statement.hsk-chain", last: 1 } },
      tree: { id: "root", kind: "wait", if: "prices.body[0].as_of > 0" },
    });
    const v2 = JSON.stringify({
      agentix: 2,
      name: "v2-hedge",
      uses: { main: { orb: "hsk-chain" }, hedge: { orb: "hsk-chain" } },
      rooms: { prices: { from: "hedge", room: "statement.hsk-chain", last: 100 } },
      tree: { id: "root", kind: "wait", if: "prices.body[0].as_of > 0" },
    });
    const s = await setup({ handles: { main: "A", hedge: "B" }, file: v1 });
    try {
      const now = Date.now();
      s.db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (2, 1, 'fh-v2', ?)", [now]);
      s.db.run("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, ?, 1, 'composer', 'exploring', 'm1', 'mh1', ?)", [s.depId, now]);
      s.db.run("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (2, 1, ?, 2, 'composer', 'exploring', 'm2', 'mh2', ?)", [s.depId, now]);
      await s.prog.deliver({ kind: "connection", id: "m1", connection: "mission", body: { mission: 1 } });
      await s.prog.addVersion({ hash: "fh-v2", file: v2, surface: s.surface });
      await s.prog.deliver({ kind: "connection", id: "m2", connection: "mission", body: { mission: 2 } });

      expect(s.rooms.wanted(s.instanceA)).toEqual([{ room: "statement.hsk-chain", last: 1 }]);
      expect(s.rooms.wanted(s.instanceB)).toEqual([{ room: "statement.hsk-chain", last: 100 }]);

      // Publish 3 items on Account A -> delivered with from:"main", window=1; Account B's v2 stays untouched
      s.rooms.publish(
        { thread: "hsk-chain", instanceId: s.instanceA, source: "hsk-chain@1.0.0" },
        "statement.hsk-chain",
        [
          { as_of: 10, balances: [], positions: [] },
          { as_of: 11, balances: [], positions: [] },
          { as_of: 12, balances: [], positions: [] },
        ],
        { time: 10 },
      );
      await flush(s.rooms, s.prog);

      const h1 = fileHash(v1);
      const h2 = fileHash(v2);
      const savedAfterA = JSON.parse(
        (s.db.query<{ save: string }, [number]>("SELECT save FROM deployments WHERE id = ?").get(s.depId))!.save,
      ) as Record<string, string>;
      expect(savedAfterA[h1]).toBeDefined();
      const v1SaveAfterA = JSON.parse(savedAfterA[h1]!);
      expect(v1SaveAfterA.rooms.prices.body.map((r: any) => r.as_of)).toEqual([10]);
      if (savedAfterA[h2]) {
        expect(JSON.parse(savedAfterA[h2]!).rooms).toEqual({});
      }

      // Publish 3 items on Account B -> delivered with from:"hedge", window=3 (up to 100); v1 keeps its [10]
      s.rooms.publish(
        { thread: "hsk-chain", instanceId: s.instanceB, source: "hsk-chain@1.0.0" },
        "statement.hsk-chain",
        [
          { as_of: 20, balances: [], positions: [] },
          { as_of: 21, balances: [], positions: [] },
          { as_of: 22, balances: [], positions: [] },
        ],
        { time: 20 },
      );
      await flush(s.rooms, s.prog);

      const savedAfterB = JSON.parse(
        (s.db.query<{ save: string }, [number]>("SELECT save FROM deployments WHERE id = ?").get(s.depId))!.save,
      ) as Record<string, string>;
      expect(JSON.parse(savedAfterB[h1]!).rooms.prices.body.map((r: any) => r.as_of)).toEqual([10]);
      expect(JSON.parse(savedAfterB[h2]!).rooms.prices.body.map((r: any) => r.as_of)).toEqual([20, 21, 22]);
    } finally {
      await s.stop();
    }
  });

  test("start with a handle that has no binding refuses naming it, and subscribes nothing (never host)", async () => {
    const db = freshDb();
    seedRelease(db, "h-hsk-1", "hsk-chain", { network: { id: "hsk", custody: "wallet" } });
    const { sector } = createSector(db, { command_id: "s1", name: "live-1", mode: "live" });
    installSectorThread(db, sector.id, "hsk-chain");
    const { orb } = createOrb(db, { command_id: "oA", sector_id: sector.id, name: "A", network: "hsk-chain" });
    connected(db, orb.id, "0xAAA");
    const file = JSON.stringify({
      agentix: 2,
      name: "ghost",
      uses: { ghost: { orb: "hsk-chain" } },
      inputs: {},
      rooms: { acct: { from: "ghost", room: "statement.hsk-chain", last: 1 } },
      tree: { id: "root", kind: "line", children: [{ id: "w", kind: "wait", if: "false" }] },
    });
    const surface = JSON.stringify({ orbs: { ghost: { thread: "hsk-chain", rooms: ["statement.hsk-chain"] } } });
    const now = Date.now();
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'th1', 'dual', ?)", [now]);
    db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'fh1', ?)", [now]);
    db.run(
      "INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, file, surface, surface_hash, created_at) VALUES (1, ?, 1, 'deployed', 'd1', 'dh1', ?, ?, 'sh1', ?)",
      [sector.id, file, surface, now],
    );
    storeProgram(db, 1, file, surface, "sh1");
    const rooms = createRooms({ declared: () => declaredRooms(db), log: () => {} });
    const subCalls: unknown[] = [];
    const owner = Symbol("ghost");
    const dataDir = mkdtempSync(join(tmpdir(), "agx-ghost-"));
    let err: unknown;
    try {
      await startProgram({
        owner,
        db,
        deploymentId: 1,
        sectorId: sector.id,
        orbId: orb.id,
        dataDir,
        checkFile: async () => ({ passed: true }),
        sendDoorAsk: async () => ({ status: "done" }),
        subscribeRoom: (room, last, _onMessage, o) => {
          subCalls.push({ room, last, instanceId: o?.instanceId ?? null });
          return rooms.subscribe(room, { last, who: "host", instanceId: o?.instanceId ?? null, name: "x" }, () => {});
        },
      });
    } catch (e) {
      err = e;
    } finally {
      await sweepComposerProcs(owner);
      rmSync(dataDir, { recursive: true, force: true });
    }
    expect(err instanceof Error && err.message).toContain("ghost");
    expect(subCalls).toHaveLength(0);
  });
});
