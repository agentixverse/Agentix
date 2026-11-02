/**
 * The door: the only place an action is created. Pre-trade checks in one transaction: scope, mission, kind, policy in USD, instruments, your long-or-short mandate, kills.
 *
 * Owns:    the door request, refused
 * Offers:  —
 * Asks:    —
 * Today:   host/src/trading/door.ts
 * Spec:    docs/concepts/door.mdx
 * Status:  built, moving
 * Note:    `blocked` (a start refused) and `refused` (an action refused) are one idea filed by two offices today: they become one entry, `refused`, saying what was refused
 */
export {};
