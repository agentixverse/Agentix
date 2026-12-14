import type { Migration } from "./0001-core";

export const m0002Threads: Migration = {
  id: "0002-threads",
  sql: `
    CREATE TABLE thread_registry (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      hash       TEXT NOT NULL UNIQUE,
      name       TEXT NOT NULL,
      version    TEXT NOT NULL,
      manifest   TEXT NOT NULL,
      scan       TEXT,
      trusted_by TEXT CHECK (trusted_by IN ('bundled', 'user')),
      state      TEXT NOT NULL CHECK (state IN ('found', 'scanned', 'trusted', 'installed', 'declined', 'superseded', 'revoking', 'revoked')),
      found_at   INTEGER NOT NULL
    ) STRICT;

    CREATE UNIQUE INDEX one_installed_release ON thread_registry (name) WHERE state = 'installed';

    CREATE TABLE sector_threads (
      sector_id    INTEGER NOT NULL REFERENCES sectors (id),
      name         TEXT NOT NULL,
      installed_at INTEGER NOT NULL,
      state        TEXT NOT NULL CHECK (state IN ('installed', 'uninstalled')),
      UNIQUE (sector_id, name)
    ) STRICT;

    CREATE TABLE instances (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      sector_id    INTEGER NOT NULL REFERENCES sectors (id),
      thread       TEXT NOT NULL,
      release_hash TEXT NOT NULL REFERENCES thread_registry (hash),
      state        TEXT NOT NULL CHECK (state IN ('attached', 'detached')),
      created_at   INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE instance_storage (
      instance_id INTEGER NOT NULL REFERENCES instances (id),
      kind        TEXT NOT NULL DEFAULT 'thread' CHECK (kind IN ('thread', 'paper')),
      data        TEXT NOT NULL,
      version     INTEGER NOT NULL DEFAULT 1,
      updated_at  INTEGER NOT NULL,
      PRIMARY KEY (instance_id, kind)
    ) STRICT;

    CREATE TABLE instance_secrets (
      instance_id INTEGER NOT NULL REFERENCES instances (id),
      name        TEXT NOT NULL,
      value       BLOB NOT NULL,
      size        INTEGER NOT NULL,
      legacy_aad  TEXT,
      updated_at  INTEGER NOT NULL,
      PRIMARY KEY (instance_id, name)
    ) STRICT;

    CREATE TABLE thread_store (
      thread     TEXT NOT NULL,
      key        TEXT NOT NULL,
      value      TEXT NOT NULL,
      size       INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      version    INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (thread, key)
    ) STRICT;

    CREATE TABLE orbs (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      sector_id      INTEGER NOT NULL REFERENCES sectors (id),
      command_id     TEXT NOT NULL UNIQUE,
      command_hash   TEXT NOT NULL DEFAULT '',
      network        TEXT NOT NULL,
      name           TEXT NOT NULL,
      context        TEXT NOT NULL DEFAULT '',
      address        TEXT,
      last_error     TEXT,
      state          TEXT NOT NULL CHECK (state IN ('created', 'connected', 'archived')),
      policy         TEXT NOT NULL DEFAULT '{}',
      paper          TEXT,
      statement_next TEXT,
      outside_care   TEXT,
      instance_id    INTEGER REFERENCES instances (id),
      created_at     INTEGER NOT NULL
    ) STRICT;
  `,
  verify(db) {
    db.query("SELECT 1 FROM thread_registry LIMIT 1").all();
    db.query("SELECT 1 FROM orbs LIMIT 1").all();
  },
};
