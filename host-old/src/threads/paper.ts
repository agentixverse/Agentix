import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row } from "@agentix/kernel";
import { isOwnVenue, type Manifest } from "./manifest";
import { byHash } from "./releases";

// Which orbs trade on paper (docs/threads/paper.mdx#who-answers-what). The one question the host
// asks: everything else about paper is in the entry a sandbox starts with.

/** On paper, unless its network is a venue of its own, such as a testnet. */
export const tradesOnPaper = (mode: string, network: Manifest) => mode === "paper" && !isOwnVenue(network);

/** What the paper entry can simulate, for the door and a test. */
export const SIMULATES = { order_types: ["market", "stop"], sides: ["long"] } as const;

// A sector's mode and an orb's network are fixed for life, so the answer never changes.
const known = new WeakMap<Database, Map<number, boolean>>();

export function onPaper(db: Database, orbId: number): boolean {
  const seen = known.get(db) ?? new Map<number, boolean>();
  known.set(db, seen);
  const was = seen.get(orbId);
  if (was !== undefined) return was;
  const orb = row(
    z.object({ mode: z.string(), release_hash: z.string() }),
    db.query(
      `SELECT s.mode, t.release_hash FROM orbs o JOIN sectors s ON s.id = o.sector_id
       JOIN threads t ON t.orb_id = o.id AND t.role = 'network' WHERE o.id = ?`
    ).get(orbId)
  );
  const manifest = orb && byHash(db, orb.release_hash)?.manifest;
  if (!orb || !manifest) return false; // not an orb yet: nothing to remember
  const answer = tradesOnPaper(orb.mode, manifest);
  seen.set(orbId, answer);
  return answer;
}
