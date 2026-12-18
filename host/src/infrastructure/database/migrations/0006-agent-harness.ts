import type { Migration } from "./0001-core";

/**
 * Durable agent harness tables: operational checkpoints, idempotent submissions,
 * task state machines, journal-backed entry projections, operation receipts,
 * versioned preference docs, and immutable CAS draft revision chains.
 */
export const m0006AgentHarness: Migration = {
  id: "0006-agent-harness",
  sql: `
    CREATE TABLE agent_conversations (
      id                    TEXT PRIMARY KEY,
      conv_key              TEXT NOT NULL UNIQUE,
      workspace_id          TEXT NOT NULL,
      principal_id          TEXT NOT NULL,
      sector_id             INTEGER NOT NULL REFERENCES sectors (id),
      role                  TEXT NOT NULL CHECK (role IN ('studio', 'mission', 'sector')),
      target_id             TEXT NOT NULL,
      active_run_id         TEXT,
      context_head_entry_id INTEGER,
      draft_head_id         TEXT,
      stream_version        INTEGER NOT NULL DEFAULT 0,
      live_state_json       TEXT NOT NULL DEFAULT '{}',
      created_at            INTEGER NOT NULL,
      updated_at            INTEGER NOT NULL
    ) STRICT;

    CREATE INDEX agent_conversations_scope
      ON agent_conversations (sector_id, role, target_id);

    CREATE TABLE agent_submissions (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES agent_conversations (id),
      request_id      TEXT NOT NULL,
      payload_digest  TEXT NOT NULL,
      mode            TEXT NOT NULL CHECK (mode IN ('input', 'steer', 'followUp', 'continue')),
      payload_json    TEXT NOT NULL,
      order_seq       INTEGER NOT NULL,
      status          TEXT NOT NULL CHECK (status IN ('queued', 'placed', 'done', 'unanswered')),
      entry_id        INTEGER,
      answer_entry_id INTEGER,
      run_id          TEXT,
      failure_reason  TEXT,
      failure_detail  TEXT,
      on_abort        TEXT CHECK (on_abort IS NULL OR on_abort IN ('withdraw', 'keep')),
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL,
      UNIQUE (conversation_id, request_id)
    ) STRICT;

    CREATE INDEX agent_submissions_conv_order
      ON agent_submissions (conversation_id, order_seq);

    CREATE TABLE agent_tasks (
      id                      TEXT PRIMARY KEY,
      conversation_id         TEXT NOT NULL REFERENCES agent_conversations (id),
      run_id                  TEXT NOT NULL,
      kind                    TEXT NOT NULL CHECK (kind IN ('run', 'tool', 'compaction')),
      status                  TEXT NOT NULL CHECK (status IN ('pending', 'running', 'waiting', 'sleeping', 'cancelling', 'terminal')),
      epoch                   INTEGER NOT NULL DEFAULT 1,
      attempt                 INTEGER NOT NULL DEFAULT 0,
      restarts                INTEGER NOT NULL DEFAULT 0,
      turn_count              INTEGER NOT NULL DEFAULT 0,
      call_index              INTEGER NOT NULL DEFAULT 0,
      tool_call_id            TEXT,
      tool_name               TEXT,
      operation_id            TEXT,
      replay_policy           TEXT CHECK (replay_policy IS NULL OR replay_policy IN ('safe', 'unsafe')),
      expected_draft_revision TEXT,
      args_json               TEXT,
      checkpoint_json         TEXT,
      wake_at                 INTEGER,
      signal_keys_json        TEXT,
      signal_memos_json       TEXT,
      wake_reason_json        TEXT,
      receipt_json            TEXT,
      result_entry_id         INTEGER,
      abort_requested         INTEGER NOT NULL DEFAULT 0 CHECK (abort_requested IN (0, 1)),
      run_kind                TEXT NOT NULL CHECK (run_kind IN ('chat', 'draft', 'strategy_ask')),
      created_at              INTEGER NOT NULL,
      updated_at              INTEGER NOT NULL,
      UNIQUE (conversation_id, operation_id)
    ) STRICT;

    CREATE INDEX agent_tasks_live
      ON agent_tasks (status, wake_at)
      WHERE status != 'terminal';

    CREATE INDEX agent_tasks_run
      ON agent_tasks (run_id);

    CREATE TABLE agent_entries (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id    TEXT NOT NULL REFERENCES agent_conversations (id),
      seq                INTEGER NOT NULL,
      kind               TEXT NOT NULL CHECK (kind IN ('user', 'assistant', 'tool-call', 'tool-result', 'system', 'compaction', 'reset')),
      role               TEXT CHECK (role IS NULL OR role IN ('user', 'assistant', 'tool', 'system')),
      content_json       TEXT NOT NULL,
      journal_seq        INTEGER,
      system_fingerprint TEXT,
      tool_fingerprint   TEXT,
      head_entry_id      INTEGER,
      task_id            TEXT,
      run_id             TEXT,
      created_at         INTEGER NOT NULL,
      UNIQUE (conversation_id, seq)
    ) STRICT;

    CREATE INDEX agent_entries_conv_id
      ON agent_entries (conversation_id, id);

    CREATE TABLE agent_operation_receipts (
      conversation_id TEXT NOT NULL DEFAULT '',
      operation_id    TEXT NOT NULL,
      payload_digest  TEXT,
      result_json     TEXT NOT NULL,
      created_at      INTEGER NOT NULL,
      PRIMARY KEY (conversation_id, operation_id)
    ) STRICT;

    CREATE TABLE agent_docs (
      doc_key      TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      sector_id    INTEGER NOT NULL REFERENCES sectors (id),
      role         TEXT NOT NULL CHECK (role IN ('studio', 'mission', 'sector')),
      target_id    TEXT NOT NULL,
      version      INTEGER NOT NULL DEFAULT 1,
      updated_by   TEXT NOT NULL,
      provenance   TEXT NOT NULL,
      data_json    TEXT NOT NULL,
      updated_at   INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE agent_draft_revisions (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES agent_conversations (id),
      parent_id       TEXT REFERENCES agent_draft_revisions (id),
      operation_id    TEXT NOT NULL,
      source_group    TEXT,
      strategy_json   TEXT NOT NULL,
      check_json      TEXT,
      created_at      INTEGER NOT NULL,
      UNIQUE (conversation_id, operation_id)
    ) STRICT;

    CREATE INDEX agent_draft_revisions_conv
      ON agent_draft_revisions (conversation_id, created_at);
  `,
  verify(db) {
    db.query("SELECT 1 FROM agent_conversations LIMIT 1").all();
    db.query("SELECT 1 FROM agent_submissions LIMIT 1").all();
    db.query("SELECT 1 FROM agent_tasks LIMIT 1").all();
    db.query("SELECT 1 FROM agent_entries LIMIT 1").all();
    db.query("SELECT 1 FROM agent_operation_receipts LIMIT 1").all();
    db.query("SELECT 1 FROM agent_docs LIMIT 1").all();
    db.query("SELECT 1 FROM agent_draft_revisions LIMIT 1").all();
  },
};
