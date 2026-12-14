import type { Migration } from "./0001-core";

export const m0004Strategy: Migration = {
  id: "0004-strategy",
  sql: `
    CREATE TABLE templates (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      command_id   TEXT NOT NULL UNIQUE,
      command_hash TEXT NOT NULL,
      name         TEXT NOT NULL,
      created_at   INTEGER NOT NULL,
      deleted_at   INTEGER
    ) STRICT;

    CREATE TABLE template_versions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      template_id INTEGER NOT NULL REFERENCES templates (id),
      hash        TEXT NOT NULL,
      file        TEXT,
      created_at  INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE deployments (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      sector_id         INTEGER NOT NULL REFERENCES sectors (id),
      version_id        INTEGER NOT NULL REFERENCES template_versions (id),
      trade             TEXT,
      interval          TEXT,
      state             TEXT NOT NULL CHECK (state IN ('fitting', 'awaiting_approval', 'deployed', 'paused', 'winding_down', 'stopped')),
      sources           TEXT NOT NULL DEFAULT '{}',
      fitted            TEXT,
      file              TEXT,
      save              TEXT,
      surface           TEXT,
      surface_hash      TEXT,
      command_id        TEXT NOT NULL UNIQUE,
      command_hash      TEXT NOT NULL,
      created_at        INTEGER NOT NULL,
      last_bar          INTEGER,
      upgrade_version   TEXT,
      upgrade_hash      TEXT,
      explore           TEXT,
      approved_wiring   TEXT,
      approved_hash     TEXT,
      upgrade_base_hash TEXT
    ) STRICT;

    CREATE TABLE deployment_bindings (
      deployment_id INTEGER NOT NULL REFERENCES deployments (id),
      handle        TEXT NOT NULL,
      instance_id   INTEGER NOT NULL REFERENCES instances (id),
      stopped_at    INTEGER,
      PRIMARY KEY (deployment_id, handle)
    ) STRICT;

    CREATE TABLE tests (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      version_id   INTEGER NOT NULL REFERENCES template_versions (id),
      setup        TEXT NOT NULL,
      state        TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
      report       TEXT,
      reason       TEXT,
      command_id   TEXT NOT NULL UNIQUE,
      command_hash TEXT NOT NULL,
      created_at   INTEGER NOT NULL
    ) STRICT;
  `,
  verify(db) {
    db.query("SELECT 1 FROM templates LIMIT 1").all();
    db.query("SELECT 1 FROM deployments LIMIT 1").all();
    db.query("SELECT 1 FROM tests LIMIT 1").all();
  },
};
