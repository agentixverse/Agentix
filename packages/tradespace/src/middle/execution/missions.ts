/**
 * Missions and their one writer: the state follows the facts (fills, nothing in flight), in the same transaction as what changed them.
 *
 * Owns:    missions, the mission machine, mission.started, mission.closed
 * Offers:  —
 * Asks:    —
 * Today:   settleMission in positions.ts, plus mission writes in door.ts and trading.ts: three writers
 * Spec:    —
 * Status:  to merge
 */
export {};
