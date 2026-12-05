import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { sha256 } from "@agentix/kernel";

import { migrate } from "../../src/infrastructure/database";
import { createDoorBridge } from "../../src/composer/door-bridge";
import { createSector } from "../../src/tradespace/sectors";

describe("F14: door-bridge replaying a recorded ask for a closed mission", () => {
  test("cancel-only ask whose follow-up became moot on a closed mission answers terminal failed from record and never dispatches", async () => {
    const db = new Database(":memory:");
    migrate(db);
    const { sector } = createSector(db, { command_id: "s1", name: "S", mode: "paper" });
    db.exec("PRAGMA foreign_keys = OFF");
    const orbId = 1;
    const deploymentId = Number(
      db.query("INSERT INTO deployments (sector_id, version_id, trade, interval, state, sources, file, surface, surface_hash, command_id, command_hash, created_at) VALUES (?, 1, '{}', '1m', 'deployed', '{}', '{}', '{}', 'sh', 'd1', 'dh1', 1)").run(sector.id).lastInsertRowid,
    );
    db.query("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'venue', ?)").run(deploymentId, orbId);
    const missionId = Number(
      db.query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, 1, 'composer', 'closed', 'm1', ?, 1)").run(sector.id, deploymentId, sha256("m1")).lastInsertRowid,
    );

    // Record a cancel-only action for ask_moot whose follow-up (`ask_sell`) was still set when the mission closed.
    db.query(
      "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, state, target_id, trade, trade_id, started_by, ask_id, ask_to, ask_sell, created_at) VALUES ('act_cancel_1', ?, ?, ?, 1, 'cancel', 'done', 'stop_1', NULL, 'trade_1', 'composer', 'ask_moot', 'venue', '{\"held\":true}', 1)",
    ).run(sector.id, orbId, missionId);

    let dispatched = 0;
    const bridge = createDoorBridge({
      db,
      deploymentId,
      trading: {
        actionsOfAsk: (mid: number, askId: string) =>
          db.query("SELECT * FROM actions WHERE mission_id = ? AND ask_id = ?").all(mid, askId) as any,
        instrumentFor: async () => { dispatched++; throw new Error("must not dispatch"); },
        enter: async () => { dispatched++; throw new Error("must not dispatch"); },
        close: async () => { dispatched++; throw new Error("must not dispatch"); },
        closeBranch: async () => { dispatched++; throw new Error("must not dispatch"); },
        armStop: async () => { dispatched++; throw new Error("must not dispatch"); },
      } as any,
    });

    const report = await bridge({
      id: "ask_moot",
      mission: missionId,
      block: "1.2",
      to: "venue",
      body: { order: { side: "sell", type: "market", qty: "held" } },
    });

    expect(dispatched).toBe(0);
    expect(report.status).toBe("failed");
    expect(report.ask).toBe("ask_moot");
  });
});
