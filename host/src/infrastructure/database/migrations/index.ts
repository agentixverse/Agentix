/**
 * Runs every migration in order at boot, each in its own transaction with its verify(); a migration already run is never edited, and its checksum is checked at every boot.
 *
 * Owns:    schema_migrations
 * Offers:  migrate, assertChecksMatch, Migration
 * Asks:    —
 * Today:   host-old/src/infrastructure/database.ts (migrate, assertChecksMatch)
 * Today:   host-old/src/infrastructure/migrations.ts (the Migration type and hasColumns)
 * Was:     infrastructure/database/migrations/index.ts
 * Was:     infrastructure/database/schema.ts
 * Spec:    docs/reference/laws/schema.mdx
 * Status:  built, moving
 * Note:    one database, agentix.db: tables reference across packages both ways (threads → thread_registry, thread_storage → orbs, managers → missions), so no package's tables can be created on their own
 * Note:    one file per step, as the old migrations/ folder had, so the list never becomes one file thousands of lines long
 * Note:    memory.db (Mastra's notes) and jobs.db (the queue) are separate files, each schema owned by its library
 */
export {};
