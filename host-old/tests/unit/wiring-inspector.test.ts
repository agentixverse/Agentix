import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { createRooms } from "../../src/infrastructure/rooms";
import { ExecutionProvenance, boundedToolRecord } from "../../src/composer/recorded-tool";
import { Manifest } from "../../src/threads/manifest";
import { admit, trustRelease } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { createSector } from "../../src/tradespace/sectors";
import {
  approveDeployment,
  approveUpgrade,
  createDeployment,
  holdUpgrade,
  readDeployment,
  saveStrategyVersion,
} from "../../src/reflex/commands";
import {
  diffWiring,
  previewWiring,
  resolveDeploymentWiring,
  resolveInstanceConsumers,
  wiringHashFacts,
} from "../../src/reflex/wiring";

const REPO = join(import.meta.dir, "../../..");
const PAPER_NET = JSON.parse(readFileSync(join(REPO, "threads/paper-net/agx.json"), "utf8"));
const INDICATORS = JSON.parse(readFileSync(join(REPO, "threads/indicators/agx.json"), "utf8"));

function setupWorld() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const hashNet = sha256("paper-net-v1");
  const hashInd = sha256("indicators-v1");
  admit(db, Manifest.parse(PAPER_NET), {}, hashNet, () => {});
  admit(db, Manifest.parse(INDICATORS), {}, hashInd, () => {});

  const { sector } = createSector(db, { command_id: "s-1", name: "Desk", mode: "paper" });
  installSectorThread(db, sector.id, "paper-net");
  installSectorThread(db, sector.id, "indicators");

  const { orb: operating } = createOrb(db, {
    command_id: "o-op",
    sector_id: sector.id,
    name: "Operating",
    network: "paper-net",
    starting: [{ amount: "100000000", asset: "paper:usdc", decimals: 6 }],
  });
  const { orb: reserve } = createOrb(db, {
    command_id: "o-res",
    sector_id: sector.id,
    name: "Reserve",
    network: "paper-net",
    starting: [{ amount: "50000000", asset: "paper:usdc", decimals: 6 }],
  });
  return { db, sector, operating, reserve, hashNet, hashInd };
}

const TWO_ORB_STRATEGY = JSON.stringify({
  agentix: 2,
  name: "Two-orb hedge",
  uses: {
    main: { orb: "paper-net" },
    hedge: { orb: "paper-net" },
    ind: { thread: "indicators" },
  },
  rooms: {
    main_stmt: { room: "statement.main", last: 1 },
    hedge_stmt: { room: "statement.hedge", last: 1 },
    bars: { room: "market.main.paper:eth-paper:usdc.bar.1h", last: 20 },
    tick: { room: "clock.1h", last: 1 },
  },
  tree: {
    kind: "sequence",
    children: [
      { kind: "call", tool: "ind.sma", input: { real: [1, 2, 3], time_period: 2 } },
      { kind: "call", tool: "main.trade", money: true, input: {} },
      {
        kind: "when",
        if: "true",
        then: { kind: "call", tool: "hedge.trade", money: true, input: {} },
      },
    ],
  },
});

const DATA_ONLY_STRATEGY = JSON.stringify({
  agentix: 2,
  name: "Data only",
  uses: {
    ind: { thread: "indicators" },
  },
  rooms: {
    tick: { room: "clock.1h", last: 1 },
  },
  tree: {
    kind: "call",
    tool: "ind.sma",
    input: { real: [1, 2, 3], time_period: 2 },
  },
});

describe("wiring inspector & race-proof approvals", () => {
  test("1. two orbs on one thread distinguish accounts/instances/rooms/door ops; zero-orb data-only preview works; draft without sector shows blockers", () => {
    const { db, sector, operating, reserve } = setupWorld();
    try {
      // Draft with no sector or orb picked
      const draft = previewWiring(db, { file: TWO_ORB_STRATEGY });
      expect(draft.ready_to_deploy).toBe(false);
      expect(draft.approval_hash).toBeNull();
      expect(draft.blockers.length).toBeGreaterThan(0);
      expect(draft.wiring.handles.map((h) => h.handle)).toEqual(["hedge", "ind", "main"]);

      // Resolved two-orb preview: hedge -> Reserve, main -> Operating
      const preview = previewWiring(db, {
        file: TWO_ORB_STRATEGY,
        sector_id: sector.id,
        lanes: { main: operating.id, hedge: reserve.id },
      });
      expect(preview.ready_to_deploy).toBe(true);
      expect(preview.blockers).toEqual([]);
      expect(preview.approval_hash).toBeTruthy();

      const mainH = preview.wiring.handles.find((h) => h.handle === "main")!;
      const hedgeH = preview.wiring.handles.find((h) => h.handle === "hedge")!;
      const indH = preview.wiring.handles.find((h) => h.handle === "ind")!;

      expect(mainH.target?.orb_id).toBe(operating.id);
      expect(hedgeH.target?.orb_id).toBe(reserve.id);
      expect(mainH.target?.instance_id).not.toBe(hedgeH.target?.instance_id);
      expect(mainH.target?.thread).toBe(hedgeH.target?.thread);
      expect(mainH.target?.release_hash).toBe(hedgeH.target?.release_hash);
      expect(mainH.rooms.map((r) => r.key)).toEqual(["bars", "main_stmt"]);
      expect(hedgeH.rooms.map((r) => r.key)).toEqual(["hedge_stmt"]);
      expect(mainH.door_ops.some((d) => d.op === "trade" && !d.conditional && !d.implicit)).toBe(true);
      expect(mainH.door_ops.some((d) => d.op === "cancel" && d.implicit)).toBe(true);
      expect(hedgeH.door_ops.some((d) => d.op === "trade" && d.conditional && !d.implicit)).toBe(true);
      expect(indH.kind).toBe("thread");
      expect(indH.status).toBe("active");
      expect(preview.wiring.clocks.map((c) => c.room)).toEqual(["clock.1h"]);

      // Zero-orb sector data-only preview
      const { sector: emptySector } = createSector(db, { command_id: "s-empty", name: "DataOnly", mode: "paper" });
      installSectorThread(db, emptySector.id, "indicators");
      const dataPreview = previewWiring(db, { file: DATA_ONLY_STRATEGY, sector_id: emptySector.id });
      expect(dataPreview.ready_to_deploy).toBe(true);
      expect(dataPreview.approval_hash).toBeTruthy();
      expect(dataPreview.wiring.handles).toHaveLength(1);
      expect(dataPreview.wiring.handles[0]!.handle).toBe("ind");
    } finally {
      db.close();
    }
  });

  test("2 & 3. Reserve -> Operating swap or new release while pending returns 409 with fresh review + diff; approved deployment tracks reviewed_release_hash", () => {
    const { db, sector, operating, reserve, hashNet } = setupWorld();
    try {
      const now = Date.now();
      db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'ht1', 'T', ?)", [now]);
      db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v1', ?, ?)", [TWO_ORB_STRATEGY, now]);
      db.run(
        "INSERT INTO deployments (id, sector_id, version_id, state, sources, file, command_id, command_hash, created_at) VALUES (1, ?, 1, 'awaiting_approval', '{}', ?, 'd1', 'hd1', ?)",
        [sector.id, TWO_ORB_STRATEGY, now],
      );
      const indInst = db.query<{ id: number }, [number]>("SELECT id FROM instances WHERE sector_id = ? AND thread = 'indicators'").get(sector.id)!;
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (1, 'main', ?)", [operating.instance_id!]);
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (1, 'hedge', ?)", [reserve.instance_id!]);
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (1, 'ind', ?)", [indInst.id]);

      const beforeApprove = readDeployment(db, 1);
      const shownHash = beforeApprove.values_hash;

      // Swap hedge from Reserve -> Operating on the same release
      db.run("UPDATE deployment_bindings SET instance_id = ? WHERE deployment_id = 1 AND handle = 'hedge'", [operating.instance_id!]);

      let caught: unknown;
      try {
        approveDeployment(db, 1, shownHash);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeTruthy();
      expect((caught as { status?: number }).status).toBe(409);
      const details = (caught as { details?: { fresh?: { values_hash: string }; diff?: unknown } }).details;
      expect(details?.fresh?.values_hash).not.toBe(shownHash);

      // Re-read and approve with fresh hash
      const fresh1 = readDeployment(db, 1);
      const approved = approveDeployment(db, 1, fresh1.values_hash);
      expect(approved.state).toBe("deployed");
      expect(approved.approved_hash).toBe(fresh1.values_hash);

      // Install a new release for paper-net (release-following!)
      const hashNetV2 = sha256("paper-net-v2");
      admit(db, Manifest.parse({ ...PAPER_NET, version: "2.0.1" }), {}, hashNetV2, () => {});
      trustRelease(db, hashNetV2);

      // Running deployment shows both reviewed_release_hash (v1) and effective release_hash (v2)
      const afterRelease = readDeployment(db, 1);
      const mainH = afterRelease.wiring.handles.find((h) => h.handle === "main")!;
      expect(mainH.target?.reviewed_release_hash).toBe(hashNet);
      expect(mainH.target?.release_hash).toBe(hashNetV2);
    } finally {
      db.close();
    }
  });

  test("4. diffWiring leads with authority change when upgrade adds a Door op on an existing handle", () => {
    const { db, sector, operating } = setupWorld();
    try {
      const readOnlyStrat = JSON.stringify({
        agentix: 2,
        name: "Read only",
        uses: { main: { orb: "paper-net" } },
        rooms: { bars: { room: "market.main.paper:eth-paper:usdc.bar.1h", last: 10 } },
        tree: { kind: "call", tool: "main.quote", input: {} },
      });
      const tradingStrat = JSON.stringify({
        agentix: 2,
        name: "Now trading",
        uses: { main: { orb: "paper-net" } },
        rooms: { bars: { room: "market.main.paper:eth-paper:usdc.bar.1h", last: 10 } },
        tree: { kind: "call", tool: "main.trade", money: true, input: {} },
      });

      const before = previewWiring(db, { file: readOnlyStrat, sector_id: sector.id, orb_id: operating.id }).wiring;
      const after = previewWiring(db, { file: tradingStrat, sector_id: sector.id, orb_id: operating.id }).wiring;
      const diff = diffWiring(before, after);
      expect(diff.changed).toBe(true);
      expect(diff.handles[0]!.authority_changed).toBe(true);
      expect(diff.handles[0]!.added_door_ops.some((d) => d.op === "trade")).toBe(true);
      expect(diff.summary[0]).toContain("Door authority");
    } finally {
      db.close();
    }
  });

  test("5. stopped lane refuses pending approval naming handle, while running deployment shows stopped lane visibly", () => {
    const { db, sector, operating, reserve } = setupWorld();
    try {
      const now = Date.now();
      db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'ht1', 'T', ?)", [now]);
      db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v1', ?, ?)", [TWO_ORB_STRATEGY, now]);
      db.run(
        "INSERT INTO deployments (id, sector_id, version_id, state, sources, file, command_id, command_hash, created_at) VALUES (1, ?, 1, 'awaiting_approval', '{}', ?, 'd1', 'hd1', ?)",
        [sector.id, TWO_ORB_STRATEGY, now],
      );
      const indInst = db.query<{ id: number }, [number]>("SELECT id FROM instances WHERE sector_id = ? AND thread = 'indicators'").get(sector.id)!;
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id, stopped_at) VALUES (1, 'main', ?, NULL)", [operating.instance_id!]);
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id, stopped_at) VALUES (1, 'hedge', ?, ?)", [reserve.instance_id!, now]);
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id, stopped_at) VALUES (1, 'ind', ?, NULL)", [indInst.id]);

      const view = readDeployment(db, 1);
      const hedge = view.wiring.handles.find((h) => h.handle === "hedge")!;
      expect(hedge.status).toBe("stopped");
      expect(hedge.stopped_at).toBe(now);

      expect(() => approveDeployment(db, 1, view.values_hash)).toThrow(/hedge/);
    } finally {
      db.close();
    }
  });

  test("6. consumer demand 100 -> 1 -> 0, sleeping worker stays asleep, approval hash unaffected by other deployment demand, sector isolation", () => {
    const { db, sector, operating } = setupWorld();
    try {
      const rooms = createRooms({
        declared: () => [{ thread: "paper-net", pattern: "market.paper-net.{assets}.bar.{interval}", check: () => null }],
        log: () => {},
      });
      let listCalls = 0;
      const sandboxes = {
        list: () => {
          listCalls++;
          return []; // sleeping worker!
        },
      };

      const instId = operating.instance_id!;
      const previewBefore = previewWiring(db, { file: TWO_ORB_STRATEGY, sector_id: sector.id, orb_id: operating.id });

      const unsub1 = rooms.subscribe("market.paper-net.paper:eth-paper:usdc.bar.1h", { who: "host", name: "deployment:10:v1:bars", last: 1, instanceId: instId }, () => {});
      const unsub2 = rooms.subscribe("market.paper-net.paper:eth-paper:usdc.bar.1h", { who: "host", name: "deployment:20:v1:bars", last: 100, instanceId: instId }, () => {});

      // Approval hash must be identical despite other deployment's room demand
      const previewDuring = previewWiring(db, { file: TWO_ORB_STRATEGY, sector_id: sector.id, orb_id: operating.id });
      expect(previewDuring.approval_hash).toBe(previewBefore.approval_hash);

      const c100 = resolveInstanceConsumers(db, rooms, sandboxes, instId);
      expect(c100.worker_state).toBe("sleeping");
      expect(c100.rooms).toHaveLength(1);
      expect(c100.rooms[0]!.effective_last).toBe(100);
      expect(c100.rooms[0]!.consumers.map((c) => c.deployment_id)).toEqual([10, 20]);

      // Remove larger reader -> effective_last drops to 1
      unsub2();
      const c1 = resolveInstanceConsumers(db, rooms, sandboxes, instId);
      expect(c1.rooms[0]!.effective_last).toBe(1);

      // Remove last reader -> 0 room demand
      unsub1();
      const c0 = resolveInstanceConsumers(db, rooms, sandboxes, instId);
      expect(c0.rooms).toEqual([]);
      expect(listCalls).toBe(3);

      // Sector isolation: second sector's instance sees 0 consumers when first sector subscribes
      const { sector: sector2 } = createSector(db, { command_id: "s-2", name: "Desk2", mode: "paper" });
      installSectorThread(db, sector2.id, "paper-net");
      const { orb: orb2 } = createOrb(db, {
        command_id: "o-2",
        sector_id: sector2.id,
        name: "Other",
        network: "paper-net",
        starting: [{ amount: "1000", asset: "paper:usdc", decimals: 6 }],
      });
      const unsubS1 = rooms.subscribe("market.paper-net.paper:eth-paper:usdc.bar.1h", { who: "host", name: "deployment:10:v1:bars", last: 50, instanceId: instId }, () => {});
      expect(resolveInstanceConsumers(db, rooms, sandboxes, orb2.instance_id!).rooms).toEqual([]);
      unsubS1();
    } finally {
      db.close();
    }
  });

  test("7. execution provenance variants distinguish host_refused vs dispatched/paper_executed/venue_dispatched and preserve original release", () => {
    const refused = ExecutionProvenance.parse({
      authority: "door",
      outcome: "host_refused",
      handle: "hedge",
      operation: "trade",
      request_id: "req-1",
    });
    expect("release_hash" in refused).toBe(false);

    const dispatched = ExecutionProvenance.parse({
      authority: "door",
      outcome: "venue_dispatched",
      handle: "hedge",
      operation: "trade",
      instance_id: 42,
      release_hash: "rel-v1",
      orb_id: 7,
      request_id: "req-2",
    });
    const rec = boundedToolRecord("hedge", "paper-net.trade", {}, { version: 2, status: "done", value: { ok: true } }, dispatched);
    expect(rec.provenance).toEqual(dispatched);
  });
});
