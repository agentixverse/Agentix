import type { Database } from "bun:sqlite";

export type Migration = {
  id: string;
  sql: string;
  verify: (db: Database) => void;
};

export const m0001Core: Migration = {
  id: "0001-core",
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

    CREATE TABLE users (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at   INTEGER NOT NULL,
      price_source TEXT
    ) STRICT;

    CREATE TABLE sectors (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id      INTEGER NOT NULL REFERENCES users (id),
      command_id   TEXT NOT NULL UNIQUE,
      command_hash TEXT NOT NULL DEFAULT '',
      name         TEXT NOT NULL,
      mode         TEXT NOT NULL CHECK (mode IN ('paper', 'live')),
      state        TEXT NOT NULL CHECK (state IN ('active', 'archived')),
      policy       TEXT NOT NULL DEFAULT '{}',
      created_at   INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE tradespace_policy (
      id     INTEGER PRIMARY KEY CHECK (id = 1),
      policy TEXT NOT NULL DEFAULT '{}'
    ) STRICT;
  `,
  verify(db) {
    db.query("SELECT 1 FROM boots LIMIT 1").all();
    db.query("SELECT 1 FROM sectors LIMIT 1").all();
  },
};
