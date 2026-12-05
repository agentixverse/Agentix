// How a deployment ends (docs/reference/laws/state-machine.mdx#deployment). Apart from commands.ts, since the
// last close stops it, and that happens inside the mission's own commit.
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { isOneOf, move, row, rows } from "@agentix/kernel";
import { DEPLOYMENT_RUNNING, DEPLOYMENT_UNAPPROVED, deploymentMachine } from "../lifecycle/machines";
import { append, type By } from "../trading/journal";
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
             (SELECT o.id FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id WHERE b.deployment_id = missions.deployment_id ORDER BY b.handle LIMIT 1), 0) AS orb_id,
    state FROM missions WHERE deployment_id = ? AND state != 'closed'`).all(deploymentId));

/** Stopped is derived: winding down, with nothing left open. Its kill has done its work, so it goes too.
 * A one-trade deployment (`explore: "once"`) winds down the moment its one mission is closed: it was
 * one trade, and the trade is done (composer/missions.12). */
export function finishWindDown(db: Database, deploymentId: number) {
  const d = deployment(db, deploymentId);
  if (!d) return;
  // Paused counts too: a pause closes the one exploration, and nothing would ever start another (composer/missions.12).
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

const OldRow = z.object({ id: z.number(), sector_id: z.number(), version_id: z.number(), state: z.string() });

/**
 * The boot check for deployments from before strategy files (build plan 10.1e): one that has no file can't run, and
 * nothing converts it. Before the door opens, each one not stopped is settled, and no row is wiped:
 * - awaiting approval or fitting: stopped, with the reason journaled;
 * - deployed, paused or winding down: wound down at `reduce`, so nothing new opens and nothing it holds is closed
 *   silently, with a named issue saying to close it or redeploy it as a strategy file. It stops once nothing is open.
 * Running it again changes nothing: a stopped row is skipped, and its issue is opened once.
 */
export function stopOldDeployments(db: Database, openIssue: (db: Database, dep: z.infer<typeof OldRow>, openMissions: number) => void, log?: (event: string, detail?: Record<string, unknown>) => void) {
  const old = rows(OldRow, db.query("SELECT id, sector_id, version_id, state FROM deployments WHERE file IS NULL AND state != 'stopped' ORDER BY id").all());
  for (const dep of old) {
    db.transaction(() => {
      if (isOneOf(DEPLOYMENT_UNAPPROVED, dep.state)) {
        append(db, { sector_id: dep.sector_id, mission_id: null, deployment_id: dep.id, type: "deployment.refused", by: { kind: "host" }, content: { missing: [], reason: "it is from before strategy files, so it can't run: redeploy it as a strategy file" } });
        move(db, deploymentMachine, "deployments", dep.id, dep.state, "stopped");
      } else {
        // wound_down is raised by the user alone (kills.ts, the kill table), as every wind-down is; the boot conversion
        // raised it the same way, and nothing here changes who may.
        windDown(db, dep.id, "reduce", `deployment ${dep.id} is from before strategy files, so it can't run: close it, or redeploy it as a strategy file`, { kind: "user" });
        openIssue(db, dep, openMissionsOf(db, dep.id).length);
      }
    }).immediate();
    log?.("deployment.old_stopped", { deployment: dep.id, was: dep.state });
  }
}
