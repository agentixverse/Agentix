/**
 * Missions and their one writer: the state follows the fills and what is in flight, never an agent's word.
 *
 * Owns:    missions, the mission machine
 * Offers:  —
 * Asks:    —
 * Today:   settleMission in host-old/src/trading/positions.ts
 * Today:   the mission writes in host-old/src/trading/door.ts and host-old/src/trading/trading.ts: three writers
 * Today:   a composer deployment's scheduled mission, started with no entry, in host-old/src/composer/schedule.ts: a fourth
 * Was:     services/trading/trade-action-service.ts (missions)
 * Spec:    docs/concepts/agents.mdx#missions
 * Status:  to merge
 */
export {};
