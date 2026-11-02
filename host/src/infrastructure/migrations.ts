/**
 * One database, agentix.db, and one ordered list of every table's migrations: tables reference across packages both ways (threads → thread_registry, thread_storage → orbs, managers → missions), so no package's tables can be created on their own. Each step names the table's owner; one already run is never edited.
 *
 * Owns:    schema_migrations
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/infrastructure/migrations.ts
 * Was:     infrastructure/database/migrations/index.ts
 * Was:     infrastructure/database/schema.ts
 * Spec:    docs/project/schema.mdx
 * Status:  built, staying
 * Note:    memory.db (Mastra's notes) and jobs.db (the queue) are separate files, each schema owned by its library
 */
export {};
