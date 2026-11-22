// How a deployment ends (docs/reference/laws/state-machine.mdx#deployment). Apart from commands.ts, since the
// last close stops it, and that happens inside the mission's own commit.
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { isOneOf, move, row, rows } from "@agentix/kernel";
import { DEPLOYMENT_RUNNING, deploymentMachine } from "../lifecycle/machines";
import type { By } from "../trading/journal";
import { liftKill, raiseKill, standingKills } from "../trading/kills";
import { writeExpectationReport } from "../trading/expectations";
import { effectiveExplore } from "../composer/store";

const Row = z.object({ id: z.number(), sector_id: z.number(), state: z.string() });
const deployment = (db: Database, id: number) => row(Row, db.query("SELECT id, sector_id, state FROM deployments WHERE id = ?").get(id));

export const openMissionsOf = (db: Database, deploymentId: number) =>
  // `orb_id` is the first orb the mission traded through (missions.orb_id is gone, 6.9); an
  // exploring mission names its deployment's first lane.
  rows(z.object({ id: z.number(), orb_id: z.number(), state: z.string() }), db.query(`SELECT id,
    COALESCE((SELECT orb_id FROM actions WHERE mission_id = missions.id ORDER BY orb_id LIMIT 1),
             (SELECT orb_id FROM deployment_lanes WHERE deployment_id = missions.deployment_id ORDER BY connection LIMIT 1), 0) AS orb_id,
    state FROM missions WHERE deployment_id = ? AND state != 'closed'`).all(deploymentId));

/** Stopped is derived: winding down, with nothing left open. Its kill has done its work, so it goes too.
 * A one-trade deployment (`explore: "once"`) winds down the moment its one mission is closed: it was
 * one trade, and the trade is done (composer/missions.12). */
export function finishWindDown(db: Database, deploymentId: number) {
  const d = deployment(db, deploymentId);
  if (!d) return;
  // Paused counts too: a pause closes the one exploration, and nothing would ever start another (composer/missions.12).
  if ((d.state === "deployed" || d.state === "paused") && effectiveExplore(db, deploymentId) === "once") {
    const open = openMissionsOf(db, deploymentId);
    const any = rows(z.object({ id: z.number() }), db.query("SELECT id FROM missions WHERE deployment_id = ?").all(deploymentId));
    if (any.length && !open.length) {
      windDown(db, deploymentId, "reduce", "its one mission closed", { kind: "user" });
      return;
    }
  }
  if (d.state !== "winding_down" || openMissionsOf(db, deploymentId).length) return;
  for (const k of standingKills(db, d.sector_id)) {
    if (k.reason === "wound_down" && k.scope.kind === "strategy" && k.scope.id === d.id) liftKill(db, d.sector_id, k.id, "its last mission has closed", { kind: "host" }, "conditionMet");
  }
  // Build plan 8.2a (composer/expectations.11): the day's last report goes at shutdown.
  // Best-effort: a report must not block the wind-down (policy rule 8).
  for (const t of [Date.now() - 86_400_000, Date.now()]) { try { writeExpectationReport(db, d.id, t); } catch { /* best-effort */ } }
  move(db, deploymentMachine, "deployments", d.id, "winding_down", "stopped");
}

/** Nothing new opens, on the record, and it stops as soon as nothing is open. `flatten` is a standing order to close. */
export function windDown(db: Database, deploymentId: number, level: "reduce" | "flatten", why: string, by: By) {
  const d = deployment(db, deploymentId);
  if (!d) return;
  if (isOneOf(DEPLOYMENT_RUNNING, d.state)) move(db, deploymentMachine, "deployments", d.id, d.state, "winding_down");
  raiseKill(db, d.sector_id, { reason: "wound_down", scope: { kind: "strategy", id: d.id }, level, detail: level, why }, by);
  finishWindDown(db, d.id);
}

/** Whether a running deployment may still open a trade. A signal already on its way asks this at the door. */
export function requireEntriesOpen(db: Database, deploymentId: number): string | null {
  const d = deployment(db, deploymentId);
  return d && d.state !== "deployed" ? `deployment ${d.id} is ${d.state}, so nothing new opens` : null;
}
