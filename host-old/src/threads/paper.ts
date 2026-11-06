import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row } from "@agentix/kernel";
import type { Scope } from "../sandbox/sandboxes";
import { isOwnVenue, type Manifest } from "./manifest";
import { byHash, installedRelease } from "./releases";

// Who answers an orb's orders and statements (docs/threads/paper.mdx#who-answers-what).

export const PAPER_VENUE = "paper-venue";

/** A paper sector's orders stop at the paper venue, unless its network is a venue of its own. */
export const servedByPaperVenue = (mode: string, network: Manifest) => mode === "paper" && !isOwnVenue(network);

// A sector's mode and an orb's network are fixed for life, so the answer never changes.
const served = new WeakMap<Database, Map<number, boolean>>();

function isServed(db: Database, orbId: number): boolean {
  const known = served.get(db) ?? new Map<number, boolean>();
  served.set(db, known);
  const seen = known.get(orbId);
  if (seen !== undefined) return seen;
  const orb = row(
    z.object({ mode: z.string(), release_hash: z.string() }),
    db.query(
      `SELECT s.mode, t.release_hash FROM orbs o JOIN sectors s ON s.id = o.sector_id
       JOIN threads t ON t.orb_id = o.id AND t.role = 'network' WHERE o.id = ?`
    ).get(orbId)
  );
  const manifest = orb && byHash(db, orb.release_hash)?.manifest;
  if (!orb || !manifest) return false; // not an orb yet: nothing to remember
  const answer = servedByPaperVenue(orb.mode, manifest);
  known.set(orbId, answer);
  return answer;
}

/** The paper venue's sandbox for this orb, or null if the orb has a venue of its own. */
export function venueScope(db: Database, orbId: number): Scope | null {
  if (!isServed(db, orbId)) return null;
  const release = installedRelease(db, PAPER_VENUE);
  if (!release) return null;
  const orb = row(z.object({ sector_id: z.number() }), db.query("SELECT sector_id FROM orbs WHERE id = ?").get(orbId))!;
  return { release_hash: release.hash, thread: PAPER_VENUE, orb_id: orbId, sector_id: orb.sector_id };
}

/** Whether this worker takes reads only: any thread on a paper orb but the paper venue itself. */
export const readsOnly = (db: Database, s: Pick<Scope, "orb_id" | "thread">) => s.orb_id !== 0 && s.thread !== PAPER_VENUE && isServed(db, s.orb_id);
