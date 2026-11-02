/**
 * A state machine as a table of moves, and move(): the one way a stored state changes, refusing a move the table doesn't list or a row that changed under it.
 *
 * Owns:    —
 * Offers:  machine, move, IllegalMove, StaleMove
 * Asks:    —
 * Today:   host-old/src/lifecycle/machine.ts
 * Spec:    docs/project/state-machine.mdx
 * Status:  built, moving
 * Note:    each owner defines its own machines beside it; host collects them for the boot check
 */
export {};
