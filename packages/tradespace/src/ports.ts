/**
 * Clean minimal port interfaces for @agentix/tradespace.
 *
 * Architecture rule: @agentix/tradespace NEVER imports @agentix/sandbox or @agentix/harness.
 * `host/src/composition.ts` supplies real @agentix/sandbox implementations for these ports.
 */
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row, rows, type MoneyWire, type ReleaseState } from "@agentix/kernel";
import { Manifest as SpecManifest, type Statement } from "@agentix/spec";
import type { AssetList } from "@agentix/modes";

// ── Thread Manifest & Release types (read from thread_registry) ──────────────

export type Manifest = z.infer<typeof SpecManifest>;

export type Release = {
  id: number;
  hash: string;
  name: string;
  version: string;
  manifest: Manifest;
  trusted_by: "bundled" | "user" | null;
  state: ReleaseState;
  found_at: number;
};

export function parseStoredManifest(raw: unknown): Manifest {
  return SpecManifest.parse(raw);
}

export function kindOf(m: Manifest): "network" | "data" | "tool" {
  if (m.network) return "network";
  if (m.capabilities?.data || m.capabilities?.market_data) return "data";
  return "tool";
}

export function isSimulated(m: Manifest): boolean {
  return m.capabilities?.simulated === true || m.network?.id === "paper";
}

export function supportsFork(m: Manifest): boolean {
  return m.capabilities?.fork === true;
}

export function servesQuotes(m: Manifest): boolean {
  return m.capabilities?.market_data?.quotes === true;
}

export function tradesOnPaper(sectorMode: "paper" | "live", manifest: Manifest): boolean {
  return sectorMode === "paper" || isSimulated(manifest);
}

export function onPaper(db: Database, orbId: number): boolean {
  const r = db
    .query<{ paper: string | null; mode: string }, [number]>(
      "SELECT o.paper, s.mode FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?",
    )
    .get(orbId);
  return r !== null && (r.paper !== null || r.mode === "paper");
}

/** Every room pattern a manifest publishes, with its body schema descriptor. */
export function releasedRooms(m: Manifest): [string, unknown][] {
  const out: [string, unknown][] = [];
  const md = m.capabilities?.market_data;
  if (md) {
    for (const iv of md.intervals ?? []) {
      out.push([`market.${m.name}.{assets}.bar.${iv}`, { type: "bar" }]);
    }
    if (md.quotes) out.push([`market.${m.name}.{assets}.quote`, { type: "quote" }]);
    if (md.depth) out.push([`market.${m.name}.{assets}.depth`, { type: "depth" }]);
  }
  for (const topic of m.capabilities?.data?.topics ?? []) {
    out.push([`data.${m.name}.${topic.name}`, topic.body ?? {}]);
  }
  for (const [pattern, def] of Object.entries(m.rooms ?? {})) {
    out.push([pattern, def]);
  }
  return out;
}

const ReleaseRow = z.object({
  id: z.number(),
  hash: z.string(),
  name: z.string(),
  version: z.string(),
  manifest: z.string(),
  trusted_by: z.enum(["bundled", "user"]).nullable(),
  state: z.string(),
  found_at: z.number(),
});

function decodeRelease(r: z.infer<typeof ReleaseRow>): Release {
  return {
    id: r.id,
    hash: r.hash,
    name: r.name,
    version: r.version,
    manifest: parseStoredManifest(JSON.parse(r.manifest)),
    trusted_by: r.trusted_by,
    state: r.state as ReleaseState,
    found_at: r.found_at,
  };
}

export function byHash(db: Database, hash: string): Release | null {
  const r = row(ReleaseRow, db.query("SELECT id, hash, name, version, manifest, trusted_by, state, found_at FROM thread_registry WHERE hash = ?").get(hash));
  return r ? decodeRelease(r) : null;
}

export function installedRelease(db: Database, name: string): Release | null {
  const r = row(ReleaseRow, db.query("SELECT id, hash, name, version, manifest, trusted_by, state, found_at FROM thread_registry WHERE name = ? AND state = 'installed'").get(name));
  return r ? decodeRelease(r) : null;
}

export function installedReleases(db: Database): Release[] {
  return rows(ReleaseRow, db.query("SELECT id, hash, name, version, manifest, trusted_by, state, found_at FROM thread_registry WHERE state = 'installed' ORDER BY name").all()).map(decodeRelease);
}

export function listReleases(db: Database): Release[] {
  return rows(ReleaseRow, db.query("SELECT id, hash, name, version, manifest, trusted_by, state, found_at FROM thread_registry ORDER BY id").all()).map(decodeRelease);
}

export interface ManifestLookup {
  byHash(hash: string): Release | null;
  installed(name: string): Release | null;
  listInstalled(): Release[];
  listAll(): Release[];
}

export function createSqliteManifestLookup(db: Database): ManifestLookup {
  return {
    byHash: (hash) => byHash(db, hash),
    installed: (name) => installedRelease(db, name),
    listInstalled: () => installedReleases(db),
    listAll: () => listReleases(db),
  };
}

// ── Sandbox Port & Errors ────────────────────────────────────────────────────

export type ErrorKind = "rate_limited" | "unauthorized" | "venue_down" | "refused";

export class ThreadUnavailable extends Error {
  constructor(message: string, readonly kind?: ErrorKind) {
    super(message);
    this.name = "ThreadUnavailable";
  }
}

export class ThreadSaysNo extends ThreadUnavailable {
  constructor(message: string) {
    super(message, "refused");
    this.name = "ThreadSaysNo";
  }
}

export type SandboxScope =
  | { kind: "public"; release_hash: string; thread: string }
  | { kind: "instance"; instance_id: number; release_hash: string; thread: string; orb_id: number | null; sector_id: number };

export type AskOptions = { timeoutMs?: number; urgent?: boolean };

export type ComposerRooms = {
  rooms: { room: string; last: number; from?: string }[];
  refused?: string[];
};

export type ComposerAnswer =
  | { answer: "idle" }
  | { answer: "gather"; plan?: unknown; calls?: { id: string; connection: string; tool: string; input: unknown; deadline_ms: number }[] }
  | { answer: "commit"; save: string; outbox?: unknown[]; trace?: unknown[] }
  | { answer: "refused"; error: string; reason: string; bytes: number; limit: number };

export type ComposerHandle = {
  sockets: string;
  load(file: string, saved: string, surface: string, context?: string): Promise<ComposerRooms>;
  take(event: unknown): Promise<void>;
  next(): Promise<ComposerAnswer>;
  answer(answers: unknown): Promise<void>;
  stop(): Promise<void>;
};

export type SpawnComposerOptions = {
  owner?: symbol;
  deploymentId: number;
  dataDir: string;
};

export interface SandboxPort {
  call(scope: SandboxScope, tool: string, input: unknown, timeoutMs?: number): Promise<unknown>;
  ask(scope: SandboxScope, tool: string, input: unknown, opts?: AskOptions): Promise<unknown>;
  instrument(scope: SandboxScope, assets: AssetList, opts?: AskOptions): Promise<unknown>;
  statementOf(orbId: number, cursor: string | null, opts?: AskOptions): Promise<Statement>;
  balancesOf?(orbId: number): Promise<MoneyWire[]>;
  gateOf(target: { thread: string; orb_id: number }): { left_ms: number } | null;
  stopFor(orbId: number): Promise<void>;
  stopRelease(hash: string): Promise<void>;
  spawnComposer?(opts: SpawnComposerOptions): Promise<ComposerHandle>;
  sweepComposerProcs?(owner: symbol): Promise<void>;
}

export interface ToolsPort {
  call(
    tool: string,
    input: unknown,
    ctx: { host?: boolean; target?: { kind: "instance"; instanceId: number; sectorId: number; thread: string; releaseHash: string; orbId: number | null; paper: boolean } },
    opts?: { deadlineMs?: number },
  ): Promise<unknown>;
}
