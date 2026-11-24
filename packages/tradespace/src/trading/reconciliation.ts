/**
 * Matches Agentix's record against a venue's statement: exact matches post, timing differences wait, the rest goes to suspense.
 *
 * Owns:    issues, adjustments, the issue machine, the adjustment machine
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/reflex/reconcile.ts (the code half)
 * Today:   host-old/src/reflex/adjustments.ts (issues, adjusting entries, dust, fill review, the day's close)
 * Today:   the issue an expectation's miss opens, in host-old/src/trading/expectations.ts (it writes the row itself, to avoid an import cycle)
 * Was:     services/trading/reconciliation-service.ts
 * Spec:    docs/reference/laws/reconciliation.mdx#the-process
 * Status:  built, moving
 */
export {};
