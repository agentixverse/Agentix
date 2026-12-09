/**
 * SQLite persistence adapter for the Bun/VPS demo provisioner.
 *
 * Owns: workspaces, challenges, sessions
 */
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  ChallengeRecord,
  SessionRecord,
  WorkspaceRecord,
  WorkspaceRuntimePatch,
  WorkspaceState,
  WorkspaceStore,
} from "../../core/ports";

interface DbWorkspaceRow {
  id: string;
  email: string;
  public_key_jwk: string;
  state: string;
  runtime_state: string;
  host_token: string;
  created_at: number;
  expires_at: number;
  last_active_at: number;
  started_at: number;
}

interface DbChallengeRow {
  id: string;
  workspace_id: string;
  nonce: Uint8Array;
  created_at: number;
  used: number;
}

interface JoinedSessionWorkspaceRow {
  s_token_hash: string;
  s_workspace_id: string;
  s_created_at: number;
  s_expires_at: number;
  w_id: string;
  w_email: string;
  w_public_key_jwk: string;
  w_state: string;
  w_runtime_state: string;
  w_host_token: string;
  w_created_at: number;
  w_expires_at: number;
  w_last_active_at: number;
  w_started_at: number;
}

function parseWorkspaceState(value: string): WorkspaceState {
  switch (value) {
    case "awake":
    case "asleep":
    case "waking":
      return value;
    default:
      return "asleep";
  }
}

function toWorkspaceRecord(row: DbWorkspaceRow): WorkspaceRecord {
  return {
    id: row.id,
    email: row.email,
    publicKeyJwk: row.public_key_jwk,
    state: parseWorkspaceState(row.state),
    runtimeState: row.runtime_state,
    hostToken: row.host_token,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastActiveAt: row.last_active_at,
    startedAt: row.started_at,
  };
}

export class SqliteWorkspaceStore implements WorkspaceStore {
  readonly db: Database;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    if (dbPath !== ":memory:") {
      try {
        chmodSync(dbPath, 0o600);
      } catch {
        // Ignore on filesystems that don't support chmod.
      }
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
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
        nonce BLOB NOT NULL,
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
    `);
  }

  async insertWorkspace(row: WorkspaceRecord): Promise<void> {
    this.db
      .query(
        `INSERT INTO workspaces(id, email, public_key_jwk, state, runtime_state, host_token, created_at, expires_at, last_active_at, started_at)
         VALUES ($id, $email, $public_key_jwk, $state, $runtime_state, $host_token, $created_at, $expires_at, $last_active_at, $started_at)`,
      )
      .run({
        $id: row.id,
        $email: row.email,
        $public_key_jwk: row.publicKeyJwk,
        $state: row.state,
        $runtime_state: row.runtimeState,
        $host_token: row.hostToken,
        $created_at: row.createdAt,
        $expires_at: row.expiresAt,
        $last_active_at: row.lastActiveAt,
        $started_at: row.startedAt,
      });
  }

  async findActiveWorkspaceByPublicKey(
    canonicalJwk: string,
    now: number,
  ): Promise<WorkspaceRecord | null> {
    const row = this.db
      .query<DbWorkspaceRow, { $pubkey: string; $now: number }>(
        `SELECT * FROM workspaces
         WHERE public_key_jwk = $pubkey AND expires_at > $now
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get({ $pubkey: canonicalJwk, $now: now });
    return row ? toWorkspaceRecord(row) : null;
  }

  async getWorkspaceById(id: string): Promise<WorkspaceRecord | null> {
    const row = this.db
      .query<DbWorkspaceRow, { $id: string }>(`SELECT * FROM workspaces WHERE id = $id`)
      .get({ $id: id });
    return row ? toWorkspaceRecord(row) : null;
  }

  async countActiveWorkspaces(now: number): Promise<number> {
    const row = this.db
      .query<{ cnt: number }, { $now: number }>(
        `SELECT COUNT(*) AS cnt FROM workspaces WHERE expires_at > $now`,
      )
      .get({ $now: now });
    return row?.cnt ?? 0;
  }

  async listActiveWorkspaces(now: number): Promise<WorkspaceRecord[]> {
    return this.db
      .query<DbWorkspaceRow, { $now: number }>(
        `SELECT * FROM workspaces WHERE expires_at > $now ORDER BY created_at ASC`,
      )
      .all({ $now: now })
      .map(toWorkspaceRecord);
  }

  async listExpiredWorkspaces(now: number): Promise<WorkspaceRecord[]> {
    return this.db
      .query<DbWorkspaceRow, { $now: number }>(
        `SELECT * FROM workspaces WHERE expires_at <= $now`,
      )
      .all({ $now: now })
      .map(toWorkspaceRecord);
  }

  async transitionWorkspaceState(
    id: string,
    from: readonly WorkspaceState[],
    to: WorkspaceState,
    patch?: WorkspaceRuntimePatch,
  ): Promise<boolean> {
    if (from.length === 0) return false;
    const setClauses = ["state = $to"];
    const params: Record<string, string | number> = { $id: id, $to: to };

    if (patch?.runtimeState !== undefined) {
      setClauses.push("runtime_state = $runtime_state");
      params.$runtime_state = patch.runtimeState;
    }
    if (patch?.hostToken !== undefined) {
      setClauses.push("host_token = $host_token");
      params.$host_token = patch.hostToken;
    }
    if (patch?.startedAt !== undefined) {
      setClauses.push("started_at = $started_at");
      params.$started_at = patch.startedAt;
    }
    if (patch?.lastActiveAt !== undefined) {
      setClauses.push("last_active_at = $last_active_at");
      params.$last_active_at = patch.lastActiveAt;
    }

    const fromPlaceholders = from.map((s, i) => {
      const key = `$from_${i}`;
      params[key] = s;
      return key;
    });

    const res = this.db
      .query(
        `UPDATE workspaces SET ${setClauses.join(", ")} WHERE id = $id AND state IN (${fromPlaceholders.join(", ")})`,
      )
      .run(params);
    return res.changes > 0;
  }

  async updateWorkspaceRuntime(id: string, patch: WorkspaceRuntimePatch): Promise<void> {
    const setClauses: string[] = [];
    const params: Record<string, string | number> = { $id: id };

    if (patch.runtimeState !== undefined) {
      setClauses.push("runtime_state = $runtime_state");
      params.$runtime_state = patch.runtimeState;
    }
    if (patch.hostToken !== undefined) {
      setClauses.push("host_token = $host_token");
      params.$host_token = patch.hostToken;
    }
    if (patch.startedAt !== undefined) {
      setClauses.push("started_at = $started_at");
      params.$started_at = patch.startedAt;
    }
    if (patch.lastActiveAt !== undefined) {
      setClauses.push("last_active_at = $last_active_at");
      params.$last_active_at = patch.lastActiveAt;
    }
    if (setClauses.length === 0) return;

    this.db
      .query(`UPDATE workspaces SET ${setClauses.join(", ")} WHERE id = $id`)
      .run(params);
  }

  async touchWorkspaceActivity(id: string, now: number): Promise<void> {
    this.db
      .query(`UPDATE workspaces SET last_active_at = $now WHERE id = $id`)
      .run({ $now: now, $id: id });
  }

  async deleteWorkspace(id: string): Promise<void> {
    this.db.query(`DELETE FROM sessions WHERE workspace_id = $id`).run({ $id: id });
    this.db.query(`DELETE FROM challenges WHERE workspace_id = $id`).run({ $id: id });
    this.db.query(`DELETE FROM workspaces WHERE id = $id`).run({ $id: id });
  }

  async insertChallenge(row: ChallengeRecord): Promise<void> {
    this.db
      .query(
        `INSERT INTO challenges(id, workspace_id, nonce, created_at, used)
         VALUES ($id, $workspace_id, $nonce, $created_at, $used)`,
      )
      .run({
        $id: row.id,
        $workspace_id: row.workspaceId,
        $nonce: row.nonce,
        $created_at: row.createdAt,
        $used: row.used ? 1 : 0,
      });
  }

  async getChallengeById(id: string): Promise<ChallengeRecord | null> {
    const row = this.db
      .query<DbChallengeRow, { $id: string }>(`SELECT * FROM challenges WHERE id = $id`)
      .get({ $id: id });
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      nonce: row.nonce instanceof Uint8Array ? row.nonce : new Uint8Array(row.nonce),
      createdAt: row.created_at,
      used: row.used !== 0,
    };
  }

  async markChallengeUsed(id: string): Promise<boolean> {
    const res = this.db
      .query(`UPDATE challenges SET used = 1 WHERE id = $id AND used = 0`)
      .run({ $id: id });
    return res.changes > 0;
  }

  async deleteExpiredChallenges(cutoffMs: number): Promise<void> {
    this.db
      .query(`DELETE FROM challenges WHERE created_at < $cutoff OR used = 1`)
      .run({ $cutoff: cutoffMs });
  }

  async insertSession(row: SessionRecord): Promise<void> {
    this.db
      .query(
        `INSERT INTO sessions(token_hash, workspace_id, created_at, expires_at)
         VALUES ($token_hash, $workspace_id, $created_at, $expires_at)`,
      )
      .run({
        $token_hash: row.tokenHash,
        $workspace_id: row.workspaceId,
        $created_at: row.createdAt,
        $expires_at: row.expiresAt,
      });
  }

  async getActiveSessionWithWorkspace(
    tokenHash: string,
    now: number,
  ): Promise<{ session: SessionRecord; workspace: WorkspaceRecord } | null> {
    const row = this.db
      .query<JoinedSessionWorkspaceRow, { $token_hash: string; $now: number }>(
        `SELECT
           s.token_hash AS s_token_hash,
           s.workspace_id AS s_workspace_id,
           s.created_at AS s_created_at,
           s.expires_at AS s_expires_at,
           w.id AS w_id,
           w.email AS w_email,
           w.public_key_jwk AS w_public_key_jwk,
           w.state AS w_state,
           w.runtime_state AS w_runtime_state,
           w.host_token AS w_host_token,
           w.created_at AS w_created_at,
           w.expires_at AS w_expires_at,
           w.last_active_at AS w_last_active_at,
           w.started_at AS w_started_at
         FROM sessions s
         JOIN workspaces w ON w.id = s.workspace_id
         WHERE s.token_hash = $token_hash
           AND s.expires_at > $now
           AND w.expires_at > $now`,
      )
      .get({ $token_hash: tokenHash, $now: now });

    if (!row) return null;
    return {
      session: {
        tokenHash: row.s_token_hash,
        workspaceId: row.s_workspace_id,
        createdAt: row.s_created_at,
        expiresAt: row.s_expires_at,
      },
      workspace: {
        id: row.w_id,
        email: row.w_email,
        publicKeyJwk: row.w_public_key_jwk,
        state: parseWorkspaceState(row.w_state),
        runtimeState: row.w_runtime_state,
        hostToken: row.w_host_token,
        createdAt: row.w_created_at,
        expiresAt: row.w_expires_at,
        lastActiveAt: row.w_last_active_at,
        startedAt: row.w_started_at,
      },
    };
  }

  async deleteExpiredSessions(now: number): Promise<void> {
    this.db
      .query(`DELETE FROM sessions WHERE expires_at <= $now`)
      .run({ $now: now });
  }

  close(): void {
    this.db.close();
  }
}
