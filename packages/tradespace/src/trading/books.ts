/**
 * The books: every orb's accounts in double entry. An entry's legs cancel out coin by coin, with a trading account per coin; postings are never changed. Positions and balances are read from here.
 *
 * Owns:    postings
 * Offers:  post, fillLegs, balanceOf, balancesOf, Unbalanced
 * Asks:    —
 * Today:   host-old/src/trading/books.ts
 * Spec:    docs/threads/reconciliation.mdx#double-entry
 * Spec:    docs/concepts/sector.mdx#rules
 * Status:  built (1.2): fills post; positions and reconciliation read from here
 * Gap:     pnl, external, platform and suspense have no entries yet: realized P&L is the thread's own number, and suspense arrives with reconciliation (2.2)
 */
export {};
