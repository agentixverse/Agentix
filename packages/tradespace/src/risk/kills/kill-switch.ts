/**
 * One feature for every reason to stop: scope, level (hold, flatten, freeze), reason, lifter. Read from the journal; asked by the door, the wallet and every sender.
 *
 * Owns:    halt, halt.lifted, force_exit (becoming kill.raised, kill.lifted)
 * Offers:  —
 * Asks:    —
 * Today:   host/src/trading/halts.ts (nine halt keys)
 * Spec:    docs/threads/kill-switch.mdx
 * Status:  part built (1.1)
 * Gap:      halts are recomputed from every halt the sector ever had, at 18 call sites. The current set becomes a projection table, written with its entry and rebuildable from the journal
 */
export {};
