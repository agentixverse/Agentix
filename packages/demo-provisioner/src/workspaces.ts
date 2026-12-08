import { rmSync } from "node:fs";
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
import type { ProvisionerDb, SessionRow, WorkspaceRow } from "./db";
import type { WorkspaceSpawner } from "./spawner";

export const DEFAULT_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 days
export const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const DEFAULT_MAX_WORKSPACES = 24;
export const DEFAULT_PORT_START = 18000;
export const DEFAULT_PORT_END = 19999;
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
  db: ProvisionerDb;
  spawner: WorkspaceSpawner;
  maxWorkspaces?: number;
  ttlMs?: number;
  portStart?: number;
  portEnd?: number;
  now?: () => number;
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

function isPortAvailable(port: number): boolean {
  try {
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port,
      socket: {
        data() {},
      },
    });
    listener.stop(true);
    return true;
  } catch {
    return false;
  }
}

export class WorkspaceManager {
  readonly db: ProvisionerDb;
  readonly spawner: WorkspaceSpawner;
  private readonly maxWorkspaces: number;
  private readonly ttlMs: number;
  private readonly portStart: number;
  private readonly portEnd: number;
  private readonly now: () => number;
  private readonly inflightRegistrations = new Map<string, Promise<RegisterResult>>();
  private readonly inflightRecoveries = new Map<string, Promise<WorkspaceRow>>();
  private readonly reservedPorts = new Set<number>();

  constructor(opts: WorkspaceManagerOptions) {
    this.db = opts.db;
    this.spawner = opts.spawner;
    this.maxWorkspaces = opts.maxWorkspaces ?? DEFAULT_MAX_WORKSPACES;
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.portStart = opts.portStart ?? DEFAULT_PORT_START;
    this.portEnd = opts.portEnd ?? DEFAULT_PORT_END;
    this.now = opts.now ?? (() => Date.now());
  }

  private allocateFixedPort(): number {
    const used = new Set(this.db.listUsedPorts());
    for (let port = this.portStart; port <= this.portEnd; port++) {
      if (used.has(port) || this.reservedPorts.has(port)) continue;
      if (!isPortAvailable(port)) continue;
      this.reservedPorts.add(port);
      return port;
    }
    throw new HttpError(503, "no free workspace ports available");
  }

  async ensureRunning(ws: WorkspaceRow): Promise<WorkspaceRow> {
    const inflight = this.inflightRecoveries.get(ws.id);
    if (inflight) return inflight;

    const work = (async (): Promise<WorkspaceRow> => {
      const spawned = await this.spawner.spawn(ws.id, { port: ws.port });
      if (spawned.hostToken !== ws.host_token) {
        this.db.updateWorkspaceToken(ws.id, spawned.hostToken);
        return { ...ws, host_token: spawned.hostToken };
      }
      return ws;
    })();

    this.inflightRecoveries.set(ws.id, work);
    try {
      return await work;
    } finally {
      this.inflightRecoveries.delete(ws.id);
    }
  }

  async recoverActiveWorkspaces(): Promise<RecoveryReport> {
    const reaped = await this.reapExpired();
    const active = this.db.listActiveWorkspaces(this.now());
    let recovered = 0;
    let failed = 0;
    for (const ws of active) {
      try {
        await this.ensureRunning(ws);
        recovered++;
      } catch (err) {
        failed++;
        console.error(
          JSON.stringify({
            event: "provisioner.recover_failed",
            workspaceId: ws.id,
            port: ws.port,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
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

    // Single-flight lock per public key prevents concurrent double-spawns.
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
    const existing = this.db.findActiveWorkspaceByPublicKey(canonicalJwk, now);
    if (existing) {
      await this.ensureRunning(existing);
      return {
        workspaceId: existing.id,
        createdAt: existing.created_at,
        expiresAt: existing.expires_at,
        resumed: true,
      };
    }

    const activeCount = this.db.countActiveWorkspaces(now);
    if (activeCount >= this.maxWorkspaces) {
      throw new HttpError(503, "demo at capacity");
    }

    const workspaceId = randomWorkspaceId();
    const port = this.allocateFixedPort();
    try {
      const spawned = await this.spawner.spawn(workspaceId, { port });
      const createdAt = this.now();
      const expiresAt = createdAt + this.ttlMs;

      this.db.insertWorkspace({
        id: workspaceId,
        email,
        public_key_jwk: canonicalJwk,
        port: spawned.port,
        data_dir: spawned.dataDir,
        host_token: spawned.hostToken,
        master_key_path: spawned.masterKeyPath,
        created_at: createdAt,
        expires_at: expiresAt,
      });

      return {
        workspaceId,
        createdAt,
        expiresAt,
        resumed: false,
      };
    } finally {
      this.reservedPorts.delete(port);
    }
  }

  createChallenge(body: unknown): ChallengeResult {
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
    const ws = this.db.findActiveWorkspaceByPublicKey(canonical, now);
    if (!ws) {
      throw new HttpError(404, "workspace not found or expired");
    }

    const challengeId = randomHex(16);
    const nonce = randomBytes(32);
    this.db.insertChallenge({
      id: challengeId,
      workspace_id: ws.id,
      nonce,
      created_at: now,
      used: 0,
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

    const challenge = this.db.getChallengeById(challengeId);
    const now = this.now();
    if (!challenge) {
      throw new HttpError(401, "invalid or expired challenge");
    }
    if (challenge.used !== 0 || now - challenge.created_at > CHALLENGE_TTL_MS) {
      throw new HttpError(401, "challenge expired or already used");
    }

    // Consume single-use challenge before verifying to prevent replay races.
    if (!this.db.markChallengeUsed(challengeId)) {
      throw new HttpError(401, "challenge already used");
    }

    const ws = this.db.getWorkspaceById(challenge.workspace_id);
    if (!ws || ws.expires_at <= now) {
      throw new HttpError(401, "workspace expired");
    }

    let jwk: EcP256PublicJwk;
    try {
      jwk = canonicalizePublicKeyJwk(JSON.parse(ws.public_key_jwk)).jwk;
    } catch {
      throw new HttpError(500, "corrupt workspace public key");
    }

    const sigBytes = base64ToBytes(signatureB64);
    const ok = await verifyEcdsaP256(jwk, challenge.nonce, sigBytes);
    if (!ok) {
      throw new HttpError(401, "invalid signature");
    }

    const token = randomHex(32);
    const tokenHash = sha256Hex(token);
    this.db.insertSession({
      token_hash: tokenHash,
      workspace_id: ws.id,
      created_at: now,
      expires_at: ws.expires_at,
    });

    const maxAgeSec = Math.max(1, Math.floor((ws.expires_at - now) / 1000));
    return {
      token,
      workspaceId: ws.id,
      createdAt: ws.created_at,
      expiresAt: ws.expires_at,
      maxAgeSec,
    };
  }

  authenticateRequest(req: Request): { session: SessionRow; workspace: WorkspaceRow } | null {
    const token = parseCookieValue(req.headers.get("cookie"), COOKIE_NAME);
    if (!token) return null;
    const tokenHash = sha256Hex(token);
    return this.db.getActiveSessionWithWorkspace(tokenHash, this.now());
  }

  async reapExpired(): Promise<number> {
    const now = this.now();
    const expired = this.db.listExpiredWorkspaces(now);
    for (const ws of expired) {
      try {
        await this.spawner.stop(ws.id);
      } catch {
        // Best-effort stop.
      }
      try {
        await this.spawner.cleanup?.(ws.id);
      } catch {
        // Best-effort cleanup.
      }
      try {
        rmSync(ws.data_dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
      try {
        rmSync(ws.master_key_path, { force: true });
      } catch {
        // Best-effort cleanup.
      }
      this.db.deleteWorkspace(ws.id);
    }
    this.db.deleteExpiredSessions(now);
    this.db.deleteExpiredChallenges(now - CHALLENGE_TTL_MS);
    return expired.length;
  }
}
