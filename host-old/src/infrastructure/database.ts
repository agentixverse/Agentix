import { Database } from "bun:sqlite";
import { STORED } from "../lifecycle/machines";
import { MIGRATIONS, type Migration } from "./migrations";

export function openDatabase(path: string): Database {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA synchronous = FULL"); // this file will hold money facts; a commit means on disk
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA busy_timeout = 5000");
  return db;
}

const hashOf = (sql: string) => new Bun.CryptoHasher("sha256").update(sql).digest("hex");

/**
 * Brings the schema to head, one transaction per migration, so a kill mid-way leaves the last
 * finished one. Every failure stops the boot: the old app swallowed these and ran on a
 * half-built schema.
 */
export function migrate(db: Database, migrations: Migration[] = MIGRATIONS): string[] {
  db.run(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY, hash TEXT NOT NULL, applied_at INTEGER NOT NULL
  ) STRICT`);

  const applied = db.query("SELECT id, hash FROM schema_migrations ORDER BY id").all() as {
    id: string;
    hash: string;
  }[];
  applied.forEach((row, i) => {
    const known = migrations[i];
    if (!known || known.id !== row.id) {
      throw new Error(`the database has migration ${row.id}, which this code doesn't know`);
    }
    if (hashOf(known.sql) !== row.hash) {
      throw new Error(`migration ${row.id} was edited after it ran; add a new one instead`);
    }
  });

  const ran: string[] = [];
  for (const m of migrations.slice(applied.length)) {
    db.transaction(() => {
      m.requires?.(db);
      db.run(m.sql);
      m.verify(db);
      db.query("INSERT INTO schema_migrations (id, hash, applied_at) VALUES (?, ?, ?)").run(
        m.id,
        hashOf(m.sql),
        Date.now()
      );
    })();
    ran.push(m.id);
  }
  return ran;
}

/** The PAUSED bug, made impossible: code and database must agree on every state. */
export function assertChecksMatch(
  db: Database,
  stored: readonly { machine: { name: string; states: readonly string[] }; table: string; column: string }[] = STORED
): void {
  for (const { machine, table, column } of stored) {
    const row = db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as
      | { sql: string }
      | null;
    if (!row) throw new Error(`table ${table} is missing`);
    const found = row.sql.match(new RegExp(`CHECK \\(${column} IN \\(([^)]*)\\)\\)`))?.[1];
    const states = found?.split(",").map((s) => s.trim().replaceAll("'", "")).sort();
    const want = [...machine.states].sort();
    if (states?.join() !== want.join()) {
      throw new Error(
        `${table}.${column} allows [${states ?? "anything"}] but the ${machine.name} machine has [${want}]`
      );
    }
  }
}
