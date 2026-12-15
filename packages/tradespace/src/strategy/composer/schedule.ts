import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, clockMs, Refusal, Refused, row, rows } from "@agentix/kernel";
import { append, type By } from "../../activity/journal";
import { orbView, threadFor } from "../../trading/door";
import { decideExploration } from "../../trading/engine";
import { getMission } from "../../trading/positions";
import { activeLanesOf, laneMap, lanesOf, tradeConnectionsOf } from "../lanes";
import { deploymentProgram, effectiveExplore, fileHash } from "./store";

const HOST: By = { kind: "host" };

const Deployment = z.object({
  id: z.number(),
  sector_id: z.number(),
  version_id: z.number().nullable(),
  state: z.string(),
});

function directionsOf(file: string): string | null {
  try {
    const d = (JSON.parse(file) as { directions?: unknown }).directions;
    return typeof d === "string" && d.trim() ? d.trim() : null;
  } catch {
    return null;
  }
}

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
    let thread: ReturnType<typeof threadFor> | null = null;
    let lastError: unknown = null;
    for (const lane of activeLanesOf(db, dep.id)) {
      try {
        thread = threadFor(db, lane.orb_id, "trade");
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!thread) throw lastError ?? new Refusal(409, `deployment ${c.deploymentId} has no active lane with a trade thread`);
  }
  const hash = canonicalHash({ deployment: dep.id, command: c.commandId });
  const versionHash = dep.version_id
    ? (row(z.object({ hash: z.string() }), db.query("SELECT hash FROM template_versions WHERE id = ?").get(dep.version_id))?.hash ?? String(dep.version_id))
    : fileHash(program.file);
  const approvedHash = row(z.object({ approved_hash: z.string().nullable() }), db.query("SELECT approved_hash FROM deployments WHERE id = ?").get(dep.id))?.approved_hash ?? null;
  const startedBy = effectiveExplore(db, dep.id) === "once" ? "user" : "composer";

  return db.transaction(() => {
    const seen = seenOf();
    if (seen) return { mission: getMission(db, seen.id)!, created: false };
    const inserted = row(
      z.object({ id: z.number() }),
      db
        .query(
          `INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at, approval_hash)
           VALUES (?, ?, ?, ?, 'exploring', ?, ?, ?, ?) RETURNING id`,
        )
        .get(dep.sector_id, dep.id, dep.version_id, startedBy, c.commandId, hash, c.at ?? Date.now(), approvedHash),
    )!;
    append(db, {
      sector_id: dep.sector_id,
      mission_id: inserted.id,
      type: "mission.started",
      by: HOST,
      cause: c.commandId,
      content: { deployment_id: dep.id, version: versionHash, lane: laneMap(db, dep.id), ...(approvedHash ? { approval_hash: approvedHash } : {}) },
    });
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

export function tickExplorations(db: Database, now = Date.now(), runningIds?: ReadonlySet<number>): number[] {
  const begun: number[] = [];
  const deps = rows(z.object({ id: z.number() }), db.query("SELECT id FROM deployments WHERE state = 'deployed' AND file IS NOT NULL ORDER BY id").all());
  for (const { id } of deps) {
    try {
      const program = deploymentProgram(db, id);
      if (!program) continue;
      if (runningIds && !runningIds.has(id)) continue;
      let explore: unknown;
      try {
        explore = effectiveExplore(db, id);
      } catch {
        continue;
      }
      if (exploringOf(db, id).length) continue;
      if (explore === "once" && missionsOf(db, id).length) continue;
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
        const last = row(
          z.object({ id: z.number(), state: z.string(), created_at: z.number() }),
          db.query("SELECT id, state, created_at FROM missions WHERE deployment_id = ? ORDER BY created_at DESC LIMIT 1").get(id),
        );
        if (everyMs !== null && last && now - last.created_at < everyMs) {
          // If the last mission was only an exploration aborted by a host restart (zero actions/fills, closed by host),
          // resume exploring immediately instead of sitting blind for the rest of the cadence window.
          let interruptedByRestart = false;
          if (last.state === "closed") {
            const closed = row(
              z.object({ by_kind: z.string(), content: z.string() }),
              db.query("SELECT by_kind, content FROM journal WHERE mission_id = ? AND type = 'mission.closed' ORDER BY seq DESC LIMIT 1").get(last.id),
            );
            const hasActions = db.query("SELECT 1 FROM actions WHERE mission_id = ? LIMIT 1").get(last.id) !== null;
            const hasFailedBlock =
              db
                .query("SELECT 1 FROM journal WHERE mission_id = ? AND type = 'block.moved' AND json_extract(content, '$.to') = 'failed' LIMIT 1")
                .get(last.id) !== null;
            if (closed && closed.by_kind === "host" && !hasActions && !hasFailedBlock) {
              try {
                const parsed = JSON.parse(closed.content) as { by?: string; realized?: unknown[] };
                if (parsed.by === "host" && (!parsed.realized || parsed.realized.length === 0)) {
                  interruptedByRestart = true;
                }
              } catch {
                // ignore malformed journal payload
              }
            }
          }
          if (!interruptedByRestart) continue;
        }
      }
      beginExploration(db, { deploymentId: id, commandId: `explore:${id}:${now}`, at: now });
      begun.push(id);
    } catch (error) {
      if (!(error instanceof Refusal) && !(error instanceof Refused)) throw error;
    }
  }
  return begun;
}
