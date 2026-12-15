import { describe, expect, test } from "bun:test";
import { migrate, openDatabase } from "../../../host/src/infrastructure/database/connection";
import { append } from "../src/activity/journal";
import { createTemplateFile } from "../src/strategy/commands";
import { beginExploration, tickExplorations } from "../src/strategy/composer/schedule";
import { closeExploration } from "../src/trading/positions";
import { ensureDefaultPaperSector } from "../src/user/sectors";

function setupDataOnlyDeployment() {
  const db = openDatabase(":memory:");
  migrate(db);
  const { sectorId } = ensureDefaultPaperSector(db);
  const file = JSON.stringify({
    agentix: 2,
    name: "watch-only",
    explore: { every: "1h" },
    uses: { indicators: { thread: "indicators" } },
    tree: { id: "root", kind: "line", children: [{ id: "w", kind: "wait", if: "false" }] },
  });
  const saved = createTemplateFile(db, { command_id: "cmd-tpl-1", name: "watch-only", file });
  const inserted = db
    .query<{ id: number }, [number, number, string, number]>(
      "INSERT INTO deployments (sector_id, version_id, state, file, surface, surface_hash, command_id, command_hash, created_at) VALUES (?, ?, 'deployed', ?, '{}', 'surf-1', 'cmd-dep-1', 'hash-dep-1', ?) RETURNING id",
    )
    .get(sectorId, saved.template.version_id, file, 1_000_000)!;
  return { db, sectorId, depId: inserted.id };
}

describe("tickExplorations restart recovery", () => {
  test("resumes immediately when the previous exploration was closed by host restart (0 actions, no failed block)", () => {
    const { db, depId } = setupDataOnlyDeployment();
    const t0 = 1_700_000_000_000;
    const { mission: m1 } = beginExploration(db, { deploymentId: depId, commandId: "explore:initial", at: t0 });
    expect(m1.state).toBe("exploring");

    // Simulate host restart 60 seconds later closing the exploring mission
    closeExploration(db, m1.id, { kind: "host" });

    // 5 seconds after restart (still well inside the 1h cadence), a fresh exploration starts immediately
    const begun = tickExplorations(db, t0 + 65_000, new Set([depId]));
    expect(begun).toEqual([depId]);
    const count = db.query<{ c: number }, [number]>("SELECT COUNT(*) as c FROM missions WHERE deployment_id = ?").get(depId)!.c;
    expect(count).toBe(2);
    db.close();
  });

  test("keeps the explore.every backoff when a mission aborted on a failed block (prevents spin-loops)", () => {
    const { db, sectorId, depId } = setupDataOnlyDeployment();
    const t0 = 1_700_000_000_000;
    const { mission: m1 } = beginExploration(db, { deploymentId: depId, commandId: "explore:initial", at: t0 });

    append(db, {
      sector_id: sectorId,
      mission_id: m1.id,
      deployment_id: depId,
      type: "block.moved",
      by: { kind: "composer" },
      content: { block: "w", from: "listening", to: "failed" },
    });
    closeExploration(db, m1.id, { kind: "host" });

    // Inside the 1h window, must NOT spin-restart a failing strategy
    expect(tickExplorations(db, t0 + 65_000, new Set([depId]))).toEqual([]);
    // Once 1h passes, it retries normally
    expect(tickExplorations(db, t0 + 3_600_000, new Set([depId]))).toEqual([depId]);
    db.close();
  });
});
