import { base64ToBytes, bytesToBase64 } from "../../../packages/demo-provisioner/src/core/crypto";
import type {
  ChallengeRecord,
  SessionRecord,
  TransitionOptions,
  WorkspaceRecord,
  WorkspaceRuntimePatch,
  WorkspaceState,
  WorkspaceStore,
} from "../../../packages/demo-provisioner/src/core/ports";

interface D1WorkspaceRow {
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
  epoch?: number;
  op_id?: string | null;
  lease_until?: number | null;
  desired_build?: string | null;
  actual_build?: string | null;
  cleanup_state?: string | null;
}

interface D1ChallengeRow {
  id: string;
  workspace_id: string;
  nonce: string;
  created_at: number;
  used: number;
}

interface D1JoinedSessionWorkspaceRow {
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
  w_epoch?: number;
  w_op_id?: string | null;
  w_lease_until?: number | null;
  w_desired_build?: string | null;
  w_actual_build?: string | null;
  w_cleanup_state?: string | null;
}

function parseWorkspaceState(value: string): WorkspaceState {
  switch (value) {
    case "awake":
    case "asleep":
    case "waking":
      return value;
    default:
      throw new Error(`Invalid workspace state: ${value}`);
  }
}

function toWorkspaceRecord(row: D1WorkspaceRow): WorkspaceRecord {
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
    epoch: row.epoch ?? 1,
    opId: row.op_id ?? null,
    leaseUntil: row.lease_until ?? null,
    desiredBuild: row.desired_build ?? null,
    actualBuild: row.actual_build ?? null,
    cleanupState: row.cleanup_state ?? null,
  };
}

export class D1WorkspaceStore implements WorkspaceStore {
  constructor(private readonly db: D1Database) {}

  async insertWorkspace(row: WorkspaceRecord): Promise<void> {
    const normalizedEmail = row.email.trim().toLowerCase();
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO workspaces(id, email, public_key_jwk, state, runtime_state, host_token, created_at, expires_at, last_active_at, started_at, epoch, op_id, lease_until, desired_build, actual_build, cleanup_state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          row.id,
          row.email,
          row.publicKeyJwk,
          row.state,
          row.runtimeState,
          row.hostToken,
          row.createdAt,
          row.expiresAt,
          row.lastActiveAt,
          row.startedAt,
          row.epoch ?? 1,
          row.opId ?? null,
          row.leaseUntil ?? null,
          row.desiredBuild ?? null,
          row.actualBuild ?? null,
          row.cleanupState ?? null,
        ),
      this.db
        .prepare(
          `INSERT OR IGNORE INTO signups(email, workspace_id, created_at)
           VALUES (?, ?, ?)`,
        )
        .bind(normalizedEmail, row.id, row.createdAt),
    ]);
  }

  async findActiveWorkspaceByPublicKey(
    canonicalJwk: string,
    now: number,
  ): Promise<WorkspaceRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT * FROM workspaces
         WHERE public_key_jwk = ? AND expires_at > ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(canonicalJwk, now)
      .first<D1WorkspaceRow>();
    return row ? toWorkspaceRecord(row) : null;
  }

  async getWorkspaceById(id: string): Promise<WorkspaceRecord | null> {
    const row = await this.db
      .prepare(`SELECT * FROM workspaces WHERE id = ?`)
      .bind(id)
      .first<D1WorkspaceRow>();
    return row ? toWorkspaceRecord(row) : null;
  }

  async countActiveWorkspaces(now: number): Promise<number> {
    const row = await this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM workspaces WHERE expires_at > ?`)
      .bind(now)
      .first<{ cnt: number }>();
    return row?.cnt ?? 0;
  }

  async listActiveWorkspaces(now: number): Promise<WorkspaceRecord[]> {
    const res = await this.db
      .prepare(`SELECT * FROM workspaces WHERE expires_at > ? ORDER BY created_at ASC`)
      .bind(now)
      .all<D1WorkspaceRow>();
    return res.results.map(toWorkspaceRecord);
  }

  async listExpiredWorkspaces(now: number): Promise<WorkspaceRecord[]> {
    const res = await this.db
      .prepare(`SELECT * FROM workspaces WHERE expires_at <= ?`)
      .bind(now)
      .all<D1WorkspaceRow>();
    return res.results.map(toWorkspaceRecord);
  }

  async transitionWorkspaceState(
    id: string,
    from: readonly WorkspaceState[],
    to: WorkspaceState,
    patch?: WorkspaceRuntimePatch,
    opts?: TransitionOptions,
  ): Promise<boolean> {
    if (from.length === 0) return false;
    const setClauses = ["state = ?", "epoch = epoch + 1"];
    const bindings: Array<string | number | null> = [to];

    if (patch?.runtimeState !== undefined) {
      setClauses.push("runtime_state = ?");
      bindings.push(patch.runtimeState);
    }
    if (patch?.hostToken !== undefined) {
      setClauses.push("host_token = ?");
      bindings.push(patch.hostToken);
    }
    if (patch?.startedAt !== undefined) {
      setClauses.push("started_at = ?");
      bindings.push(patch.startedAt);
    }
    if (patch?.lastActiveAt !== undefined) {
      setClauses.push("last_active_at = ?");
      bindings.push(patch.lastActiveAt);
    }
    if (patch?.opId !== undefined) {
      setClauses.push("op_id = ?");
      bindings.push(patch.opId);
    }
    if (patch?.leaseUntil !== undefined) {
      setClauses.push("lease_until = ?");
      bindings.push(patch.leaseUntil);
    }
    if (patch?.desiredBuild !== undefined) {
      setClauses.push("desired_build = ?");
      bindings.push(patch.desiredBuild);
    }
    if (patch?.actualBuild !== undefined) {
      setClauses.push("actual_build = ?");
      bindings.push(patch.actualBuild);
    }
    if (patch?.cleanupState !== undefined) {
      setClauses.push("cleanup_state = ?");
      bindings.push(patch.cleanupState);
    }

    const placeholders = from.map(() => "?").join(", ");
    const whereClauses = ["id = ?", `state IN (${placeholders})`];
    bindings.push(id, ...from);

    if (opts?.expectedEpoch !== undefined) {
      whereClauses.push("epoch = ?");
      bindings.push(opts.expectedEpoch);
    }
    if (opts?.expectedOpId !== undefined) {
      if (opts.expectedOpId === null) {
        whereClauses.push("op_id IS NULL");
      } else {
        whereClauses.push("op_id = ?");
        bindings.push(opts.expectedOpId);
      }
    }

    const res = await this.db
      .prepare(
        `UPDATE workspaces SET ${setClauses.join(", ")} WHERE ${whereClauses.join(" AND ")}`,
      )
      .bind(...bindings)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async updateWorkspaceRuntime(id: string, patch: WorkspaceRuntimePatch): Promise<void> {
    const setClauses: string[] = [];
    const bindings: Array<string | number | null> = [];

    if (patch.runtimeState !== undefined) {
      setClauses.push("runtime_state = ?");
      bindings.push(patch.runtimeState);
    }
    if (patch.hostToken !== undefined) {
      setClauses.push("host_token = ?");
      bindings.push(patch.hostToken);
    }
    if (patch.startedAt !== undefined) {
      setClauses.push("started_at = ?");
      bindings.push(patch.startedAt);
    }
    if (patch.lastActiveAt !== undefined) {
      setClauses.push("last_active_at = ?");
      bindings.push(patch.lastActiveAt);
    }
    if (patch.opId !== undefined) {
      setClauses.push("op_id = ?");
      bindings.push(patch.opId);
    }
    if (patch.leaseUntil !== undefined) {
      setClauses.push("lease_until = ?");
      bindings.push(patch.leaseUntil);
    }
    if (patch.desiredBuild !== undefined) {
      setClauses.push("desired_build = ?");
      bindings.push(patch.desiredBuild);
    }
    if (patch.actualBuild !== undefined) {
      setClauses.push("actual_build = ?");
      bindings.push(patch.actualBuild);
    }
    if (patch.cleanupState !== undefined) {
      setClauses.push("cleanup_state = ?");
      bindings.push(patch.cleanupState);
    }
    if (setClauses.length === 0) return;

    bindings.push(id);
    await this.db
      .prepare(`UPDATE workspaces SET ${setClauses.join(", ")} WHERE id = ?`)
      .bind(...bindings)
      .run();
  }

  async touchWorkspaceActivity(id: string, now: number): Promise<void> {
    await this.db
      .prepare(`UPDATE workspaces SET last_active_at = ? WHERE id = ?`)
      .bind(now, id)
      .run();
  }

  async deleteWorkspace(id: string): Promise<void> {
    await this.db.batch([
      this.db.prepare(`DELETE FROM sessions WHERE workspace_id = ?`).bind(id),
      this.db.prepare(`DELETE FROM challenges WHERE workspace_id = ?`).bind(id),
      this.db.prepare(`DELETE FROM workspaces WHERE id = ?`).bind(id),
    ]);
  }

  async insertChallenge(row: ChallengeRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO challenges(id, workspace_id, nonce, created_at, used)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(row.id, row.workspaceId, bytesToBase64(row.nonce), row.createdAt, row.used ? 1 : 0)
      .run();
  }

  async getChallengeById(id: string): Promise<ChallengeRecord | null> {
    const row = await this.db
      .prepare(`SELECT * FROM challenges WHERE id = ?`)
      .bind(id)
      .first<D1ChallengeRow>();
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      nonce: base64ToBytes(row.nonce),
      createdAt: row.created_at,
      used: row.used !== 0,
    };
  }

  async markChallengeUsed(id: string): Promise<boolean> {
    const res = await this.db
      .prepare(`UPDATE challenges SET used = 1 WHERE id = ? AND used = 0`)
      .bind(id)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async deleteExpiredChallenges(cutoffMs: number): Promise<void> {
    await this.db
      .prepare(`DELETE FROM challenges WHERE created_at < ? OR used = 1`)
      .bind(cutoffMs)
      .run();
  }

  async insertSession(row: SessionRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO sessions(token_hash, workspace_id, created_at, expires_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(row.tokenHash, row.workspaceId, row.createdAt, row.expiresAt)
      .run();
  }

  async getActiveSessionWithWorkspace(
    tokenHash: string,
    now: number,
  ): Promise<{ session: SessionRecord; workspace: WorkspaceRecord } | null> {
    const row = await this.db
      .prepare(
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
           w.started_at AS w_started_at,
           w.epoch AS w_epoch,
           w.op_id AS w_op_id,
           w.lease_until AS w_lease_until,
           w.desired_build AS w_desired_build,
           w.actual_build AS w_actual_build,
           w.cleanup_state AS w_cleanup_state
         FROM sessions s
         JOIN workspaces w ON w.id = s.workspace_id
         WHERE s.token_hash = ?
           AND s.expires_at > ?
           AND w.expires_at > ?`,
      )
      .bind(tokenHash, now, now)
      .first<D1JoinedSessionWorkspaceRow>();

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
        epoch: row.w_epoch ?? 1,
        opId: row.w_op_id ?? null,
        leaseUntil: row.w_lease_until ?? null,
        desiredBuild: row.w_desired_build ?? null,
        actualBuild: row.w_actual_build ?? null,
        cleanupState: row.w_cleanup_state ?? null,
      },
    };
  }

  async deleteExpiredSessions(now: number): Promise<void> {
    await this.db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).bind(now).run();
  }
}
