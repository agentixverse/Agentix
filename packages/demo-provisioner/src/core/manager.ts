import {
  base64ToBytes,
  bytesToBase64,
  canonicalizePublicKeyJwk,
  type EcP256PublicJwk,
  isRecord,
  randomBytes,
  randomHex,
  randomWorkspaceId,
  sha256Hex,
  verifyEcdsaP256,
} from "./crypto";
import type {
  SessionRecord,
  UpstreamTarget,
  WorkspaceRecord,
  WorkspaceRuntime,
  WorkspaceStore,
} from "./ports";
import { buildUpstreamUrl } from "./proxy";

export const DEFAULT_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 days
export const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const DEFAULT_MAX_WORKSPACES = 24;
export const DEFAULT_IDLE_PAUSE_MS = 20 * 60 * 1000; // 20 minutes
export const DEFAULT_ROLLOVER_AGE_MS = 22 * 60 * 60 * 1000; // 22 hours
export const DEFAULT_ACTIVITY_TOUCH_INTERVAL_MS = 2 * 60 * 1000; // 2 minutes
export const DEFAULT_WAKING_STALE_MS = 90 * 1000; // 90 seconds
export const COOKIE_NAME = "agentix_ws";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export interface WorkspaceManagerOptions {
  store: WorkspaceStore;
  runtime: WorkspaceRuntime;
  maxWorkspaces?: number;
  ttlMs?: number;
  idlePauseMs?: number;
  rolloverAgeMs?: number;
  activityTouchIntervalMs?: number;
  wakingStaleMs?: number;
  wakePollIntervalMs?: number;
  wakePollTimeoutMs?: number;
  desiredBuild?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (event: Record<string, unknown>) => void;
  hasActiveDeployments?: (target: UpstreamTarget) => Promise<boolean>;
}

export interface RegisterResult {
  workspaceId: string;
  createdAt: number;
  expiresAt: number;
  resumed: boolean;
}

export interface ChallengeResult {
  challengeId: string;
  nonceB64: string;
}

export interface SessionResult {
  token: string;
  workspaceId: string;
  createdAt: number;
  expiresAt: number;
  maxAgeSec: number;
}

export interface RecoveryReport {
  recovered: number;
  failed: number;
  reaped: number;
}

export interface ReconcileReport {
  reaped: number;
  paused: number;
  rolledOver: number;
  unstuck: number;
  errors: number;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

/**
 * Returns true if a deployment state/status represents an active strategy
 * that should keep the workspace awake.
 */
export function isActiveDeploymentState(state: string): boolean {
  switch (state) {
    case "live":
    case "starting":
    case "failed":
    case "running":
    case "deployed":
    case "paused":
    case "winding_down":
    case "fitting":
      return true;
    default:
      return false;
  }
}

async function defaultHasActiveDeployments(target: UpstreamTarget): Promise<boolean> {
  const readinessUrl = buildUpstreamUrl(target, "/api/lifecycle/readiness", "");
  const readinessRes = await fetch(readinessUrl, {
    headers: {
      authorization: `Bearer ${target.hostToken}`,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(3000),
  });

  if (readinessRes.status === 200) {
    const body: unknown = await readinessRes.json();
    if (!isRecord(body) || body.version !== 1 || typeof body.safeToPause !== "boolean") {
      throw new Error("GET /api/lifecycle/readiness returned invalid or unsupported payload");
    }
    return !body.safeToPause;
  }

  if (readinessRes.status !== 404) {
    throw new Error(`GET /api/lifecycle/readiness failed with HTTP ${readinessRes.status}`);
  }

  // Legacy host fallback (404 on /api/lifecycle/readiness): inspect /api/bootstrap fail-closed.
  const bootstrapUrl = buildUpstreamUrl(target, "/api/bootstrap", "");
  const res = await fetch(bootstrapUrl, {
    headers: {
      authorization: `Bearer ${target.hostToken}`,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) {
    throw new Error(`GET /api/bootstrap failed with HTTP ${res.status}`);
  }
  const body: unknown = await res.json();
  const items = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.deployments)
      ? body.deployments
      : null;
  if (items === null) {
    throw new Error("GET /api/bootstrap response missing deployments list");
  }
  for (const item of items) {
    if (!isRecord(item)) return true;
    const st =
      typeof item.status === "string"
        ? item.status
        : typeof item.state === "string"
          ? item.state
          : "";
    if (!st) return true;
    if (isActiveDeploymentState(st)) {
      return true;
    }
    if (st !== "stopped" && st !== "awaiting_approval") {
      // Fail closed on unrecognized deployment states.
      return true;
    }
  }
  return false;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class WorkspaceManager {
  readonly store: WorkspaceStore;
  readonly runtime: WorkspaceRuntime;
  private readonly maxWorkspaces: number;
  private readonly ttlMs: number;
  private readonly idlePauseMs: number;
  private readonly rolloverAgeMs: number;
  private readonly activityTouchIntervalMs: number;
  private readonly wakingStaleMs: number;
  private readonly wakePollIntervalMs: number;
  private readonly wakePollTimeoutMs: number;
  private readonly desiredBuild?: string;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly log: (event: Record<string, unknown>) => void;
  private readonly hasActiveDeployments: (target: UpstreamTarget) => Promise<boolean>;
  private readonly inflightRegistrations = new Map<string, Promise<RegisterResult>>();
  private readonly inflightRecoveries = new Map<string, Promise<WorkspaceRecord>>();

  constructor(opts: WorkspaceManagerOptions) {
    this.store = opts.store;
    this.runtime = opts.runtime;
    this.maxWorkspaces = opts.maxWorkspaces ?? DEFAULT_MAX_WORKSPACES;
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.idlePauseMs = opts.idlePauseMs ?? DEFAULT_IDLE_PAUSE_MS;
    this.rolloverAgeMs = opts.rolloverAgeMs ?? DEFAULT_ROLLOVER_AGE_MS;
    this.activityTouchIntervalMs =
      opts.activityTouchIntervalMs ?? DEFAULT_ACTIVITY_TOUCH_INTERVAL_MS;
    this.wakingStaleMs = opts.wakingStaleMs ?? DEFAULT_WAKING_STALE_MS;
    this.wakePollIntervalMs = opts.wakePollIntervalMs ?? 150;
    this.wakePollTimeoutMs = opts.wakePollTimeoutMs ?? 30_000;
    this.desiredBuild = opts.desiredBuild?.trim() || undefined;
    this.now = opts.now ?? (() => Date.now());
    this.sleepFn = opts.sleep ?? defaultSleep;
    this.log = opts.log ?? ((ev) => console.log(JSON.stringify(ev)));
    this.hasActiveDeployments = opts.hasActiveDeployments ?? defaultHasActiveDeployments;
  }

  async touchActivityIfStale(ws: WorkspaceRecord): Promise<void> {
    const now = this.now();
    if (now - ws.lastActiveAt >= this.activityTouchIntervalMs) {
      await this.store.touchWorkspaceActivity(ws.id, now);
    }
  }

  async ensureRunning(
    ws: WorkspaceRecord,
    opts?: { forceResume?: boolean },
  ): Promise<WorkspaceRecord> {
    const inflight = this.inflightRecoveries.get(ws.id);
    if (inflight) return inflight;

    const work = this.ensureRunningInner(ws, opts?.forceResume === true);
    this.inflightRecoveries.set(ws.id, work);
    try {
      return await work;
    } finally {
      this.inflightRecoveries.delete(ws.id);
    }
  }

  private async ensureRunningInner(
    ws: WorkspaceRecord,
    forceResume: boolean,
  ): Promise<WorkspaceRecord> {
    const now = this.now();
    if (ws.expiresAt <= now) {
      throw new HttpError(401, "workspace expired");
    }

    // Fast path: already awake and not forcing recovery.
    if (
      !forceResume &&
      ws.state === "awake" &&
      this.runtime.resolveUpstream(ws.runtimeState, ws.hostToken) !== null
    ) {
      return ws;
    }

    // If a previous wake got stuck beyond its lease (or wakingStaleMs for legacy rows), reclaim it.
    let currentWs = ws;
    const leaseExpired =
      currentWs.leaseUntil != null
        ? now >= currentWs.leaseUntil
        : now - currentWs.lastActiveAt >= this.wakingStaleMs;
    if (currentWs.state === "waking" && leaseExpired) {
      const reclaimed = await this.store.transitionWorkspaceState(
        currentWs.id,
        ["waking"],
        "asleep",
        { opId: null, leaseUntil: null },
        { expectedEpoch: currentWs.epoch },
      );
      if (reclaimed) {
        currentWs = {
          ...currentWs,
          state: "asleep",
          epoch: currentWs.epoch + 1,
          opId: null,
          leaseUntil: null,
        };
      }
    }

    // P0-2: Before forceResume replaces an awake sandbox, probe liveness via the control plane.
    // Never destroy a still-live sandbox on a transient tunnel hiccup (GET 502/503/504).
    const priorState = currentWs.state;
    const previousRuntimeState = currentWs.runtimeState;
    if (forceResume && priorState === "awake" && this.runtime.inspect) {
      let alive = true;
      try {
        const inspected = await this.runtime.inspect(currentWs.id, previousRuntimeState);
        alive = inspected.alive;
      } catch (inspectErr) {
        this.log({
          event: "provisioner.inspect_failed",
          workspaceId: currentWs.id,
          error: inspectErr instanceof Error ? inspectErr.message : String(inspectErr),
        });
        throw new HttpError(503, "workspace temporarily unreachable, please retry");
      }
      if (alive) {
        throw new HttpError(503, "workspace temporarily unreachable, please retry");
      }
    }

    const opId = randomHex(16);
    const leaseUntil = now + this.wakingStaleMs;
    const fromStates = forceResume ? (["awake", "asleep"] as const) : (["asleep"] as const);
    const acquired = await this.store.transitionWorkspaceState(
      currentWs.id,
      fromStates,
      "waking",
      { opId, leaseUntil },
      { expectedEpoch: currentWs.epoch },
    );

    if (acquired) {
      const ownedEpoch = currentWs.epoch + 1;
      try {
        const handle = await this.runtime.resume(currentWs.id, previousRuntimeState);
        const readyAt = this.now();
        const committed = await this.store.transitionWorkspaceState(
          currentWs.id,
          ["waking"],
          "awake",
          {
            runtimeState: handle.runtimeState,
            hostToken: handle.hostToken,
            startedAt: readyAt,
            lastActiveAt: readyAt,
            actualBuild: handle.buildId ?? currentWs.actualBuild ?? null,
            opId: null,
            leaseUntil: null,
          },
          { expectedEpoch: ownedEpoch, expectedOpId: opId },
        );
        if (!committed) {
          await this.runtime.destroy(currentWs.id, handle.runtimeState).catch(() => {});
          const latest = await this.store.getWorkspaceById(currentWs.id);
          if (
            latest &&
            latest.expiresAt > this.now() &&
            latest.state === "awake" &&
            this.runtime.resolveUpstream(latest.runtimeState, latest.hostToken) !== null
          ) {
            return latest;
          }
          throw new HttpError(503, "workspace state changed during wake, please retry");
        }
        // P0-3: Terminate superseded sandbox ONLY AFTER the D1 CAS commits the new awake state.
        if (
          previousRuntimeState &&
          previousRuntimeState !== handle.runtimeState &&
          (priorState === "awake" ||
            this.runtime.resolveUpstream(previousRuntimeState, currentWs.hostToken) !== null)
        ) {
          await this.runtime.destroy(currentWs.id, previousRuntimeState).catch(() => {});
        }
        return {
          ...currentWs,
          state: "awake",
          epoch: ownedEpoch + 1,
          opId: null,
          leaseUntil: null,
          runtimeState: handle.runtimeState,
          hostToken: handle.hostToken,
          startedAt: readyAt,
          lastActiveAt: readyAt,
          actualBuild: handle.buildId ?? currentWs.actualBuild ?? null,
        };
      } catch (err) {
        // P0-2: Roll back to priorState ("awake" vs "asleep"), never unconditionally "asleep".
        const rollbackState = priorState === "awake" ? "awake" : "asleep";
        await this.store
          .transitionWorkspaceState(
            currentWs.id,
            ["waking"],
            rollbackState,
            { opId: null, leaseUntil: null },
            { expectedEpoch: ownedEpoch, expectedOpId: opId },
          )
          .catch(() => {});
        throw err;
      }
    }

    // Another isolate or request holds the waking lock: poll until awake.
    const deadline = this.now() + this.wakePollTimeoutMs;
    while (this.now() < deadline) {
      await this.sleepFn(this.wakePollIntervalMs);
      const current = await this.store.getWorkspaceById(ws.id);
      if (!current || current.expiresAt <= this.now()) {
        throw new HttpError(401, "workspace expired");
      }
      if (
        current.state === "awake" &&
        this.runtime.resolveUpstream(current.runtimeState, current.hostToken) !== null
      ) {
        return current;
      }
      if (current.state === "asleep") {
        // The waking isolate failed and rolled back; throw so caller can retry.
        throw new HttpError(503, "workspace failed to wake, please retry");
      }
    }
    throw new HttpError(503, "workspace is still waking, please retry");
  }

  async recoverActiveWorkspaces(): Promise<RecoveryReport> {
    const reaped = await this.reapExpired();
    const active = await this.store.listActiveWorkspaces(this.now());
    let recovered = 0;
    let failed = 0;
    for (const ws of active) {
      try {
        await this.ensureRunning(ws, { forceResume: true });
        recovered++;
      } catch (err) {
        failed++;
        this.log({
          event: "provisioner.recover_failed",
          workspaceId: ws.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { recovered, failed, reaped };
  }

  async register(body: unknown): Promise<RegisterResult> {
    if (!isRecord(body)) {
      throw new HttpError(400, "invalid request body");
    }
    const rec = body;
    if (rec.alphaConsent !== true) {
      throw new HttpError(400, "explicit 3-day alpha consent is required");
    }
    const email = typeof rec.email === "string" ? rec.email.trim() : "";
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
      throw new HttpError(400, "a valid email address is required");
    }

    let canonical: string;
    try {
      canonical = canonicalizePublicKeyJwk(rec.publicKeyJwk).canonical;
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : "invalid publicKeyJwk");
    }

    const inflight = this.inflightRegistrations.get(canonical);
    if (inflight) {
      return inflight;
    }

    const work = this.registerInner(email, canonical);
    this.inflightRegistrations.set(canonical, work);
    try {
      return await work;
    } finally {
      this.inflightRegistrations.delete(canonical);
    }
  }

  private async registerInner(email: string, canonicalJwk: string): Promise<RegisterResult> {
    const now = this.now();
    const existing = await this.store.findActiveWorkspaceByPublicKey(canonicalJwk, now);
    if (existing) {
      // Non-destructive re-registration: never force-resume an existing workspace
      // before the caller proves key ownership via /provision/challenge + /provision/session.
      return {
        workspaceId: existing.id,
        createdAt: existing.createdAt,
        expiresAt: existing.expiresAt,
        resumed: true,
      };
    }

    const activeCount = await this.store.countActiveWorkspaces(now);
    if (activeCount >= this.maxWorkspaces) {
      throw new HttpError(503, "demo at capacity");
    }

    const workspaceId = randomWorkspaceId();
    const handle = await this.runtime.create(workspaceId);
    const createdAt = this.now();
    const expiresAt = createdAt + this.ttlMs;

    try {
      await this.store.insertWorkspace({
        id: workspaceId,
        email,
        publicKeyJwk: canonicalJwk,
        state: "awake",
        runtimeState: handle.runtimeState,
        hostToken: handle.hostToken,
        createdAt,
        expiresAt,
        lastActiveAt: createdAt,
        startedAt: createdAt,
        epoch: 1,
        opId: null,
        leaseUntil: null,
        desiredBuild: this.desiredBuild ?? null,
        actualBuild: handle.buildId ?? null,
        cleanupState: null,
      });
    } catch (err) {
      // P1-3: Purge (not just destroy) on failed insertWorkspace so newly created Volumes are not leaked.
      const cleanup = this.runtime.purge
        ? this.runtime.purge(workspaceId, handle.runtimeState)
        : this.runtime.destroy(workspaceId, handle.runtimeState);
      await cleanup.catch(() => {});
      throw err;
    }

    return {
      workspaceId,
      createdAt,
      expiresAt,
      resumed: false,
    };
  }

  async createChallenge(body: unknown): Promise<ChallengeResult> {
    if (!isRecord(body)) {
      throw new HttpError(400, "invalid request body");
    }
    const rec = body;
    let canonical: string;
    try {
      canonical = canonicalizePublicKeyJwk(rec.publicKeyJwk).canonical;
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : "invalid publicKeyJwk");
    }

    const now = this.now();
    const ws = await this.store.findActiveWorkspaceByPublicKey(canonical, now);
    if (!ws) {
      throw new HttpError(404, "workspace not found or expired");
    }

    const challengeId = randomHex(16);
    const nonce = randomBytes(32);
    await this.store.insertChallenge({
      id: challengeId,
      workspaceId: ws.id,
      nonce,
      createdAt: now,
      used: false,
    });

    return {
      challengeId,
      nonceB64: bytesToBase64(nonce),
    };
  }

  async createSession(body: unknown): Promise<SessionResult> {
    if (!isRecord(body)) {
      throw new HttpError(400, "invalid request body");
    }
    const rec = body;
    const challengeId = typeof rec.challengeId === "string" ? rec.challengeId.trim() : "";
    const signatureB64 = typeof rec.signatureB64 === "string" ? rec.signatureB64.trim() : "";
    if (!challengeId || !signatureB64) {
      throw new HttpError(400, "challengeId and signatureB64 are required");
    }

    const challenge = await this.store.getChallengeById(challengeId);
    const now = this.now();
    if (!challenge) {
      throw new HttpError(401, "invalid or expired challenge");
    }
    if (challenge.used || now - challenge.createdAt > CHALLENGE_TTL_MS) {
      throw new HttpError(401, "challenge expired or already used");
    }

    if (!(await this.store.markChallengeUsed(challengeId))) {
      throw new HttpError(401, "challenge already used");
    }

    const ws = await this.store.getWorkspaceById(challenge.workspaceId);
    if (!ws || ws.expiresAt <= now) {
      throw new HttpError(401, "workspace expired");
    }

    let jwk: EcP256PublicJwk;
    try {
      jwk = canonicalizePublicKeyJwk(JSON.parse(ws.publicKeyJwk)).jwk;
    } catch {
      throw new HttpError(500, "corrupt workspace public key");
    }

    const sigBytes = base64ToBytes(signatureB64);
    const ok = await verifyEcdsaP256(jwk, challenge.nonce, sigBytes);
    if (!ok) {
      throw new HttpError(401, "invalid signature");
    }

    const token = randomHex(32);
    const tokenHash = await sha256Hex(token);
    await this.store.insertSession({
      tokenHash,
      workspaceId: ws.id,
      createdAt: now,
      expiresAt: ws.expiresAt,
    });

    const maxAgeSec = Math.max(1, Math.floor((ws.expiresAt - now) / 1000));
    return {
      token,
      workspaceId: ws.id,
      createdAt: ws.createdAt,
      expiresAt: ws.expiresAt,
      maxAgeSec,
    };
  }

  async authenticateRequest(
    req: Request,
  ): Promise<{ session: SessionRecord; workspace: WorkspaceRecord } | null> {
    const token = parseCookieValue(req.headers.get("cookie"), COOKIE_NAME);
    if (!token) return null;
    const tokenHash = await sha256Hex(token);
    return this.store.getActiveSessionWithWorkspace(tokenHash, this.now());
  }

  async reapExpired(): Promise<number> {
    const now = this.now();
    const expired = await this.store.listExpiredWorkspaces(now);
    let reaped = 0;
    for (const ws of expired) {
      try {
        if (this.runtime.purge) {
          await this.runtime.purge(ws.id, ws.runtimeState);
        } else {
          await this.runtime.destroy(ws.id, ws.runtimeState);
        }
        await this.store.deleteWorkspace(ws.id);
        reaped++;
      } catch (err) {
        // Keep the expired row with cleanupState="purge_failed" so the next cron retries
        // Volume deletion instead of leaking paid Volumes.
        await this.store
          .updateWorkspaceRuntime(ws.id, { cleanupState: "purge_failed" })
          .catch(() => {});
        this.log({
          event: "provisioner.purge_failed",
          workspaceId: ws.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    await this.store.deleteExpiredSessions(now);
    await this.store.deleteExpiredChallenges(now - CHALLENGE_TTL_MS);
    return reaped;
  }

  async reconcileLifecycle(): Promise<ReconcileReport> {
    const reaped = await this.reapExpired();
    const now = this.now();
    const active = await this.store.listActiveWorkspaces(now);
    let paused = 0;
    let rolledOver = 0;
    let unstuck = 0;
    let errors = 0;

    for (const ws of active) {
      try {
        const leaseExpired =
          ws.leaseUntil != null
            ? now >= ws.leaseUntil
            : now - ws.lastActiveAt >= this.wakingStaleMs;
        if (ws.state === "waking" && leaseExpired) {
          const reset = await this.store.transitionWorkspaceState(
            ws.id,
            ["waking"],
            "asleep",
            { opId: null, leaseUntil: null },
            { expectedEpoch: ws.epoch },
          );
          if (reset) unstuck++;
          continue;
        }

        if (!this.runtime.pause || ws.state !== "awake") continue;

        const target = this.runtime.resolveUpstream(ws.runtimeState, ws.hostToken);
        if (!target) continue;

        let currentEpoch = ws.epoch;
        let knownBusy: boolean | null = null;

        if (now - ws.lastActiveAt >= this.idlePauseMs) {
          let pausedThis = false;
          try {
            const busy = await this.hasActiveDeployments(target);
            knownBusy = busy;
            if (!busy) {
              const opId = randomHex(16);
              const leaseUntil = this.now() + this.wakingStaleMs;
              const acquired = await this.store.transitionWorkspaceState(
                ws.id,
                ["awake"],
                "waking",
                { opId, leaseUntil },
                { expectedEpoch: currentEpoch },
              );
              if (!acquired) continue;
              const ownedEpoch = currentEpoch + 1;
              try {
                const pausedState = await this.runtime.pause(ws.id, ws.runtimeState);
                const moved = await this.store.transitionWorkspaceState(
                  ws.id,
                  ["waking"],
                  "asleep",
                  {
                    runtimeState: pausedState.runtimeState,
                    opId: null,
                    leaseUntil: null,
                  },
                  { expectedEpoch: ownedEpoch, expectedOpId: opId },
                );
                if (moved) {
                  paused++;
                  pausedThis = true;
                } else {
                  // P1-3: Never silently drop a freshly exported generation pointer on CAS loss.
                  this.log({
                    event: "provisioner.reconcile_idle_cas_lost",
                    workspaceId: ws.id,
                    ownedEpoch,
                  });
                  const latest = await this.store.getWorkspaceById(ws.id).catch(() => null);
                  if (latest && latest.state !== "awake" && latest.runtimeState === ws.runtimeState) {
                    await this.store
                      .updateWorkspaceRuntime(ws.id, { runtimeState: pausedState.runtimeState })
                      .catch(() => {});
                  }
                }
              } catch (pauseErr) {
                const rolledBack = await this.store
                  .transitionWorkspaceState(
                    ws.id,
                    ["waking"],
                    "awake",
                    { opId: null, leaseUntil: null },
                    { expectedEpoch: ownedEpoch, expectedOpId: opId },
                  )
                  .catch(() => false);
                if (rolledBack) {
                  currentEpoch = ownedEpoch + 1;
                }
                throw pauseErr;
              }
            }
          } catch (idleErr) {
            errors++;
            this.log({
              event: "provisioner.reconcile_idle_error",
              workspaceId: ws.id,
              error: idleErr instanceof Error ? idleErr.message : String(idleErr),
            });
          }
          if (pausedThis) continue;
        }

        let needsRollover = now - ws.startedAt >= this.rolloverAgeMs;
        let isBuildUpgrade = false;
        if (
          !needsRollover &&
          this.desiredBuild &&
          ws.actualBuild !== this.desiredBuild &&
          ws.desiredBuild !== this.desiredBuild &&
          knownBusy !== true
        ) {
          try {
            const busy = knownBusy ?? (await this.hasActiveDeployments(target));
            if (!busy) {
              needsRollover = true;
              isBuildUpgrade = true;
            }
          } catch (upgradeCheckErr) {
            errors++;
            this.log({
              event: "provisioner.reconcile_upgrade_check_error",
              workspaceId: ws.id,
              error:
                upgradeCheckErr instanceof Error
                  ? upgradeCheckErr.message
                  : String(upgradeCheckErr),
            });
          }
        }

        if (needsRollover) {
          const opId = randomHex(16);
          const leaseUntil = this.now() + this.wakingStaleMs;
          const acquired = await this.store.transitionWorkspaceState(
            ws.id,
            ["awake"],
            "waking",
            { opId, leaseUntil },
            { expectedEpoch: currentEpoch },
          );
          if (!acquired) continue;
          const ownedEpoch = currentEpoch + 1;

          let pausedState: { runtimeState: string };
          try {
            pausedState = await this.runtime.pause(ws.id, ws.runtimeState);
          } catch (pauseErr) {
            await this.store
              .transitionWorkspaceState(
                ws.id,
                ["waking"],
                "awake",
                { opId: null, leaseUntil: null },
                { expectedEpoch: ownedEpoch, expectedOpId: opId },
              )
              .catch(() => {});
            throw pauseErr;
          }

          // Persist the fresh checkpoint BEFORE calling resume() so a transient
          // resume failure never loses the checkpoint.
          const checkpointSaved = await this.store.transitionWorkspaceState(
            ws.id,
            ["waking"],
            "waking",
            {
              runtimeState: pausedState.runtimeState,
              leaseUntil: this.now() + this.wakingStaleMs,
            },
            { expectedEpoch: ownedEpoch, expectedOpId: opId },
          );
          if (!checkpointSaved) {
            throw new Error("rollover lost ownership before persisting checkpoint");
          }
          const checkpointEpoch = ownedEpoch + 1;

          try {
            const resumed = await this.runtime.resume(ws.id, pausedState.runtimeState);
            const readyAt = this.now();
            const completed = await this.store.transitionWorkspaceState(
              ws.id,
              ["waking"],
              "awake",
              {
                runtimeState: resumed.runtimeState,
                hostToken: resumed.hostToken,
                startedAt: readyAt,
                actualBuild: resumed.buildId ?? ws.actualBuild ?? null,
                ...(isBuildUpgrade && this.desiredBuild ? { desiredBuild: this.desiredBuild } : {}),
                opId: null,
                leaseUntil: null,
              },
              { expectedEpoch: checkpointEpoch, expectedOpId: opId },
            );
            if (!completed) {
              await this.runtime.destroy(ws.id, resumed.runtimeState).catch(() => {});
              throw new Error("rollover lost ownership before activating resumed sandbox");
            }
            rolledOver++;
          } catch (resumeErr) {
            await this.store
              .transitionWorkspaceState(
                ws.id,
                ["waking"],
                "asleep",
                { opId: null, leaseUntil: null },
                { expectedEpoch: checkpointEpoch, expectedOpId: opId },
              )
              .catch(() => {});
            throw resumeErr;
          }
        }
      } catch (err) {
        errors++;
        this.log({
          event: "provisioner.reconcile_error",
          workspaceId: ws.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { reaped, paused, rolledOver, unstuck, errors };
  }
}
