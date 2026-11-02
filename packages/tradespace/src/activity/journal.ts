/**
 * The record: typed, append-only, with its sequence. Each owner registers its own entry types.
 *
 * Owns:    journal
 * Offers:  append, read, register(type, schema)
 * Asks:    —
 * Today:   host-old/src/trading/journal.ts
 * Was:     types/journal.ts
 * Was:     services/trading/trade-action-service.ts (journal)
 * Spec:    docs/concepts/sector.mdx#a-journal-entry
 * Status:  built, moving
 */
export {};
