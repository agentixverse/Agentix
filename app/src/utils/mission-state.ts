import type { MissionState } from "@/api/types";

/**
 * ── ONE ANSWER TO "IS THIS HOLDING MONEY" ─────────────────────────────────
 *
 * Before this, the app asked that question of `is_active` — a SQLite 0/1 flag
 * whose meaning was "the cycler touched this", not "a position is open". It
 * was the closest thing available and it was never the same question. A trade
 * action that was scouting and one that held a filled position both read
 * `is_active: 1`, so "3 open positions in this sector" could mean three
 * positions, or three searches, or any mix — and the number sat next to money.
 *
 * `mission_state` answers it directly, and A's implementation is unambiguous
 * about when it changes: *"the mission holds money the moment the venue
 * reports a fill"*, driven by the stored `position_effect` rather than by the
 * agent saying so. That is one authority, at the ledger.
 *
 *   pre_mission  a row migrated from before missions existed. NOT closed —
 *                unknown. Saying "closed" about it would be a claim nobody
 *                can support, and it is the state most likely to be quietly
 *                miscounted, so it gets its own branch everywhere.
 *   scouting     looking for an entry. No position, no exposure.
 *   live         holds a position. This is the one that means money.
 *   closed       finished.
 *
 * The predicates live here rather than inline so that "open position" cannot
 * come to mean two different things on two screens — which is exactly how
 * `is_active` drifted into standing for both.
 */

/** Holds a position right now. The only predicate that means exposure. */
export const holdsPosition = (state: MissionState | undefined): boolean =>
  state === "live";

/** The agent is working this: hunting an entry, or managing a position. */
export const isInFlight = (state: MissionState | undefined): boolean =>
  state === "exploring" || state === "live";

/** Human label. `pre_mission` says what it is instead of guessing. */
export const missionStateLabel = (state: MissionState | undefined): string => {
  switch (state) {
    case "live":
      return "Holding a position";
    case "exploring":
      return "Looking for an entry";
    case "closed":
      return "Closed";
    case "closing":
      return "Closing";
    default:
      return "Unknown";
  }
};
