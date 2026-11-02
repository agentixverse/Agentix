/**
 * Missions and their one writer: the state follows the fills and what is in flight, never an agent's word.
 *
 * Owns:    missions, the mission machine
 * Offers:  —
 * Asks:    —
 * Today:   settleMission in host/src/trading/positions.ts
 * Today:   the mission writes in host/src/trading/door.ts and host/src/trading/trading.ts: three writers
 * Was:     services/trading/trade-action-service.ts (missions)
 * Spec:    docs/concepts/agents.mdx#missions
 * Status:  to merge
 */
export {};
