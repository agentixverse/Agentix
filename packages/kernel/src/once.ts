/**
 * A command run once: the same command id with the same body returns what it made the first time; a different body is refused.
 *
 * Owns:    —
 * Offers:  once(command_id, body, create)
 * Asks:    —
 * Today:   the command_hash check written by hand in 6 files: host/src/tradespace/sectors.ts, host/src/tradespace/orbs.ts, host/src/trading/door.ts, host/src/trading/trading.ts, host/src/reflex/commands.ts, host/src/reflex/studio.ts
 * Status:  to extract
 */
export {};
