/**
 * A command run once: the same command id with the same body returns what it made the first time; a different body is refused.
 *
 * Owns:    —
 * Offers:  once(command_id, body, create)
 * Asks:    —
 * Today:   the command_hash check written by hand in 6 files: host-old/src/tradespace/sectors.ts, host-old/src/tradespace/orbs.ts, host-old/src/trading/door.ts, host-old/src/trading/trading.ts, host-old/src/reflex/commands.ts, host-old/src/reflex/studio.ts
 * Status:  to extract
 */
export {};
