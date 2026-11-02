/**
 * Blocks with no model: a stored marker per deployment, so every closed bar is checked once, in order; exits, then entries; the pre-check; the scout if on.
 *
 * Owns:    signal, block.unknown, no_go entries
 * Offers:  —
 * Asks:    sandbox reads and blocks, execution, desk/agents/scout
 * Today:   host/src/reflex/reflex.ts
 * Spec:    docs/concepts/strategies.mdx
 * Status:  built, moving (fixes in 2.3)
 * Gap:      reads bars only when one closes, and only those since its cursor, not the last 300 every second
 */
export {};
