import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row } from "@agentix/kernel";

import { Refusal } from "../tradespace/errors";

/**
 * A strategy's orb capability names one orb by its id: `"main": { "orb": 1 }` (strategy.schema.json, uses-inputs-rooms).
 * The strategy is written for that account, not for "some orb on a network".
 *
 * Everything that runs a file speaks in thread names: the composer looks a handle's tools up by its thread, and lanes,
 * replay, the scout and the room resolver read `uses.<k>.orb` as one. So a file is bound before it runs: each orb id
 * becomes that orb's network thread, and the ids come back as the handle → orb bindings. Template versions keep the
 * file as written (ids); a deployment's stored file and a test's file are bound. A string `orb` (the older form,
 * a network thread) passes through unchanged.
 */
const UsesDoc = z.looseObject({
  uses: z.record(z.string(), z.looseObject({ orb: z.union([z.string(), z.number()]).optional() })).optional(),
});

/** The handle → orb id bindings a file states (its numeric `uses.<k>.orb`). No database needed. */
export function orbIdsOfFile(file: string | unknown): Record<string, number> {
  try {
    const parsed = UsesDoc.safeParse(typeof file === "string" ? JSON.parse(file) : file);
    if (!parsed.success || !parsed.data.uses) return {};
    const out: Record<string, number> = {};
    for (const [handle, u] of Object.entries(parsed.data.uses)) if (typeof u.orb === "number") out[handle] = u.orb;
    return out;
  } catch {
    return {};
  }
}

/** The thread an orb's handle runs through: the orb's attached network thread. */
export function orbNetworkThread(db: Database, orbId: number): string | null {
  return (
    row(
      z.object({ name: z.string() }),
      db.query("SELECT name FROM threads WHERE orb_id = ? AND role = 'network' AND state = 'attached' ORDER BY id LIMIT 1").get(orbId),
    )?.name ?? null
  );
}

/** The file with each orb id turned into its orb's network thread, and the bindings. Refuses an id with no orb. */
export function bindOrbs(db: Database, file: string): { file: string; orbs: Record<string, number> } {
  const orbs = orbIdsOfFile(file);
  if (Object.keys(orbs).length === 0) return { file, orbs };
  const doc = JSON.parse(file) as { uses: Record<string, Record<string, unknown>> };
  const uses = { ...doc.uses };
  for (const [handle, id] of Object.entries(orbs)) {
    const thread = orbNetworkThread(db, id);
    if (thread === null) throw new Refusal(400, `uses.${handle}: there is no orb ${id}`);
    uses[handle] = { ...uses[handle], orb: thread };
  }
  return { file: JSON.stringify({ ...doc, uses }), orbs };
}

/** `bindOrbs` for a reader that only wants the file, and never throws: an unknown id is left as it is. */
export function boundFile(db: Database, file: string): string {
  try {
    return bindOrbs(db, file).file;
  } catch {
    return file;
  }
}

/** Puts the orb ids back into a checked file (the composer's saved form of a bound file), so a version stores what
 *  was written: `{ "orb": 1 }`, not the thread it ran through. */
export function withOrbIds(file: string, orbs: Record<string, number>): string {
  if (Object.keys(orbs).length === 0) return file;
  const doc = JSON.parse(file) as { uses?: Record<string, Record<string, unknown>> };
  if (!doc.uses) return file;
  const uses = { ...doc.uses };
  for (const [handle, id] of Object.entries(orbs)) if (uses[handle]) uses[handle] = { ...uses[handle], orb: id };
  return JSON.stringify({ ...doc, uses });
}
