/**
 * SQLite persistence for the demo provisioner.
 *
 * Owns: workspaces, challenges, sessions
 */
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface WorkspaceRow {
  id: string;
  email: string;
  public_key_jwk: string;
  port: number;
  data_dir: string;
  host_token: string;
  master_key_path: string;
  created_at: number;
  expires_at: number;
}

export interface ChallengeRow {
  id: string;
  workspace_id: string;
  nonce: Uint8Array;
  created_at: number;
  used: number;
}

export interface SessionRow {
  token_hash: string;
  workspace_id: string;
  created_at: number;
  expires_at: number;
}

interface JoinedSessionWorkspaceRow {
  s_token_hash: string;
  s_workspace_id: string;
  s_created_at: number;
  s_expires_at: number;
  w_id: string;
  w_email: string;
  w_public_key_jwk: string;
  w_port: number;
  w_data_dir: string;
  w_host_token: string;
  w_master_key_path: string;
  w_created_at: number;
  w_expires_at: number;
}

export class ProvisionerDb {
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
        port INTEGER NOT NULL,
        data_dir TEXT NOT NULL,
        host_token TEXT NOT NULL,
        master_key_path TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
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
      CREATE INDEX IF NOT EXISTS ix_challenges_ws ON challenges(workspace_id);
      CREATE INDEX IF NOT EXISTS ix_sessions_ws ON sessions(workspace_id);
    `);
  }

  insertWorkspace(row: WorkspaceRow): void {
    this.db
      .query(
        `INSERT INTO workspaces(id, email, public_key_jwk, port, data_dir, host_token, master_key_path, created_at, expires_at)
         VALUES ($id, $email, $public_key_jwk, $port, $data_dir, $host_token, $master_key_path, $created_at, $expires_at)`,
      )
      .run({
        $id: row.id,
        $email: row.email,
        $public_key_jwk: row.public_key_jwk,
        $port: row.port,
        $data_dir: row.data_dir,
        $host_token: row.host_token,
        $master_key_path: row.master_key_path,
        $created_at: row.created_at,
        $expires_at: row.expires_at,
      });
  }

  findActiveWorkspaceByPublicKey(
    canonicalJwk: string,
    now: number,
  ): WorkspaceRow | null {
    return (
      this.db
        .query<WorkspaceRow, { $pubkey: string; $now: number }>(
          `SELECT * FROM workspaces
           WHERE public_key_jwk = $pubkey AND expires_at > $now
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get({ $pubkey: canonicalJwk, $now: now }) ?? null
    );
  }

  getWorkspaceById(id: string): WorkspaceRow | null {
    return (
      this.db
        .query<WorkspaceRow, { $id: string }>(
          `SELECT * FROM workspaces WHERE id = $id`,
        )
        .get({ $id: id }) ?? null
    );
  }

  countActiveWorkspaces(now: number): number {
    const row = this.db
      .query<{ cnt: number }, { $now: number }>(
        `SELECT COUNT(*) AS cnt FROM workspaces WHERE expires_at > $now`,
      )
      .get({ $now: now });
    return row?.cnt ?? 0;
  }

  listExpiredWorkspaces(now: number): WorkspaceRow[] {
    return this.db
      .query<WorkspaceRow, { $now: number }>(
        `SELECT * FROM workspaces WHERE expires_at <= $now`,
      )
      .all({ $now: now });
  }

  listAllWorkspaces(): WorkspaceRow[] {
    return this.db
      .query<WorkspaceRow, []>(`SELECT * FROM workspaces ORDER BY created_at ASC`)
      .all();
  }

  listActiveWorkspaces(now: number): WorkspaceRow[] {
    return this.db
      .query<WorkspaceRow, { $now: number }>(
        `SELECT * FROM workspaces WHERE expires_at > $now ORDER BY created_at ASC`,
      )
      .all({ $now: now });
  }

  listUsedPorts(): number[] {
    return this.db
      .query<{ port: number }, []>(`SELECT port FROM workspaces WHERE port > 0`)
      .all()
      .map((r) => r.port);
  }

  updateWorkspaceToken(id: string, hostToken: string): void {
    this.db
      .query(`UPDATE workspaces SET host_token = $host_token WHERE id = $id`)
      .run({ $host_token: hostToken, $id: id });
  }

  deleteWorkspace(id: string): void {
    this.db.query(`DELETE FROM sessions WHERE workspace_id = $id`).run({ $id: id });
    this.db.query(`DELETE FROM challenges WHERE workspace_id = $id`).run({ $id: id });
    this.db.query(`DELETE FROM workspaces WHERE id = $id`).run({ $id: id });
  }

  insertChallenge(row: ChallengeRow): void {
    this.db
      .query(
        `INSERT INTO challenges(id, workspace_id, nonce, created_at, used)
         VALUES ($id, $workspace_id, $nonce, $created_at, $used)`,
      )
      .run({
        $id: row.id,
        $workspace_id: row.workspace_id,
        $nonce: row.nonce,
        $created_at: row.created_at,
        $used: row.used,
      });
  }

  getChallengeById(id: string): ChallengeRow | null {
    const row = this.db
      .query<ChallengeRow, { $id: string }>(
        `SELECT * FROM challenges WHERE id = $id`,
      )
      .get({ $id: id });
    if (!row) return null;
    return {
      ...row,
      nonce: row.nonce instanceof Uint8Array ? row.nonce : new Uint8Array(row.nonce),
    };
  }

  markChallengeUsed(id: string): boolean {
    const res = this.db
      .query(`UPDATE challenges SET used = 1 WHERE id = $id AND used = 0`)
      .run({ $id: id });
    return res.changes > 0;
  }

  deleteExpiredChallenges(cutoffMs: number): void {
    this.db
      .query(`DELETE FROM challenges WHERE created_at < $cutoff OR used = 1`)
      .run({ $cutoff: cutoffMs });
  }

  insertSession(row: SessionRow): void {
    this.db
      .query(
        `INSERT INTO sessions(token_hash, workspace_id, created_at, expires_at)
         VALUES ($token_hash, $workspace_id, $created_at, $expires_at)`,
      )
      .run({
        $token_hash: row.token_hash,
        $workspace_id: row.workspace_id,
        $created_at: row.created_at,
        $expires_at: row.expires_at,
      });
  }

  getActiveSessionWithWorkspace(
    tokenHash: string,
    now: number,
  ): { session: SessionRow; workspace: WorkspaceRow } | null {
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
           w.port AS w_port,
           w.data_dir AS w_data_dir,
           w.host_token AS w_host_token,
           w.master_key_path AS w_master_key_path,
           w.created_at AS w_created_at,
           w.expires_at AS w_expires_at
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
        token_hash: row.s_token_hash,
        workspace_id: row.s_workspace_id,
        created_at: row.s_created_at,
        expires_at: row.s_expires_at,
      },
      workspace: {
        id: row.w_id,
        email: row.w_email,
        public_key_jwk: row.w_public_key_jwk,
        port: row.w_port,
        data_dir: row.w_data_dir,
        host_token: row.w_host_token,
        master_key_path: row.w_master_key_path,
        created_at: row.w_created_at,
        expires_at: row.w_expires_at,
      },
    };
  }

  deleteExpiredSessions(now: number): void {
    this.db
      .query(`DELETE FROM sessions WHERE expires_at <= $now`)
      .run({ $now: now });
  }

  close(): void {
    this.db.close();
  }
}
