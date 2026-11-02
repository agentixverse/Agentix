/**
 * What stays in host as the process's own: config, the database (open, WAL, the migration runner over every package's migrations), the data-folder lock, the API token, the job queue (bunqueue, always durable).
 *
 * Owns:    boots, schema_migrations, jobs.db
 * Today:   host/src/infrastructure/*: config, database, lock, token, queue, migrations
 * Status:  built, staying (migrations.ts splits into each owner's own)
 */
export {};
