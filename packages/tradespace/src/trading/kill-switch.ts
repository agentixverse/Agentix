/**
 * Every reason to stop, by scope and level, and who may lift it. Asked by the door and every sender.
 *
 * Owns:    kill, kill.lifted, kills (the current set)
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/trading/kills.ts
 * Spec:    docs/reference/laws/kill-switch.mdx
 * Spec:    context/architecture/design-review.md (2.3: current state from history)
 * Status:  built (1.1): the registry, three levels, six scopes, the door's one question; reasons arrive with the steps that raise them
 * Gap:     the standing set is recomputed from every kill the sector ever had, on each question. The current set becomes a projection table, written in the same transaction as its entry and rebuildable from the journal; a test rebuilds it and compares
 */
export {};
