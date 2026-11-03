/**
 * The one engine: decide and apply as plain functions over views, with money in whole numbers and no database, clock or I/O. The door decides with them over what it reads from the database; a studio test over a book in memory.
 *
 * Owns:    —
 * Offers:  decideStart, decideEntry, decideClose, decideStop, settle, apply, Book, OrbView, MissionView, Refusal
 * Asks:    the kill switch's refusal(level, act, by)
 * Today:   host-old/src/trading/engine.ts
 * Spec:    docs/concepts/strategies.mdx#one-engine
 * Spec:    docs/concepts/door.mdx#what-the-door-checks-in-order
 * Status:  built (1.2)
 * Gap:     live apply still writes through the database, sharing only settle with the book; a test's book has no stops, kills or policy until whole-deployment tests (2.4)
 */
export {};
