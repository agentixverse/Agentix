import type { Database } from "bun:sqlite";
import { append, type By } from "./journal";

// A scope is halted while any reason is open, so one lifting doesn't clear another. It is a
// set read from the journal, with no flag to overwrite.
export type HaltScope = { kind: "sector" | "orb"; id: number };
export type Halt = { scope: HaltScope; key: string; reason: string };

export function activeHalts(db: Database, sectorId: number): Halt[] {
  const rows = db
    .query("SELECT type, content FROM journal WHERE sector_id = ? AND type IN ('halt', 'halt.lifted') ORDER BY seq")
    .all(sectorId) as { type: string; content: string }[];
  const open = new Map<string, Halt>();
  for (const r of rows) {
    const c = JSON.parse(r.content) as Halt;
    const id = `${c.scope.kind}:${c.scope.id}:${c.key}`;
    if (r.type === "halt") open.set(id, { scope: c.scope, key: c.key, reason: c.reason });
    else open.delete(id);
  }
  return [...open.values()];
}

/** The halts that bear on an orb: its own and its sector's. */
export function haltsOn(db: Database, sectorId: number, orbId: number): Halt[] {
  return activeHalts(db, sectorId).filter((h) => h.scope.kind === "sector" || h.scope.id === orbId);
}

export function raiseHalt(db: Database, sectorId: number, scope: HaltScope, key: string, reason: string, by: By) {
  const already = activeHalts(db, sectorId).some((h) => h.scope.kind === scope.kind && h.scope.id === scope.id && h.key === key);
  if (!already) append(db, { sector_id: sectorId, type: "halt", by, content: { scope, key, reason } });
}

export function liftHalt(db: Database, sectorId: number, scope: HaltScope, key: string, reason: string, by: By): boolean {
  const open = activeHalts(db, sectorId).some((h) => h.scope.kind === scope.kind && h.scope.id === scope.id && h.key === key);
  if (open) append(db, { sector_id: sectorId, type: "halt.lifted", by, content: { scope, key, reason } });
  return open;
}

export const FENCED = "fenced";
export const FORCE_EXIT = "force_exit";
export const RECONCILE = "reconcile";
export const UNHEALTHY = "unhealthy:";
export const isFenced = (db: Database, sectorId: number, orbId: number) =>
  haltsOn(db, sectorId, orbId).some((h) => h.key === FENCED);
