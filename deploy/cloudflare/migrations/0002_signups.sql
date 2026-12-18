-- Permanent append-only signup/lead log preserved across 3-day Tradespace expirations.
-- `email` is intentionally non-unique so a user opening multiple Tradespaces (across
-- browsers/devices or after expiry) is recorded without conflict.
CREATE TABLE IF NOT EXISTS signups(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  workspace_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_signups_email ON signups(email);
CREATE INDEX IF NOT EXISTS idx_signups_created_at ON signups(created_at);

INSERT OR IGNORE INTO signups(email, workspace_id, created_at)
SELECT LOWER(TRIM(email)), id, created_at FROM workspaces;
