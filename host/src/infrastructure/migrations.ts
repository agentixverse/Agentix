import type { Database } from "bun:sqlite";

export type Migration = {
  id: string;
  sql: string;
  /** Throws if the migration didn't do what it says. Runs inside its transaction. */
  verify(db: Database): void;
};

function hasColumns(db: Database, table: string, columns: string[]) {
  const found = db.query(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[];
  for (const c of columns) {
    if (!found.some((f) => f.name === c)) throw new Error(`${table}.${c} is missing`);
  }
}

// Append only. Once a migration has run anywhere its text can't change, and boot enforces that.
export const MIGRATIONS: Migration[] = [
  {
    id: "0001-boots",
    sql: `
      CREATE TABLE boots (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        state      TEXT NOT NULL CHECK (state IN ('down', 'recovering', 'open', 'draining')),
        pid        INTEGER NOT NULL,
        started_at INTEGER NOT NULL,
        opened_at  INTEGER,
        down_at    INTEGER,
        ended      TEXT CHECK (ended IN ('clean', 'crash', 'failed')),
        reason     TEXT
      ) STRICT;
    `,
    verify: (db) =>
      hasColumns(db, "boots", ["state", "pid", "started_at", "opened_at", "down_at", "ended", "reason"]),
  },
];
