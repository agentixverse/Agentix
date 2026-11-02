/**
 * tradespace's tables and their migrations, each declared by the module that owns it and run in order, lowest first: activity, then accounts, sectors, orbs and threads, then trading, then strategy and agents.
 *
 * Owns:    the schema of every table tradespace owns
 * Offers:  migrations
 * Today:   host/src/infrastructure/migrations.ts
 * Status:  to split
 * Note:    a migration already run is never edited; its checksum is checked at boot
 */
export {};
