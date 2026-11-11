/**
 * Actions and their states; sending through the act capability with sent written first; applying what the thread reports.
 *
 * Owns:    actions, the action machine, fill
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/trading/trading.ts
 * Today:   mint in host-old/src/trading/door.ts: the door writes the row itself, since trading.ts imports the door; once moved, the door asks actions
 * Was:     services/trading/fill-service.ts
 * Was:     services/trading/trade-action-service.ts (actions)
 * Spec:    docs/reference/laws/door.mdx#what-moves-an-action
 * Status:  built, moving
 */
export {};
