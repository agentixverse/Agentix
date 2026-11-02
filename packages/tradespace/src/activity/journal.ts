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
 * Spec:    context/architecture/design-review.md (2.9: journal entries over years)
 * Status:  built, moving
 * Gap:     entries outlive their code: a type's shape only grows, with new fields optional, so old entries always parse; a real break gets a new type name, such as fill.v2
 */
export {};
