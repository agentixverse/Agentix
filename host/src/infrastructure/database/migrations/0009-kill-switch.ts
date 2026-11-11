/**
 * Moves stored threshold effects to the kill switch's levels: halt becomes reduce, force_exit becomes flatten. Refuses to run while a halt from before is still open, since the journal can't be rewritten.
 *
 * Owns:    —
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/infrastructure/migrations.ts (0009-kill-switch)
 * Spec:    docs/reference/laws/kill-switch.mdx
 * Status:  built, moving
 */
export {};
