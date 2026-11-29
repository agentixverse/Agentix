import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { sha256 } from "@agentix/kernel";

import { migrate } from "../../src/infrastructure/database";
import { prepareRestartSave } from "../../src/composer/runtime";
import { makeInProcessInstance } from "../../src/reflex/replay";
import { createSector } from "../../src/tradespace/sectors";
import { closeExploration } from "../../src/trading/positions";

const STRATEGY = JSON.stringify({
  agentix: 2,
  name: "f13-retire",
  directions: "t",
  explore: "once",
  uses: { main: { orb: "parity-net" } },
  inputs: {
    pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:OPEN", "x:USDC"] },
  },
  rooms: {
    bars: { from: "main", room: "market.{assets}.bar.1m", assets: ["pair"], last: 1, wake: "each" },
  },
  tree: {
    id: "n_top",
    kind: "line",
    title: "top",
    children: [
      { id: "n_gate", kind: "wait", title: "gate", if: "bars.body[0].close > 100.0" },
      {
        id: "n_buy",
        kind: "call",
        title: "buy",
        tags: ["entry"],
        tool: "main.trade",
        deadline: "1h",
        input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" }, stop_loss: { trigger_price: { cel: "90.0" } } } },
        as: "entry",
      },
    ],
  },
});

describe("F13: running composer retires an exploration closed by pause or kill", () => {
  test("in place: mission closed event removes the exploration instance and stops further asks", async () => {
    const link = await makeInProcessInstance();
    const loaded = JSON.parse(link.load(STRATEGY, "null", "{}")) as { refused?: string[] };
    expect(loaded.refused ?? []).toEqual([]);

    // Start exploration mission 1.
    link.take({ kind: "connection", id: "m1-start", connection: "mission", body: { mission: 1 } });
    let lastSave: { missions?: Record<string, unknown> } = {};
    for (;;) {
      const ans = link.next() as { answer: string; save?: { missions?: Record<string, unknown> } };
      if (ans.answer === "idle") break;
      if (ans.save) lastSave = ans.save;
    }
    expect(lastSave.missions?.["1"]).toBeDefined();

    // Pause or kill closes mission 1: host notifies the running composer.
    link.take({ kind: "connection", id: "m1-closed", connection: "mission", body: { mission: 1, closed: true } });
    for (;;) {
      const ans = link.next() as { answer: string; save?: { missions?: Record<string, unknown> } };
      if (ans.answer === "idle") break;
      if (ans.save) lastSave = ans.save;
    }
    expect(lastSave.missions?.["1"]).toBeUndefined();

    // A later bar that would have triggered n_buy must emit NO outbox asks for closed mission 1.
    link.take({
      kind: "data",
      id: "bar-1",
      room: "market.parity-net.x:OPEN-x:USDC.bar.1m",
      body: [{ open: 110, high: 110, low: 110, close: 110, volume: 1000, time: 1_700_000_060_000 }],
      time: 1_700_000_060_000,
      visible_at: 1_700_000_060_000,
    });
    const outbox: unknown[] = [];
    for (;;) {
      const ans = link.next() as { answer: string; outbox?: unknown[] };
      if (ans.answer === "idle") break;
      if (ans.outbox?.length) outbox.push(...ans.outbox);
    }
    expect(outbox).toEqual([]);
  });

  test("on reload: prepareRestartSave drops an exploration closed by pause or kill", () => {
    const db = new Database(":memory:");
    migrate(db);
    const sectorId = createSector(db, { command_id: "s1", name: "S", mode: "paper" }).sector.id;
    db.exec("PRAGMA foreign_keys = OFF");
    const deploymentId = Number(
      db.query("INSERT INTO deployments (sector_id, version_id, trade, interval, state, sources, file, surface, surface_hash, command_id, command_hash, created_at) VALUES (?, 1, '{}', '1m', 'paused', '{}', '{}', '{}', 'sh', 'd1', 'dh1', 1)").run(sectorId).lastInsertRowid,
    );
    const missionId = Number(
      db.query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, 1, 'composer', 'exploring', 'm1', ?, 1)").run(sectorId, deploymentId, sha256("m1")).lastInsertRowid,
    );
    closeExploration(db, missionId, { kind: "policy" });

    const rawSave = JSON.stringify({ version: 2, missions: { [String(missionId)]: { blocks: {} } } });
    const prepared = prepareRestartSave(db, deploymentId, sectorId, rawSave);
    expect(JSON.parse(prepared).missions[String(missionId)]).toBeUndefined();
  });
});
