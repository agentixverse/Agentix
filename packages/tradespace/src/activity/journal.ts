/**
 * The record: typed, append-only, per sector, with its sequence. Each office registers its own entry types; one shape per type.
 *
 * Owns:    journal
 * Offers:  append, read, register(type, schema)
 * Asks:    —
 * Today:   host/src/trading/journal.ts
 * Spec:    —
 * Status:  built, moving
 * Note:    20 entry types are filed from 7 files today; each moves to its owner's registration
 * Gap:     the journal is per sector, but trusting a release, your price source or a tradespace-wide policy belong to no sector. It needs a tradespace-level record beside the sectors'
 * Gap:      entries outlive their code: a type's shape only grows, with new fields optional; a real break gets a new type name
 */
export {};
