/**
 * Every reason to stop, by scope and level, and who may lift it. Asked by the door and every sender.
 *
 * Owns:    halt, halt.lifted, force_exit, kills (the current set)
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/trading/halts.ts
 * Spec:    docs/threads/kill-switch.mdx
 * Spec:    context/architecture/design-review.md (2.3: current state from history)
 * Status:  part built (1.1)
 * Gap:     halts are recomputed from every halt the sector ever had, at 18 call sites. The current set becomes a projection table, written in the same transaction as its entry and rebuildable from the journal; a test rebuilds it and compares
 */
export {};
