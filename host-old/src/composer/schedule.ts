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
import { getMission } from "../trading/positions";
import { deploymentProgram, effectiveExplore, fileHash } from "./store";
import { clockMs } from "../infrastructure/clock";
import { decideExploration } from "../trading/engine";
import { Refusal } from "../tradespace/errors";
import { activeLanesOf, laneMap, lanesOf, tradeConnectionsOf } from "../reflex/lanes";

const HOST: By = { kind: "host" };

const Deployment = z.object({
  id: z.number(),
  sector_id: z.number(),
  version_id: z.number().nullable(),
  state: z.string(),
});

/**
 * Begins one exploration for a deployment: inserts an `exploring` mission and writes
 * `mission.started`. Admits no entry. The same command twice answers as not created.
 */
export function beginExploration(db: Database, c: { deploymentId: number; commandId: string; at?: number }) {
  const dep = row(Deployment, db.query("SELECT id, sector_id, version_id, state FROM deployments WHERE id = ?").get(c.deploymentId));
  if (!dep) throw new Refusal(404, `no deployment ${c.deploymentId}`);
  if (dep.state !== "deployed") throw new Refusal(409, `deployment ${c.deploymentId} is ${dep.state}, so it starts nothing`);
  const seenOf = () => row(z.object({ id: z.number() }), db.query("SELECT id FROM missions WHERE command_id = ?").get(c.commandId));
  const program = deploymentProgram(db, dep.id);
  if (!program) throw new Refusal(409, `deployment ${c.deploymentId} has no strategy file`);
  const isDataOnly = Object.keys(tradeConnectionsOf(program.file)).length === 0 && lanesOf(db, dep.id).length === 0;
  if (isDataOnly) {
    const sector = row(z.object({ state: z.string() }), db.query("SELECT state FROM sectors WHERE id = ?").get(dep.sector_id));
    if (!sector || sector.state !== "active") throw new Refusal(409, `sector ${dep.sector_id} is not active`);
  } else {
    // The exploration is filed on the first active lane's orb that has a trade thread (6.9), so a
    // lane that lost its thread (detached) doesn't stall the others; with no lane working, it refuses.
    let orbId = 0;
    let thread: ReturnType<typeof threadFor> | null = null;
    let lastError: unknown = null;
    for (const lane of activeLanesOf(db, dep.id)) {
      try { thread = threadFor(db, lane.orb_id, "trade"); orbId = lane.orb_id; break; } catch (error) { lastError = error; }
    }
    if (!thread) throw lastError ?? new Refusal(409, `deployment ${c.deploymentId} has no active lane with a trade thread`);
    void orbId;
  }
  const hash = canonicalHash({ deployment: dep.id, command: c.commandId });
  // The repeat is read inside the transaction that inserts, so two of the same command at once make one mission.
  // The trade you answer for carries `user` (composer/missions.13); the deployment's own schedule, `composer`.
  // The version as the file's hash (journal.mdx:144): the hash pinned on the mission, not the row's integer id.
  const versionHash = dep.version_id ? row(z.object({ hash: z.string() }), db.query("SELECT hash FROM template_versions WHERE id = ?").get(dep.version_id))?.hash ?? String(dep.version_id) : fileHash(program.file);
  const approvedHash = row(z.object({ approved_hash: z.string().nullable() }), db.query("SELECT approved_hash FROM deployments WHERE id = ?").get(dep.id))?.approved_hash ?? null;
  const startedBy = effectiveExplore(db, dep.id) === "once" ? "user" : "composer";
  const begun = db.transaction(() => {
    const seen = seenOf();
    if (seen) return { mission: getMission(db, seen.id)!, created: false };
    const inserted = row(z.object({ id: z.number() }), db
      .query(
        `INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at, approval_hash)
         VALUES (?, ?, ?, ?, 'exploring', ?, ?, ?, ?) RETURNING id`
      )
      .get(dep.sector_id, dep.id, dep.version_id, startedBy, c.commandId, hash, c.at ?? Date.now(), approvedHash))!;
    append(db, {
      sector_id: dep.sector_id,
      mission_id: inserted.id,
      type: "mission.started",
      by: HOST,
      cause: c.commandId,
      content: { deployment_id: dep.id, version: versionHash, lane: laneMap(db, dep.id), ...(approvedHash ? { approval_hash: approvedHash } : {}) },
    });
    // Your words first: a mission opens with the strategy's directions, as you wrote them. They are yours, so they
    // are written as you, and they are the head of the mission's history: the scout reads them there, in order, like
    // every entry after them, whenever it wakes. Nothing else hands it the directions.
    const directions = directionsOf(program.file);
    if (directions) {
      append(db, {
        sector_id: dep.sector_id,
        mission_id: inserted.id,
        deployment_id: dep.id,
        type: "chat",
        by: { kind: "user" },
        cause: `${c.commandId}:directions`,
        content: { text: directions },
      });
    }
    return { mission: getMission(db, inserted.id)!, created: true };
  }).immediate();
  return begun;
}

/** The `mission` connection event for a mission, for the binding to hand the program. */
/** A strategy file's `directions`, trimmed, or null. */
function directionsOf(file: string): string | null {
  try {
    const d = (JSON.parse(file) as { directions?: unknown }).directions;
    return typeof d === "string" && d.trim() ? d.trim() : null;
  } catch {
    return null;
  }
}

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
export function tickExplorations(db: Database, now = Date.now(), runningIds?: ReadonlySet<number>): number[] {
  const begun: number[] = [];
  const deps = rows(z.object({ id: z.number() }), db.query("SELECT id FROM deployments WHERE state = 'deployed' AND file IS NOT NULL ORDER BY id").all());
  for (const { id } of deps) {
    try {
      const program = deploymentProgram(db, id);
      if (!program) continue;
      // deployments.mdx rule 5: a deployment whose program isn't running opens nothing. The caller
      // (the composer manager, after its sync pass) passes the running programs' deployments.
      if (runningIds && !runningIds.has(id)) continue;
      let explore: unknown;
      try {
        explore = effectiveExplore(db, id);
      } catch {
        continue;
      }
      if (exploringOf(db, id).length) continue;
      if (explore === "once" && missionsOf(db, id).length) continue;
      // missions.mdx rule 2: "On each `explore` schedule tick, the Host starts a new exploration only if no mission of that deployment is currently `exploring`"; with `explore: { every }` set, that tick is `every` long, so skip while `now - lastStart < every`. The start time comes from the mission's own record (missions.created_at), so a host restart doesn't reset the schedule. `clockMs` is the duration parser; `"once"` stays above.
      // Q6: an exploration trades nowhere, so it starts when the sector caps pass and at least one lane is
      // open (connected, own caps passing). decideExploration re-derives the sector caps from each lane's
      // view; within one tick those are the same facts, so a sector cap blocks every lane and one open lane is enough.
      const isDataOnly = Object.keys(tradeConnectionsOf(program.file)).length === 0 && lanesOf(db, id).length === 0;
      const open = isDataOnly
        ? row(z.object({ state: z.string() }), db.query("SELECT s.state FROM deployments d JOIN sectors s ON s.id = d.sector_id WHERE d.id = ?").get(id))?.state === "active"
        : activeLanesOf(db, id).some((lane) => {
            const view = orbView(db, lane.orb_id, id);
            return !!view && view.state === "connected" && !decideExploration(view);
          });
      if (!open) continue;
      if (typeof explore === "object" && explore !== null && "every" in explore) {
        const everyMs = clockMs(String((explore as { every: unknown }).every));
        const last = row(z.object({ created_at: z.number() }), db.query("SELECT created_at FROM missions WHERE deployment_id = ? ORDER BY created_at DESC LIMIT 1").get(id));
        if (everyMs !== null && last && now - last.created_at < everyMs) continue;
      }
      beginExploration(db, { deploymentId: id, commandId: `explore:${id}:${now}`, at: now });
      begun.push(id);
    } catch (error) {
      if (!(error instanceof Refusal) && !(error instanceof Refused)) throw error;
    }
  }
  return begun;
}
