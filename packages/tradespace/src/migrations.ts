/**
 * tradespace's tables and their migrations, each declared by the module that owns it and run in order: activity, register, books, risk, execution, desk.
 *
 * Owns:    the schema of every table tradespace owns
 * Offers:  migrations
 * Today:   host/src/infrastructure/migrations.ts
 * Status:  to split
 * Note:    a migration already run is never edited; its checksum is checked at boot
 */
export {};
