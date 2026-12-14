import type { Migration } from "./0001-core";

export const m0003Trading: Migration = {
  id: "0003-trading",
  sql: `
    CREATE TABLE missions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      sector_id     INTEGER NOT NULL REFERENCES sectors (id),
      deployment_id INTEGER,
      version_id    INTEGER,
      started_by    TEXT NOT NULL,
      state         TEXT NOT NULL CHECK (state IN ('exploring', 'live', 'closing', 'closed')),
      command_id    TEXT NOT NULL UNIQUE,
      command_hash  TEXT NOT NULL,
      approval_hash TEXT,
      created_at    INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE actions (
      id            TEXT PRIMARY KEY,
      sector_id     INTEGER NOT NULL REFERENCES sectors (id),
      orb_id        INTEGER NOT NULL REFERENCES orbs (id),
      mission_id    INTEGER REFERENCES missions (id),
      thread_id     INTEGER NOT NULL REFERENCES instances (id),
      kind          TEXT NOT NULL,
      target_id     TEXT REFERENCES actions (id),
      trade         TEXT,
      usd           REAL NOT NULL DEFAULT 0,
      trade_id      TEXT NOT NULL,
      state         TEXT NOT NULL CHECK (state IN ('requested', 'sent', 'unknown', 'resting', 'done', 'failed')),
      started_by    TEXT NOT NULL,
      mismatches    INTEGER NOT NULL DEFAULT 0,
      reason        TEXT,
      created_at    INTEGER NOT NULL,
      ask_id        TEXT,
      ask_to        TEXT,
      ask_sell      TEXT,
      ask_stop      TEXT,
      decided_price TEXT,
      expect        TEXT,
      ask_block     TEXT,
      resting_at    INTEGER,
      limits        TEXT
    ) STRICT;

    CREATE UNIQUE INDEX actions_by_ask ON actions (mission_id, ask_id, trade_id) WHERE ask_id IS NOT NULL AND kind != 'cancel';
    CREATE INDEX actions_by_mission ON actions (mission_id);
    CREATE INDEX actions_by_state ON actions (state);

    CREATE TABLE journal (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      sector_id     INTEGER NOT NULL REFERENCES sectors (id),
      seq           INTEGER NOT NULL,
      type          TEXT NOT NULL,
      at            INTEGER NOT NULL,
      visible_at    INTEGER NOT NULL,
      by_kind       TEXT NOT NULL,
      by_id         TEXT,
      cause         TEXT,
      content       TEXT NOT NULL,
      mission_id    INTEGER REFERENCES missions (id),
      deployment_id INTEGER,
      UNIQUE (sector_id, seq)
    ) STRICT;

    CREATE INDEX journal_by_deployment ON journal (sector_id, deployment_id, seq);
    CREATE INDEX journal_by_mission ON journal (sector_id, mission_id, seq);
    CREATE INDEX journal_by_type ON journal (type);
    CREATE INDEX journal_cause ON journal (cause);

    CREATE TABLE postings (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      sector_id INTEGER NOT NULL REFERENCES sectors (id),
      orb_id    INTEGER NOT NULL REFERENCES orbs (id),
      seq       INTEGER NOT NULL,
      entry     TEXT NOT NULL,
      account   TEXT NOT NULL,
      asset     TEXT NOT NULL,
      decimals  INTEGER NOT NULL,
      amount    TEXT NOT NULL CHECK (amount GLOB '[0-9]*' OR amount GLOB '-[0-9]*')
    ) STRICT;

    CREATE INDEX postings_account ON postings (account);
    CREATE INDEX postings_orb ON postings (orb_id, seq);
  `,
  verify(db) {
    db.query("SELECT 1 FROM journal LIMIT 1").all();
    db.query("SELECT 1 FROM actions LIMIT 1").all();
  },
};
