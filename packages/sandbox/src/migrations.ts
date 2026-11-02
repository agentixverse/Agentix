/**
 * sandbox's own tables and their migrations, in order: thread_registry, thread_storage, tape.
 *
 * Owns:    the schema of every table sandbox owns
 * Offers:  migrations (host runs them in order with everyone else's)
 * Today:   host/src/infrastructure/migrations.ts: one 308-line list holding every package's tables
 * Status:  to split
 */
export {};
