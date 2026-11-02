/**
 * Matches the books against a venue's statement at one moment: exact matches post, timing differences wait, the rest goes to suspense and is filed as a break.
 *
 * Owns:    reconcile.baseline, reconcile.unexplained (becoming breaks)
 * Offers:  —
 * Asks:    sandbox reads, positions/ledger
 * Today:   host/src/reflex/reconcile.ts (balances only)
 * Spec:    docs/threads/reconciliation.mdx#the-process
 * Status:  part built (2.2)
 * Gap:      runs after fills and on a slow schedule, never every second: venues limit requests
 */
export {};
