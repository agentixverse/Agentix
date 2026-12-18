export type WorkspaceState = "awake" | "asleep" | "waking";

export interface WorkspaceRecord {
  id: string;
  email: string;
  publicKeyJwk: string;
  state: WorkspaceState;
  /** Opaque JSON string owned exclusively by the WorkspaceRuntime adapter. */
  runtimeState: string;
  hostToken: string;
  createdAt: number;
  expiresAt: number;
  lastActiveAt: number;
  startedAt: number;
  epoch: number;
  opId?: string | null;
  leaseUntil?: number | null;
  desiredBuild?: string | null;
  actualBuild?: string | null;
  cleanupState?: string | null;
}

export interface ChallengeRecord {
  id: string;
  workspaceId: string;
  nonce: Uint8Array;
  createdAt: number;
  used: boolean;
}

export interface SessionRecord {
  tokenHash: string;
  workspaceId: string;
  createdAt: number;
  expiresAt: number;
}

export interface UpstreamTarget {
  baseUrl: string;
  hostToken: string;
  queryParams?: Record<string, string>;
}

export interface RuntimeHandle {
  runtimeState: string;
  hostToken: string;
  upstream: UpstreamTarget;
  buildId?: string | null;
}

export interface WorkspaceRuntimePatch {
  runtimeState?: string;
  hostToken?: string;
  startedAt?: number;
  lastActiveAt?: number;
  opId?: string | null;
  leaseUntil?: number | null;
  desiredBuild?: string | null;
  actualBuild?: string | null;
  cleanupState?: string | null;
}

export interface TransitionOptions {
  expectedEpoch?: number;
  expectedOpId?: string | null;
}

/** Seam 1: Persistent workspace/challenge/session store (SQLite on Bun, D1 on Cloudflare). */
export interface WorkspaceStore {
  insertWorkspace(row: WorkspaceRecord): Promise<void>;
  findActiveWorkspaceByPublicKey(
    canonicalJwk: string,
    now: number,
  ): Promise<WorkspaceRecord | null>;
  getWorkspaceById(id: string): Promise<WorkspaceRecord | null>;
  countActiveWorkspaces(now: number): Promise<number>;
  listActiveWorkspaces(now: number): Promise<WorkspaceRecord[]>;
  listExpiredWorkspaces(now: number): Promise<WorkspaceRecord[]>;
  transitionWorkspaceState(
    id: string,
    from: readonly WorkspaceState[],
    to: WorkspaceState,
    patch?: WorkspaceRuntimePatch,
    opts?: TransitionOptions,
  ): Promise<boolean>;
  updateWorkspaceRuntime(id: string, patch: WorkspaceRuntimePatch): Promise<void>;
  touchWorkspaceActivity(id: string, now: number): Promise<void>;
  deleteWorkspace(id: string): Promise<void>;

  insertChallenge(row: ChallengeRecord): Promise<void>;
  getChallengeById(id: string): Promise<ChallengeRecord | null>;
  markChallengeUsed(id: string): Promise<boolean>;
  deleteExpiredChallenges(cutoffMs: number): Promise<void>;

  insertSession(row: SessionRecord): Promise<void>;
  getActiveSessionWithWorkspace(
    tokenHash: string,
    now: number,
  ): Promise<{ session: SessionRecord; workspace: WorkspaceRecord } | null>;
  deleteExpiredSessions(now: number): Promise<void>;

  close?(): void | Promise<void>;
}

/** Seam 2: Workspace runtime lifecycle (local child proc, systemd unit, or Modal sandbox). */
export interface WorkspaceRuntime {
  create(workspaceId: string): Promise<RuntimeHandle>;
  resume(workspaceId: string, runtimeState: string): Promise<RuntimeHandle>;
  pause?(workspaceId: string, runtimeState: string): Promise<{ runtimeState: string }>;
  inspect?(workspaceId: string, runtimeState: string): Promise<{ alive: boolean }>;
  resolveUpstream(runtimeState: string, hostToken: string): UpstreamTarget | null;
  destroy(workspaceId: string, runtimeState: string): Promise<void>;
  purge?(workspaceId: string, runtimeState: string): Promise<void>;
  stopAll?(): Promise<void>;
}

/** Seam 3: Optional edge static asset fetcher (Cloudflare Workers Static Assets). */
export interface StaticAssets {
  fetch(req: Request): Promise<Response>;
}
