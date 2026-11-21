// The explore schedule (build plan 6.8b, Q5): on each tick of a strategy file's `explore`,
// if none of the deployment's missions is `exploring` and the door's pre-check of the caps
// passes, the host begins one exploration. It writes `mission.started` and admits no entry;
// the order block admits the entry later. `missionEvent` is the `mission` connection event
// the binding sends the program.
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, row, rows } from "@agentix/kernel";
import { append, type By } from "../trading/journal";
import { orbView, Refused, threadFor } from "../trading/door";
import { decideExploration } from "../trading/engine";
import { getMission } from "../trading/positions";
import { Refusal } from "../tradespace/errors";
import { deploymentProgram, effectiveExplore, fileHash } from "./store";

const HOST: By = { kind: "host" };

const Deployment = z.object({
  id: z.number(),
  sector_id: z.number(),
  orb_id: z.number(),
  version_id: z.number().nullable(),
  state: z.string(),
});

/**
 * Begins one exploration for a deployment: inserts an `exploring` mission and writes
 * `mission.started`. Admits no entry. The same command twice answers as not created.
 */
export function beginExploration(db: Database, c: { deploymentId: number; commandId: string }) {
  const dep = row(Deployment, db.query("SELECT id, sector_id, orb_id, version_id, state FROM deployments WHERE id = ?").get(c.deploymentId));
  if (!dep) throw new Refusal(404, `no deployment ${c.deploymentId}`);
  if (dep.state !== "deployed") throw new Refusal(409, `deployment ${c.deploymentId} is ${dep.state}, so it starts nothing`);
  const seenOf = () => row(z.object({ id: z.number() }), db.query("SELECT id FROM missions WHERE command_id = ?").get(c.commandId));
  const program = deploymentProgram(db, dep.id);
  if (!program) throw new Refusal(409, `deployment ${c.deploymentId} has no strategy file`);
  const thread = threadFor(db, dep.orb_id, "trade");
  const hash = canonicalHash({ deployment: dep.id, command: c.commandId });
  // The repeat is read inside the transaction that inserts, so two of the same command at once make one mission.
  // The trade you answer for carries `user` (composer/missions.13); the deployment's own schedule, `composer`.
  // The version as the file's hash (journal.mdx:144): the hash pinned on the mission, not the row's integer id.
  const versionHash = dep.version_id ? row(z.object({ hash: z.string() }), db.query("SELECT hash FROM template_versions WHERE id = ?").get(dep.version_id))?.hash ?? String(dep.version_id) : fileHash(program.file);
  const startedBy = effectiveExplore(db, dep.id) === "once" ? "user" : "composer";
  const begun = db.transaction(() => {
    const seen = seenOf();
    if (seen) return { mission: getMission(db, seen.id)!, created: false };
    const inserted = row(z.object({ id: z.number() }), db
      .query(
        `INSERT INTO missions (sector_id, orb_id, thread_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'exploring', ?, ?, ?) RETURNING id`
      )
      .get(dep.sector_id, dep.orb_id, thread.id, dep.id, dep.version_id, startedBy, c.commandId, hash, Date.now()))!;
    append(db, {
      sector_id: dep.sector_id,
      mission_id: inserted.id,
      type: "mission.started",
      by: HOST,
      cause: c.commandId,
      content: { deployment_id: dep.id, version: versionHash, lane: {} },
    });
    return { mission: getMission(db, inserted.id)!, created: true };
  }).immediate();
  return begun;
}

/** The `mission` connection event for a mission, for the binding to hand the program. */
export function missionEvent(db: Database, missionId: number): { kind: "connection"; connection: "mission"; body: { mission_id: number } } | null {
  const m = getMission(db, missionId);
  if (!m) return null;
  return { kind: "connection", connection: "mission", body: { mission_id: m.id } };
}

const exploringOf = (db: Database, deploymentId: number) =>
  rows(z.object({ id: z.number() }), db.query("SELECT id FROM missions WHERE deployment_id = ? AND state = 'exploring'").all(deploymentId));

const missionsOf = (db: Database, deploymentId: number) =>
  rows(z.object({ id: z.number() }), db.query("SELECT id FROM missions WHERE deployment_id = ?").all(deploymentId));

/**
 * One pass of the schedule. Every deployed deployment with a strategy file gets at most one
 * new exploration: none while one is `exploring`, none past a cap, none for `explore: "once"`
 * after its first. A refused deployment waits. Returns the deployments that began one.
 */
export function tickExplorations(db: Database, now = Date.now()): number[] {
  const begun: number[] = [];
  const deps = rows(z.object({ id: z.number() }), db.query("SELECT id FROM deployments WHERE state = 'deployed' AND file IS NOT NULL ORDER BY id").all());
  for (const { id } of deps) {
    try {
      const program = deploymentProgram(db, id);
      if (!program) continue;
      let explore: unknown;
      try {
        explore = effectiveExplore(db, id);
      } catch {
        continue;
      }
      if (exploringOf(db, id).length) continue;
      if (explore === "once" && missionsOf(db, id).length) continue;
      const dep = row(Deployment, db.query("SELECT id, sector_id, orb_id, version_id, state FROM deployments WHERE id = ?").get(id))!;
      const view = orbView(db, dep.orb_id);
      if (!view || decideExploration(view)) continue;
      beginExploration(db, { deploymentId: id, commandId: `explore:${id}:${now}` });
      begun.push(id);
    } catch (error) {
      if (!(error instanceof Refusal) && !(error instanceof Refused)) throw error;
    }
  }
  return begun;
}
