-- M1 lifecycle fencing & build tracking for workspaces.
-- Monotone epoch + lease/op ownership prevent stale isolates or crons from overwriting newer state.
ALTER TABLE workspaces ADD COLUMN epoch INTEGER NOT NULL DEFAULT 1;
ALTER TABLE workspaces ADD COLUMN op_id TEXT;
ALTER TABLE workspaces ADD COLUMN lease_until INTEGER;
ALTER TABLE workspaces ADD COLUMN desired_build TEXT;
ALTER TABLE workspaces ADD COLUMN actual_build TEXT;
ALTER TABLE workspaces ADD COLUMN cleanup_state TEXT;

CREATE INDEX IF NOT EXISTS ix_workspaces_lease ON workspaces(lease_until);
