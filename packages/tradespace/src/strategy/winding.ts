import type { Database } from "bun:sqlite";
import { z } from "zod";
import { DEPLOYMENT_RUNNING, deploymentMachine, isOneOf, move, row, rows } from "@agentix/kernel";
import type { By } from "../activity/journal";
import { liftKill, raiseKill, standingKills } from "../trading/kills";
import { effectiveExplore } from "./composer/store";

const Row = z.object({ id: z.number(), sector_id: z.number(), state: z.string() });
const deployment = (db: Database, id: number) => row(Row, db.query("SELECT id, sector_id, state FROM deployments WHERE id = ?").get(id));

export const openMissionsOf = (db: Database, deploymentId: number) =>
  rows(
    z.object({ id: z.number(), orb_id: z.number(), state: z.string() }),
    db
      .query(
        `SELECT id,
          COALESCE((SELECT orb_id FROM actions WHERE mission_id = missions.id ORDER BY orb_id LIMIT 1),
                   (SELECT o.id FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id WHERE b.deployment_id = missions.deployment_id ORDER BY b.handle LIMIT 1), 0) AS orb_id,
          state FROM missions WHERE deployment_id = ? AND state != 'closed'`,
      )
      .all(deploymentId),
  );

export function finishWindDown(db: Database, deploymentId: number): void {
  const d = deployment(db, deploymentId);
  if (!d) return;
  if (isOneOf(DEPLOYMENT_RUNNING, d.state) && effectiveExplore(db, deploymentId) === "once") {
    const open = openMissionsOf(db, deploymentId);
    const any = rows(z.object({ id: z.number() }), db.query("SELECT id FROM missions WHERE deployment_id = ?").all(deploymentId));
    if (any.length && !open.length) {
      windDown(db, deploymentId, "reduce", "its one mission closed", { kind: "user" });
      return;
    }
  }
  if (d.state !== "winding_down" || openMissionsOf(db, deploymentId).length) return;
  for (const k of standingKills(db, d.sector_id)) {
    if (k.reason === "wound_down" && k.scope.kind === "strategy" && k.scope.id === d.id) {
      liftKill(db, d.sector_id, k.id, "its last mission has closed", { kind: "host" }, "conditionMet");
    }
  }
  move(db, deploymentMachine, "deployments", d.id, "winding_down", "stopped");
}

export function windDown(db: Database, deploymentId: number, level: "reduce" | "flatten", why: string, by: By): void {
  const d = deployment(db, deploymentId);
  if (!d) return;
  if (isOneOf(DEPLOYMENT_RUNNING, d.state)) move(db, deploymentMachine, "deployments", d.id, d.state, "winding_down");
  raiseKill(db, d.sector_id, { reason: "wound_down", scope: { kind: "strategy", id: d.id }, level, detail: level, why }, by);
  finishWindDown(db, d.id);
}

export function requireEntriesOpen(db: Database, deploymentId: number): string | null {
  const d = deployment(db, deploymentId);
  return d && d.state !== "deployed" ? `deployment ${d.id} is ${d.state}, so nothing new opens` : null;
}
