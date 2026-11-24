import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";

import { migrate } from "../../src/infrastructure/database";
import { createSector } from "../../src/tradespace/sectors";
import { prepareAllRestartSaves, prepareRestartSave } from "../../src/composer/runtime";
import { closeExploration } from "../../src/trading/positions";
import { createTrading } from "../../src/trading/trading";
import { append } from "../../src/trading/journal";

const HOST = { kind: "host" } as const;
const COMPOSER = { kind: "composer" } as const;

function openDb() {
  const db = new Database(":memory:");
  migrate(db);
  return db;
}

function seedDeployment(db: Database) {
  const sectorId = createSector(db, { command_id: "s1", name: "S", mode: "paper" }).sector.id;
  db.exec("PRAGMA foreign_keys = OFF");
  const versionId = Number(
    db.query("INSERT INTO template_versions (template_id, hash, blocks, entry, file, created_at) VALUES (1, 'vhash1', '[]', '{}', '{}', 1)").run().lastInsertRowid,
  );
  const deploymentId = Number(
    db.query("INSERT INTO deployments (sector_id, version_id, trade, interval, state, sources, file, surface, surface_hash, command_id, command_hash, created_at) VALUES (?, ?, '{}', '1m', 'deployed', '{}', '{}', '{}', 'sh', 'd1', 'dh1', 1)").run(sectorId, versionId).lastInsertRowid,
  );
  const cmd = `cmd-${deploymentId}`;
  const missionId = Number(
    db.query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, ?, 'composer', 'exploring', ?, ?, 1)").run(sectorId, deploymentId, versionId, cmd, sha256(cmd)).lastInsertRowid,
  );
  return { sectorId, deploymentId, missionId };
}

describe("F12 (restart half): restart prep and boot order", () => {
  test("prepareRestartSave strips an exploration that boot already closed and journals its open scout ask", () => {
    const db = openDb();
    const { sectorId, deploymentId, missionId } = seedDeployment(db);
    const rawSave = JSON.stringify({
      version: 1,
      missions: {
        [String(missionId)]: {
          open_asks: [{ id: "ask_scout_boot_closed" }],
        },
      },
    });

    // Simulate t.recover() closing the quiet exploration before composer's prepareRestartSave runs.
    closeExploration(db, missionId, HOST);

    const prepared = prepareRestartSave(db, deploymentId, sectorId, rawSave);
    const parsed = JSON.parse(prepared) as { missions: Record<string, unknown> };
    expect(parsed.missions[String(missionId)]).toBeUndefined();

    const failed = db
      .query("SELECT * FROM journal WHERE sector_id = ? AND type = 'block.failed' AND cause = ?")
      .all(sectorId, "ask_scout_boot_closed") as { mission_id: number | null; content: string }[];
    expect(failed).toHaveLength(1);
    expect(JSON.parse(failed[0]!.content).error?.kind).toBe("timeout");
  });

  test("boot recover runs restart prep before closing explorations so open scout asks fail on the mission before mission.closed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-f12-"));
    try {
      const db = openDb();
      const { sectorId, deploymentId, missionId } = seedDeployment(db);
      const save = JSON.stringify({
        vhash1: JSON.stringify({
          version: 1,
          missions: {
            [String(missionId)]: {
              open_asks: [{ id: "ask_scout_race" }],
            },
          },
        }),
      });
      db.query("UPDATE deployments SET save = ? WHERE id = ?").run(save, deploymentId);
      append(db, {
        sector_id: sectorId,
        mission_id: missionId,
        type: "block.asked",
        by: COMPOSER,
        cause: "ask_scout_race",
        content: { block: "1.1", to: "scout", values: {}, deadline: 1000 },
      });

      const trading = createTrading({
        db: () => db,
        sandboxes: { ask: async () => ({}) } as any,
        valuation: { priced: async () => ({ usd: () => 100n * 10n ** 8n, closed: false }) } as any,
        drainMs: 50,
        evaluate: async () => ({ ok: true, value: false }) as any,
        dataDir: dir,
        log: () => {},
      });

      await trading.recover(() => prepareAllRestartSaves(db));

      // Mission is closed after recover.
      const state = (db.query("SELECT state FROM missions WHERE id = ?").get(missionId) as { state: string }).state;
      expect(state).toBe("closed");

      // block.failed landed ON the mission BEFORE mission.closed.
      const entries = db
        .query("SELECT seq, type, mission_id, cause FROM journal WHERE mission_id = ? ORDER BY seq")
        .all(missionId) as { seq: number; type: string; mission_id: number; cause: string }[];
      const failedIdx = entries.findIndex((e) => e.type === "block.failed" && e.cause === "ask_scout_race");
      const closedIdx = entries.findIndex((e) => e.type === "mission.closed");
      expect(failedIdx).toBeGreaterThanOrEqual(0);
      expect(closedIdx).toBeGreaterThan(failedIdx);

      // Deployment's saved state no longer contains the closed exploration.
      const updatedRaw = (db.query("SELECT save FROM deployments WHERE id = ?").get(deploymentId) as { save: string }).save;
      const updatedMap = JSON.parse(updatedRaw) as Record<string, string>;
      const updatedInner = JSON.parse(updatedMap.vhash1!) as { missions: Record<string, unknown> };
      expect(updatedInner.missions[String(missionId)]).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
