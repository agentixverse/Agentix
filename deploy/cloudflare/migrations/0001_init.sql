CREATE TABLE IF NOT EXISTS workspaces(
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  public_key_jwk TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'awake',
  runtime_state TEXT NOT NULL,
  host_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL,
  started_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS challenges(
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  nonce TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_workspaces_expires ON workspaces(expires_at);
CREATE INDEX IF NOT EXISTS ix_workspaces_pubkey ON workspaces(public_key_jwk);
CREATE INDEX IF NOT EXISTS ix_workspaces_state ON workspaces(state);
CREATE INDEX IF NOT EXISTS ix_challenges_ws ON challenges(workspace_id);
CREATE INDEX IF NOT EXISTS ix_sessions_ws ON sessions(workspace_id);
