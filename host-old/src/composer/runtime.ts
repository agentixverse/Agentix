import type { Database } from "bun:sqlite";
import { z } from "zod";
import { syncIssues } from "../reflex/adjustments";
import { append, type By } from "../trading/journal";
import { raiseKill, standingKills } from "../trading/kills";
import { actionsOf, closeExploration, isInFlight, MissionRow } from "../trading/positions";
import { spawnComposer, type ComposerAnswer, type ComposerHandle, type ComposerRooms } from "../sandbox/composer-spawn";
import { canonicalHash, row, rows, sqlList } from "@agentix/kernel";
import { NARRATIVE } from "@agentix/spec";
import { capped } from "../agents/reads";
import { MODES } from "../modes";
import { DEPLOYMENT_HELD, MISSION_OPEN } from "../lifecycle/machines";
import { deploymentProgram, deploymentVersions, fileHash, readVersionSaves, writeSave as persistSave, writeVersionSave } from "./store";
import { CheckAnswer, composerCheck } from "./wasm";
import { deploymentSystem } from "./system";
import { boundedToolRecord, resolveThreadTool, routeToolAsk, TOOL_ASK_CAUSE, toolReplyEvent, type RecordedToolReply } from "./recorded-tool";
import { targetOf } from "../reflex/lanes";
import { GatherPlan, runGatherPlan, runPureTool, type PureInvokeFn, type UsesMap } from "../reflex/pure-tools";

// What crosses the program's bindings and its `check`, read by shape (shapes.rs), never assumed.

// The side names a built mode declares (its test part's fill words): a journaled side is written only if one of these.
const NAMES_A_SIDE = new Set(Object.values(MODES).flatMap((m) => (m.test ? [m.test.fills.openSide, m.test.fills.closeSide] : [])));
const SavedMissions = z.looseObject({
  missions: z.record(z.string(), z.looseObject({ open_asks: z.array(z.union([z.string(), z.looseObject({ id: z.string().optional() })])).optional() })).optional(),
});
const ToolCall = z.object({ connection: z.string(), tool: z.string(), input: z.unknown(), deadline_ms: z.number() });
const DoorAsk = z.object({ id: z.string(), mission: z.number(), block: z.string(), block_id: z.string().optional(), to: z.string(), body: z.unknown() });
const AgentAsk = z.object({ id: z.string(), mission: z.number(), block: z.string(), to: z.string(), body: z.looseObject({ type: z.custom<keyof typeof NARRATIVE>((t) => typeof t === "string" && Object.hasOwn(NARRATIVE, t)).optional(), content: z.record(z.string(), z.unknown()).optional() }) });
const ToolAnswer = z.object({ output: z.unknown(), pure: z.boolean().optional() });
const TraceLine = z.object({ mission: z.number(), block: z.string(), id: z.string().optional(), from: z.string(), to: z.string() });
const DoorReport = z.looseObject({
  status: z.enum(["refused", "sent", "unknown", "resting", "done", "failed"]).optional(),
  filled: z.string().optional(),
  price: z.number().optional(),
  trade: z.string().optional(),
  reason: z.string().optional(),
  coin: z.string().optional(),
  side: z.string().optional(),
  value: z.unknown().optional(),
  error: z.looseObject({ kind: z.string(), message: z.string() }).optional(),
});
const V2AskBody = z.looseObject({
  tool: z.string(),
  scope: z.string().optional(),
  input: z.unknown().optional(),
  deadline_ms: z.number().nullable().optional(),
  retries: z.number().optional(),
  try: z.boolean().optional(),
  as: z.string().nullable().optional(),
  node_id: z.string().optional(),
  money: z.boolean().optional(),
  commit: z.boolean().optional(),
});
const FileUsesSchema = z.looseObject({
  uses: z.record(
    z.string(),
    z.looseObject({
      orb: z.string().optional(),
      thread: z.string().optional(),
      in_test: z.string().optional(),
    }),
  ).optional(),
});
const MissionEventShape = z.looseObject({
  kind: z.string().optional(),
  connection: z.string().optional(),
  body: z.looseObject({
    mission: z.number().optional(),
    closed: z.boolean().optional(),
  }).optional(),
});
const Surface = z.object({ tools: z.record(z.string(), z.object({ pure: z.boolean().optional() }).loose()).optional() }).loose();

function parseUsesOf(file: string): UsesMap {
  try {
    const parsed = FileUsesSchema.safeParse(JSON.parse(file));
    if (!parsed.success || !parsed.data.uses) return {};
    const out: UsesMap = {};
    for (const [k, v] of Object.entries(parsed.data.uses)) {
      out[k] = {
        ...(v.orb !== undefined ? { orb: v.orb } : {}),
        ...(v.thread !== undefined ? { thread: v.thread } : {}),
        ...(v.in_test !== undefined ? { in_test: v.in_test } : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}


const HOST: By = { kind: "host" };
const COMPOSER: By = { kind: "composer" };

export type ProgramDeps = {
  /** Ownership token for the sweep registry; every program of one manager shares it. */
  owner?: symbol;
  db: Database;
  deploymentId: number;
  sectorId: number;
  orbId: number;
  dataDir: string;
  /** Optional override for reading `{ file, surface, save }` (defaults to `deploymentProgram`). */
  readProgram?: () => { file: string; surface: string; save: string | null } | null;
  /** Optional override for persisting the commit save (defaults to `writeSave`). */
  writeSave?: (save: string) => void;
  /** Optional `check(file, surface)` override (defaults to `composerCheck`). */
  checkFile?: (file: string, surface: string) => Promise<unknown>;
  /** Executes a tool call for `gather`. Returns `{ output, pure? }` or throws. */
  callTool?: (call: { connection: string; tool: string; input: unknown; deadline_ms: number }) => Promise<{ output: unknown; pure?: boolean }>;
  /** Executes a door ask (`to` is a trade/orb scope). Must be idempotent by `ask.id`. */
  sendDoorAsk: (ask: { id: string; mission: number; block: string; block_id?: string; to: string; body: unknown }) => Promise<{
    status?: "refused" | "sent" | "unknown" | "resting" | "done" | "failed";
    filled?: string;
    price?: number;
    trade?: string;
    reason?: string;
    coin?: string;
    side?: string;
    value?: unknown;
    error?: { kind: string; message: string };
  }>;
  /** Called when `next`/`answer` returns `refused` (e.g. `commit_too_large`). */
  onRefused?: (r: { error: string; reason: string; bytes: number; limit: number }) => void;
  /** Optional hook to simulate a crash between Commit (storage write) and Send (outbox delivery). */
  beforeSend?: (commit: Extract<ComposerAnswer, { answer: "commit" }>) => void;
  /** Optional hook called whenever Composer emits an `agent` outbox ask (e.g. `agent.read`, `scout.answered`). */
  onAgentAsk?: (ask: { id: string; mission: number; block: string; to: string; type: string; content: Record<string, unknown> }) => void;
  /** Optional room subscriber: joins each `(instanceId, room)` returned by `load` and forwards messages to `onMessage`. */
  subscribeRoom?: (
    room: string,
    last: number,
    onMessage: (msg: { room: string; body?: unknown[]; time?: number; visible_at?: number; sent?: number }) => void,
    opts?: { from?: string; instanceId?: number | null },
  ) => (() => void) & { setLast?: (last: number) => void };
};

export type RunningProgram = {
  handle: ComposerHandle;
  rooms: ComposerRooms["rooms"];
  /** The version new missions start under, as a file hash (F1). Moves on `addVersion`. */
  readonly currentVersionHash: string;
  /** Loads one more version beside the live ones (F1): new missions start it, old missions keep theirs. No restart. */
  addVersion: (version: { hash: string; file: string; surface: string; save?: string | null }) => Promise<void>;
  /** Re-plans room subscriptions against live bindings + loaded versions (manager `sync()`): stopped lanes detach, broken ones throw naming handle/reason. */
  syncRooms: () => Promise<void>;
  /** Delivers an event to `take` and drains the cycle (`next` / `gather` / `commit` / `refused`). */
  deliver: (event: unknown) => Promise<void>;
  /** Drains any pending work (e.g. `resend` outbox after restart). */
  drain: () => Promise<void>;
  stop: () => Promise<void>;
};

/**
 * Q6 (runtime case "It restarts while a mission is still exploring"):
 * Close any exploring mission of this deployment with nothing in flight, journal its open scout asks
 * as `timeout`, and strip those closed missions from `save.missions` while keeping `save.outbox` intact.
 * One commit: the timeouts, the closes and their `mission.closed` entries land together or not at all,
 * so a failed close leaves the mission exploring for the retry.
 */
export function prepareRestartSave(db: Database, deploymentId: number, sectorId: number, rawSave: string | null): string {
  return db.transaction(() => prepareRestartSaveIn(db, deploymentId, sectorId, rawSave))();
}

function askAlreadyFailed(db: Database, sectorId: number, askId: string): boolean {
  return !!db.query("SELECT 1 FROM journal WHERE sector_id = ? AND type = 'block.failed' AND cause = ? LIMIT 1").get(sectorId, askId);
}

function journalRestartAsks(
  db: Database,
  sectorId: number,
  missionId: number | null,
  openAsks: unknown[] | undefined,
): void {
  for (const ask of openAsks ?? []) {
    const askId = typeof ask === "string" ? ask : ((ask as { id?: string })?.id ?? "");
    if (!askId || askAlreadyFailed(db, sectorId, askId)) continue;
    append(db, {
      sector_id: sectorId,
      mission_id: missionId,
      type: "block.failed",
      by: HOST,
      cause: askId,
      content: {
        block: "scout",
        to: "scout",
        values: {},
        error: { kind: "timeout", message: "host restarted while mission was exploring" },
      },
    });
  }
}

function stripClosedFromSave(
  db: Database,
  sectorId: number,
  missionsMap: Record<string, { open_asks?: unknown }> | null | undefined,
): boolean {
  if (!missionsMap) return false;
  let changed = false;
  for (const [key, entry] of Object.entries(missionsMap)) {
    const mid = Number(key);
    if (!Number.isFinite(mid)) continue;
    const state = row(z.object({ state: z.string() }), db.query("SELECT state FROM missions WHERE id = ?").get(mid))?.state;
    if (state !== undefined && state !== "closed") continue;
    // Mission was already closed (e.g. by boot recovery, pause or kill) before restart prep ran:
    // closed missions reject mission-scoped block.failed, so journal any unjournaled open asks on the sector.
    journalRestartAsks(db, sectorId, null, Array.isArray(entry?.open_asks) ? entry.open_asks : undefined);
    delete missionsMap[key];
    changed = true;
  }
  return changed;
}

function prepareRestartSaveIn(db: Database, deploymentId: number, sectorId: number, rawSave: string | null): string {
  const exploring = rows(
    MissionRow,
    db.query("SELECT * FROM missions WHERE deployment_id = ? AND state = 'exploring'").all(deploymentId)
  );
  let changed = false;
  let parsed: z.infer<typeof SavedMissions> | null = null;
  if (rawSave && rawSave !== "null") {
    try {
      parsed = SavedMissions.parse(JSON.parse(rawSave));
    } catch {
      parsed = null;
    }
  }
  const missionsMap = parsed?.missions ?? null;

  for (const m of exploring) {
    if (actionsOf(db, m.id).some(isInFlight)) continue;
    // Journal any open scout asks as `timeout` BEFORE closing the mission (closed missions reject block.failed).
    const entry = missionsMap?.[String(m.id)];
    if (entry) {
      journalRestartAsks(db, sectorId, m.id, entry.open_asks);
      delete missionsMap![String(m.id)];
      changed = true;
    }
    closeExploration(db, m.id, HOST);
  }
  if (stripClosedFromSave(db, sectorId, missionsMap)) changed = true;
  if (!rawSave || rawSave === "null") return "";
  if (!changed || !parsed) return rawSave;
  return JSON.stringify(parsed);
}

/**
 * The multi-version restart preparation (F1): exploring missions are closed and journaled once, and stripped
 * from every version's save, so no version keeps a mission the host has closed. One commit, as above.
 */
function prepareRestartSaves(db: Database, deploymentId: number, sectorId: number, saves: (string | null)[]): string[] {
  return db.transaction(() => prepareRestartSavesIn(db, deploymentId, sectorId, saves))();
}

function prepareRestartSavesIn(db: Database, deploymentId: number, sectorId: number, saves: (string | null)[]): string[] {
  const parsedSaves = saves.map((raw) => {
    if (!raw || raw === "null") return null;
    try { return SavedMissions.parse(JSON.parse(raw)) as { missions?: Record<string, { open_asks?: unknown }> }; } catch { return null; }
  });
  const exploring = rows(MissionRow, db.query("SELECT * FROM missions WHERE deployment_id = ? AND state = 'exploring'").all(deploymentId));
  for (const m of exploring) {
    if (actionsOf(db, m.id).some(isInFlight)) continue;
    for (const parsed of parsedSaves) {
      const entry = parsed?.missions?.[String(m.id)];
      if (!entry) continue;
      journalRestartAsks(db, sectorId, m.id, Array.isArray(entry.open_asks) ? entry.open_asks : undefined);
      delete parsed.missions![String(m.id)];
    }
    closeExploration(db, m.id, HOST);
  }
  for (const parsed of parsedSaves) stripClosedFromSave(db, sectorId, parsed?.missions);
  return saves.map((raw, i) => {
    if (!raw || raw === "null") return "";
    const parsed = parsedSaves[i];
    if (!parsed) return raw;
    return JSON.stringify(parsed);
  });
}

/**
 * Boot-time restart prep across every deployment with a saved composer state (F12): runs during
 * `trading.recover()` BEFORE quiet explorations are closed and BEFORE scouts tick, so open scout asks
 * get `block.failed` on their mission before `mission.closed` and can never race the boot order.
 */
export function prepareAllRestartSaves(db: Database): void {
  const DepSaveRow = z.object({
    id: z.number(),
    sector_id: z.number(),
    save: z.string(),
    version_id: z.number().nullable(),
    file: z.string().nullable(),
  });
  const deps = rows(
    DepSaveRow,
    db.query("SELECT id, sector_id, save, version_id, file FROM deployments WHERE save IS NOT NULL AND save != '' AND save != 'null'").all(),
  );
  if (!deps.length) return;
  db.transaction(() => {
    for (const dep of deps) {
      let currentHash: string | null = null;
      if (dep.version_id != null) {
        currentHash = row(z.object({ hash: z.string() }), db.query("SELECT hash FROM template_versions WHERE id = ?").get(dep.version_id))?.hash ?? null;
      }
      if (!currentHash && dep.file) {
        try { currentHash = fileHash(dep.file); } catch { currentHash = null; }
      }
      const saves = readVersionSaves(dep.save, currentHash);
      if (!saves.size) {
        const cleaned = prepareRestartSaveIn(db, dep.id, dep.sector_id, dep.save);
        if (cleaned !== dep.save) persistSave(db, dep.id, cleaned);
        continue;
      }
      const keys = [...saves.keys()];
      const values = keys.map((k) => saves.get(k)!);
      const cleaned = prepareRestartSavesIn(db, dep.id, dep.sector_id, values);
      const next: Record<string, string> = {};
      let changed = false;
      for (let i = 0; i < keys.length; i++) {
        next[keys[i]!] = cleaned[i]!;
        if (cleaned[i] !== values[i]) changed = true;
      }
      if (changed) persistSave(db, dep.id, JSON.stringify(next));
    }
  }).immediate();
}

const askMadeAction = (db: Database, missionId: number, askId: string) => !!db.query("SELECT 1 FROM actions WHERE mission_id = ? AND ask_id = ? LIMIT 1").get(missionId, askId);
const missionClosed = (db: Database, id: number) => row(z.object({ state: z.string() }), db.query("SELECT state FROM missions WHERE id = ?").get(id))?.state === "closed";

/** An ask for a mission closed before it was sent: a door ask is journaled `refused` on the sector, and an
 * agent ask's own entry is written on the sector instead of the closed mission. Nothing is sent. */
function skipClosed(db: Database, sectorId: number, ask: { id: string; mission: number; block: string; to: string; body: unknown }, door: boolean) {
  if (alreadyJournaled(db, sectorId, ask.id)) return;
  if (door) {
    const side = (ask.body as { order?: { side?: unknown } } | null)?.order?.side;
    append(db, {
      sector_id: sectorId, mission_id: null, type: "refused", by: HOST, cause: ask.id,
      content: { mission_id: ask.mission, ...(typeof side === "string" && NAMES_A_SIDE.has(side) ? { side } : { effect: "close" as const }), step: "send", reason: `mission ${ask.mission} closed before its ask ${ask.id} was sent` },
    });
    return;
  }
  const a = AgentAsk.parse(ask);
  const type = a.body.type ?? "block.notified";
  if (type === "block.notified" || type === "block.asked" || type === "block.cant_say") return;
  append(db, { sector_id: sectorId, mission_id: null, type, by: COMPOSER, cause: a.id, content: a.body.content ?? { block: a.block, ...a.body } });
}

/** The host's own handles a strategy may `ask` or `use`: no thread provides them, so none is installed (agent-channel.mdx). */
export const HOST_HANDLES = ["scout", "user", "journal"] as const;
export const isHostHandle = (name: string): boolean => (HOST_HANDLES as readonly string[]).includes(name);


function alreadyJournaled(db: Database, sectorId: number, cause: string): boolean {
  return !!db.query("SELECT 1 FROM journal WHERE sector_id = ? AND cause = ? LIMIT 1").get(sectorId, cause);
}

/**
 * Starts one workerd composer program for a deployment:
 * 1. Runs `check(file, surface)` against the stored surface before `load`.
 * 2. Prepares restart state (Q6: closes exploring missions, strips them from `save.missions`, keeps `outbox`).
 * 3. Calls `load(file, saved)`, joins returned rooms, and drains any `resend` outbox.
 */
export async function startProgram(deps: ProgramDeps): Promise<RunningProgram> {
  const prog = deps.readProgram ? deps.readProgram() : deploymentProgram(deps.db, deps.deploymentId);
  if (!prog) throw new Error(`deployment ${deps.deploymentId} has no strategy file`);

  // Every active version (F1): oldest first, current last, so loading in order ends on `current`.
  // The readProgram override (a single file) loads only that one version.
  const versions = deps.readProgram
    ? [{ hash: fileHash(prog.file), file: prog.file, surface: prog.surface, save: prog.save, current: true }]
    : deploymentVersions(deps.db, deps.deploymentId);
  const versionsOrSingle = versions.length ? versions : [{ hash: fileHash(prog.file), file: prog.file, surface: prog.surface, save: prog.save, current: true }];
  let currentVersionHash = versionsOrSingle[versionsOrSingle.length - 1]!.hash;
  const currentHashNow = (): string | null => {
    const vid = row(z.object({ version_id: z.number().nullable() }), deps.db.query("SELECT version_id FROM deployments WHERE id = ?").get(deps.deploymentId))?.version_id ?? null;
    if (vid == null) return currentVersionHash;
    const hash = row(z.object({ hash: z.string() }), deps.db.query("SELECT hash FROM template_versions WHERE id = ?").get(vid))?.hash;
    return hash ?? currentVersionHash;
  };

  // Before load and restart: run check(file, surface) against the stored surface (Q4). It answers `composer.check`'s
  // `{ passed, refusals }`, the same shape the deploy-time check reads.
  const checked = CheckAnswer.parse(deps.checkFile ? await deps.checkFile(prog.file, prog.surface) : composerCheck(prog.file, prog.surface));
  if (checked.passed !== true) {
    throw new Error(`composer check refused deployment ${deps.deploymentId}: ${checked.refusals?.map((r) => r.reason ?? "refused").join("; ") || "it didn't pass"}`);
  }

  const sentAskIds = new Set<string>();
  const subs = new Map<string, { off: (() => void) & { setLast?: (last: number) => void }; last: number; keys: Map<string | undefined, { last: number; from?: string }[]>; lastSent?: number }>();
  let stopped = false;

  const handle = await spawnComposer({
    owner: deps.owner,
    deploymentId: deps.deploymentId,
    dataDir: deps.dataDir,
    handlers: {
      bus: async (payload) => {
        if (!deps.callTool) throw new Error("no bus tool handler configured");
        return await deps.callTool(ToolCall.parse(payload));
      },
      trade: async (payload) => deps.sendDoorAsk(DoorAsk.parse(payload)),
      storage: async (payload) => {
        const { save, version } = z.object({ save: z.string(), version: z.string().optional() }).parse(payload);
        if (deps.writeSave) deps.writeSave(save);
        else if (typeof version === "string" && version) writeVersionSave(deps.db, deps.deploymentId, fileHash(version), save, currentHashNow());
        else writeVersionSave(deps.db, deps.deploymentId, currentVersionHash, save, currentHashNow());
        return { ok: true };
      },
      agent: async (payload) => {
        // Journal `block.*` entries for the mission's scout to hear (agent-channel).
        const ask = AgentAsk.parse(payload);
        const type = ask.body.type ?? "block.notified";
        const content = ask.body.content ?? { block: ask.block, ...ask.body };
        // Suppress benign tick-0 warmup `block.cant_say` (`why: "missing"`) on initial mission start before
        // bars/indicators gather, while preserving all live-position `block.cant_say` alerts.
        const isTick0Warmup =
          type === "block.cant_say" &&
          content.why === "missing" &&
          ask.id.startsWith(`journal.mission:${ask.mission}.block.cant_say.`) &&
          !deps.db.query("SELECT 1 FROM actions WHERE mission_id = ? AND kind = 'trade' LIMIT 1").get(ask.mission);
        if (isTick0Warmup) return { ok: true };
        const isClosed = missionClosed(deps.db, ask.mission);
        // Never emit ghost block prompts/notifications onto sector journal (`mission_id = null`) after mission close.
        if (isClosed && (type === "block.notified" || type === "block.asked" || type === "block.cant_say")) {
          return { ok: true };
        }
        if (!alreadyJournaled(deps.db, deps.sectorId, ask.id)) {
          // Rechecked here, after the hop: a pause or a kill may have closed the mission on the way (D6).
          append(deps.db, {
            sector_id: deps.sectorId,
            // A strategy's note (`sys.journal.note`) is its deployment's, so its pages find it.
            ...(type === "note" ? { deployment_id: deps.deploymentId } : {}),
            mission_id: isClosed ? null : ask.mission,
            type,
            by: COMPOSER,
            cause: ask.id,
            content,
          });
        }
        deps.onAgentAsk?.({ id: ask.id, mission: ask.mission, block: ask.block, to: ask.to, type, content });
        return { ok: true };
      },
    },
  });

  try {
  // One `LoadedVersion` per active version (F1): each loads with its own saved state, held answers and
  // rounds kept apart in the one program. The first goes through `load` (which resets), the rest are added.
  const preparedSaves = versionsOrSingle.length > 1
    ? prepareRestartSaves(deps.db, deps.deploymentId, deps.sectorId, versionsOrSingle.map((v) => v.save))
    : [prepareRestartSave(deps.db, deps.deploymentId, deps.sectorId, versionsOrSingle[0]!.save)];
  const allRooms = new Map<string, ComposerRooms["rooms"][number]>();
  const usesByHash = new Map<string, UsesMap>();
  for (const [i, v] of versionsOrSingle.entries()) {
    usesByHash.set(v.hash, parseUsesOf(v.file));
    // The first load carries the run's `sys` values (composer/system.ts); later versions share the program's context.
    const loaded = i === 0
      ? await handle.load(v.file, preparedSaves[i]!, v.surface, JSON.stringify({ sys: deploymentSystem(deps.db, deps.deploymentId, v.hash) }))
      : await handle.loadVersion(v.file, preparedSaves[i]!, v.surface);
    if (loaded.refused && loaded.refused.length > 0) {
      throw new Error(`composer load refused deployment ${deps.deploymentId}: ${loaded.refused.join("; ")}`);
    }
    for (const r of loaded.rooms) {
      const k = `${r.key ?? ""}\0${r.from ?? ""}\0${r.room}`;
      const prev = allRooms.get(k);
      allRooms.set(k, { ...(r.key ? { key: r.key } : {}), ...(r.from ? { from: r.from } : {}), room: r.room, last: Math.max(prev?.last ?? 0, r.last) });
    }
  }
  const usesFor = (version?: string): UsesMap => {
    if (version) {
      const hit = usesByHash.get(fileHash(version));
      if (hit) return hit;
    }
    return usesByHash.get(currentVersionHash) ?? {};
  };
  const loaded = { rooms: [...allRooms.values()] };

  const parsedSurface = (() => {
    try {
      return Surface.parse(JSON.parse(prog.surface));
    } catch {
      return {};
    }
  })();

  let draining: Promise<void> = Promise.resolve();
  let lastDeploymentState: string | null = null;
  let depEventSeq = 0;

  const openMissions = () =>
    rows(z.object({ id: z.number(), hash: z.string().nullable() }), deps.db.query(`SELECT m.id AS id, tv.hash AS hash FROM missions m LEFT JOIN template_versions tv ON tv.id = m.version_id WHERE m.deployment_id = ? AND m.state IN ${sqlList(MISSION_OPEN)} ORDER BY m.id`).all(deps.deploymentId));
  const knownOpenMissions = new Set<number>(openMissions().map((m) => m.id));
  const missionsForVersion = (version: string | undefined) => {
    if (!version) return openMissions();
    const hash = fileHash(version);
    return openMissions().filter((m) => (m.hash ?? currentVersionHash) === hash);
  };

  async function syncDeploymentState(): Promise<void> {
    const dep = row(z.object({ state: z.string() }), deps.db.query("SELECT state FROM deployments WHERE id = ?").get(deps.deploymentId));
    if (!dep) return;
    const state = DEPLOYMENT_HELD.find((s) => s === dep.state) ?? "deployed";
    if (state === lastDeploymentState) return;
    lastDeploymentState = state;
    const err = await handle.take({ kind: "deployment", id: `dep:${deps.deploymentId}:${state}:${++depEventSeq}`, state });
    if (typeof err === "string" && err.length > 0) throw new Error(`composer take(deployment) refused: ${err}`);
  }

  /** Retire in-place any closed mission (traded or exploration) so closed missions never keep ticking in Composer save. */
  async function syncClosedMissions(): Promise<void> {
    for (const mid of [...knownOpenMissions]) {
      if (!missionClosed(deps.db, mid)) continue;
      knownOpenMissions.delete(mid);
      const err = await handle.take({ kind: "connection", id: `mission:closed:${mid}`, connection: "mission", body: { mission: mid, closed: true } });
      if (typeof err === "string" && err.length > 0) throw new Error(`composer take(mission closed) refused: ${err}`);
    }
  }

  // A socket failure while stopping is not an error: the stop kills the proc (and its socket),
  // so a cycle that was mid-flight gets ECONNREFUSED on its next call. Without this swallow the
  // rejection becomes an unhandled one and the host exits 1 on SIGTERM.
  const guard = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (err) {
      if (stopped) return undefined;
      throw err;
    }
  };

  async function runCycle(): Promise<void> {
    if (stopped) return;
    await guard(() => syncDeploymentState());
    if (stopped) return;
    await guard(() => syncClosedMissions());
    if (stopped) return;
    const first = await guard(() => handle.next());
    if (first === undefined) return;
    let ans: ComposerAnswer = first;
    while (!stopped && ans.answer !== "idle") {
      if (ans.answer === "refused") {
        stopped = true;
        deps.onRefused?.(ans);
        await handle.stop();
        return;
      }
      if (ans.answer === "gather") {
        if (ans.plan && Object.keys(ans.plan).length > 0) {
          const uses = usesFor(ans.version);
          const invoke: PureInvokeFn = async (scope, tool, input) => {
            const resolvedThread = uses[scope]?.thread ?? uses[scope]?.orb ?? scope;
            const local = runPureTool(`${resolvedThread}.${tool}`, input);
            if (local) return local;
            try {
              const res = ToolAnswer.parse(await handle.callBinding("bus", {
                connection: scope,
                tool: `${resolvedThread}.${tool}`,
                input,
                deadline_ms: 5_000,
              }));
              return { output: res.output };
            } catch (err) {
              return { error: { kind: "tool", message: err instanceof Error ? err.message : String(err) } };
            }
          };
          const parsedPlan = GatherPlan.safeParse(ans.plan);
          const planAnswers = parsedPlan.success
            ? await runGatherPlan(parsedPlan.data, invoke, uses)
            : Object.fromEntries(
                Object.keys(ans.plan).map((k) => [
                  k,
                  { error: { kind: "invalid_plan", message: parsedPlan.error.issues[0]?.message ?? "invalid gather plan" } },
                ]),
              );
          const answered = await guard(() => handle.answer({ answers: planAnswers }));
          if (answered === undefined) return;
          ans = answered;
          continue;
        }
        const answers: unknown[] = [];
        for (const call of ans.calls) {
          const answered_at = Date.now();
          try {
            const res = ToolAnswer.parse(await handle.callBinding("bus", call));
            const isPure = res.pure ?? parsedSurface.tools?.[call.tool]?.pure ?? false;
            // An answer for a tool that isn't `pure` goes in the journal of the open missions on this version (F1),
            // since each reads it, so a replay can read it (runtime "A tool's answer"); its cause names the cycle's
            // event, the call and its input.
            if (!isPure) {
              const cause = `${ans.event ? `${ans.event}:` : ""}${call.connection}:${call.tool}:${canonicalHash(call.input)}`;
              const answer = capped(JSON.stringify(res.output ?? null));
              for (const m of missionsForVersion(ans.version)) {
                append(deps.db, { sector_id: deps.sectorId, mission_id: m.id, type: "tool.answered", by: COMPOSER, cause, content: { connection: call.connection, tool: call.tool, input: call.input, answer } });
              }
            }
            answers.push({ connection: call.connection, answered_at, output: res.output });
          } catch (err) {
            answers.push({
              connection: call.connection,
              answered_at,
              error: { kind: "tool", message: err instanceof Error ? err.message : String(err) },
            });
          }
        }
        const answered = await guard(() => handle.answer({ answers }));
        if (answered === undefined) return;
        ans = answered;
        continue;
      }
      if (ans.answer === "commit") {
        // Destructure the narrowed fields first: the guard closures below would otherwise capture `ans`
        // and widen it back to the full union.
        const { save, version, outbox, trace } = ans;
        const uses = usesFor(version);
        // 1. Write the commit through `agentix:storage` first (runtime rule 7), under its version (F1).
        const wrote = await guard(() => handle.callBinding("storage", { save: JSON.stringify(save), version }));
        if (wrote === undefined) return;
        // Journal this cycle's block state changes the pane reads (H-S3a), filtered to transitions into
        // `listening` or `passed` — those are the ones that move the current node; other changes are not journaled.
        for (const raw of trace.lines) {
          const line = TraceLine.parse(raw);
          if (line.to !== "listening" && line.to !== "passed") continue;
          append(deps.db, { sector_id: deps.sectorId, mission_id: line.mission, type: "block.moved", by: COMPOSER, cause: trace.event, content: { block: line.block, ...(line.id === undefined ? {} : { id: line.id }), from: line.from, to: line.to } });
        }
        // A block that failed with no `try` aborts its mission (composer/missions rule 6). Nothing manages what it holds
        // any more, so the mission is flattened: its resting orders cancelled and its position closed, the same in a test.
        for (const raw of trace.lines) {
          const line = TraceLine.parse(raw);
          if (line.to !== "failed") continue;
          // An exploration holds nothing: its abort ends it as before. Only a mission holding money is flattened.
          const held = (deps.db.query("SELECT state FROM missions WHERE id = ?").get(line.mission) as { state: string } | null)?.state;
          if (held !== "live" && held !== "closing") continue;
          const note = trace.notes.find((n) => n.startsWith(`${line.block}:`));
          raiseKill(deps.db, deps.sectorId, { reason: "mission_aborted", scope: { kind: "mission", id: line.mission }, level: "flatten", why: `block ${line.block} failed and the strategy doesn't handle it${note ? `: ${note.slice(line.block.length + 1).trim()}` : ""}` }, HOST);
          syncIssues(deps.db, deps.sectorId);
        }
        // Test hook: allows simulating a crash between Commit and Send.
        deps.beforeSend?.(ans);
        // 2. Send outbox asks (idempotent by ask.id).
        for (const ask of outbox) {
          if (sentAskIds.has(ask.id)) continue;
          sentAskIds.add(ask.id);
          const v2Body = V2AskBody.safeParse(ask.body);
          // Routed by operation (`<scope>.<op>`), never by orb scope: door operations go to the bound-orb Door
          // even with the guest flag false; an affirmative flag on any other operation is a conflict and is
          // refused with no effect (never the Bus, never the Door); other operations go to the bound Bus.
          const route = routeToolAsk(v2Body.success ? v2Body.data.tool : null, v2Body.success ? v2Body.data.money : undefined);
          const isMoneyAsk = route === "door";
          const isConflictAsk = route === "conflict";
          const isAgentAsk = !isMoneyAsk && !isConflictAsk && (isHostHandle(ask.to) || (v2Body.success && v2Body.data.tool.startsWith("sys.")));
          // A pause or a kill may have closed the mission since the commit (D6). Its ask is not sent: it goes on
          // the sector's record, and the rest of the outbox, other missions' exits among them, still goes. A door
          // ask that already made an action is a replay: the door answers it from the record (runtime rule 8).
          if (missionClosed(deps.db, ask.mission) && !(isMoneyAsk && askMadeAction(deps.db, ask.mission, ask.id))) {
            skipClosed(deps.db, deps.sectorId, ask, isMoneyAsk);
            continue;
          }
          if (isMoneyAsk) {
            const tradeRes = await guard(() => handle.callBinding("trade", ask));
            if (tradeRes === undefined) return;
            const report = DoorReport.parse(tradeRes);
            // An order still in flight (`sent` or `unknown`, e.g. lost reply or pending cancel-replace)
            // stays Waiting in Composer until `answerLater` delivers the settled fill/resting/failure.
            if (report.status === "sent" || report.status === "unknown") continue;
            const isErr = report.error !== undefined || report.status === "failed" || report.status === "refused";
            const connEvent = isErr
              ? {
                  kind: "connection",
                  id: `door:${ask.id}`,
                  connection: ask.to,
                  time: Date.now(),
                  error: {
                    kind: report.error?.kind ?? (report.status === "refused" ? "refused" : "venue"),
                    message: report.error?.message ?? report.reason ?? "order failed",
                    ask: ask.id,
                  },
                }
              : {
                  kind: "connection",
                  id: `door:${ask.id}`,
                  connection: ask.to,
                  time: Date.now(),
                  body: report.value !== undefined ? { ask: ask.id, value: report.value } : { ask: ask.id, ...report },
                };
            const takeErr = await guard(() => handle.take(connEvent));
            if (takeErr === undefined) return;
            if (typeof takeErr === "string" && takeErr.length > 0) throw new Error(`composer take(door) refused: ${takeErr}`);
          } else if (isConflictAsk) {
            // Affirmative `money` on a non-door operation: refused, no binding is invoked, nothing is sent.
            const takeErr = await guard(() => handle.take({ kind: "connection", id: `tool:${ask.id}`, connection: ask.to, time: Date.now(), error: { kind: "refused", message: `the ask names a conflicting money flag for ${v2Body.success ? v2Body.data.tool : "unknown"}`, ask: ask.id } }));
            if (takeErr === undefined) return;
            if (typeof takeErr === "string" && takeErr.length > 0) throw new Error(`composer take(conflict) refused: ${takeErr}`);
          } else if (isAgentAsk) {
            const sent = await guard(() => handle.callBinding("agent", ask));
            if (sent === undefined) return;
          } else if (v2Body.success) {
            // Non-money effectful thread tool call (e.g. tg.send, telegram.send).
            const resolvedTool = resolveThreadTool(v2Body.data.tool, uses);
            const input = v2Body.data.input ?? {};
            const toolHandle = v2Body.data.tool.includes(".") ? v2Body.data.tool.split(".")[0]! : ask.to;
            const toolOp = v2Body.data.tool.includes(".") ? v2Body.data.tool.split(".").slice(1).join(".") : v2Body.data.tool;
            const bindingRow = deps.db
              .query<{ instance_id: number; release_hash: string; orb_id: number | null; stopped_at: number | null }, [number, string]>(
                `SELECT b.instance_id, i.release_hash, o.id AS orb_id, b.stopped_at
                 FROM deployment_bindings b
                 JOIN instances i ON i.id = b.instance_id
                 LEFT JOIN orbs o ON o.instance_id = i.id
                 WHERE b.deployment_id = ? AND b.handle = ?
                 LIMIT 1`,
              )
              .get(deps.deploymentId, toolHandle);
            let reply: RecordedToolReply;
            let pure = parsedSurface.tools?.[resolvedTool]?.pure === true;
            let preDispatchRefused = !bindingRow || bindingRow.stopped_at !== null;
            try {
              const res = await guard(() => handle.callBinding("bus", {
                connection: ask.to,
                tool: resolvedTool,
                input,
                deadline_ms: v2Body.data.deadline_ms ?? 10_000,
              }));
              if (res === undefined) return;
              const parsed = ToolAnswer.parse(res);
              pure = parsed.pure ?? pure;
              reply = { version: 2, status: "done", value: z.json().parse(parsed.output ?? null) };
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              if (/has no binding|is stopped|not installed|there is no tool|only the door calls|archived|inactive instance/i.test(message)) {
                preDispatchRefused = true;
              }
              reply = { version: 2, status: "failed", error: { kind: "tool", message } };
            }
            if (missionClosed(deps.db, ask.mission)) continue;
            const at = Date.now();
            const provenance: import("./recorded-tool").ExecutionProvenance =
              bindingRow && !preDispatchRefused
                ? {
                    authority: "bus",
                    outcome: "dispatched",
                    handle: toolHandle,
                    operation: toolOp,
                    instance_id: bindingRow.instance_id,
                    release_hash: bindingRow.release_hash,
                    orb_id: bindingRow.orb_id,
                    request_id: ask.id,
                  }
                : {
                    authority: "bus",
                    outcome: "host_refused",
                    handle: toolHandle,
                    operation: toolOp,
                    request_id: ask.id,
                  };
            if (!pure) {
              append(deps.db, {
                sector_id: deps.sectorId, deployment_id: deps.deploymentId, mission_id: ask.mission,
                type: "tool.answered", by: COMPOSER, cause: TOOL_ASK_CAUSE + ask.id, at,
                content: boundedToolRecord(ask.to, resolvedTool, input, reply, provenance),
              });
            }
            const takeErr = await guard(() => handle.take(toolReplyEvent(ask.id, ask.to, at, reply)));
            if (takeErr === undefined) return;
            if (typeof takeErr === "string" && takeErr.length > 0) throw new Error(`composer take(tool) refused: ${takeErr}`);
          } else {
            // Names no tool operation (and isn't a host ask): no binding is invoked and no old body shape is
            // guessed. The block is refused exactly as a door refusal reaches it.
            const takeErr = await guard(() => handle.take({ kind: "connection", id: `tool:${ask.id}`, connection: ask.to, time: Date.now(), error: { kind: "refused", message: "the ask names no tool operation", ask: ask.id } }));
            if (takeErr === undefined) return;
            if (typeof takeErr === "string" && takeErr.length > 0) throw new Error(`composer take(unrouted) refused: ${takeErr}`);
          }
        }
        // 3. Raise `close_failed` kill once per mission and open an issue via `syncIssues`.
        for (const cf of ans.close_failed ?? []) {
          const killId = `close_failed:mission-${cf.mission}`;
          if (!standingKills(deps.db, deps.sectorId).some((k) => k.id === killId)) {
            raiseKill(
              deps.db,
              deps.sectorId,
              {
                reason: "close_failed",
                scope: { kind: "mission", id: cf.mission },
                why: `close ${cf.block} failed ${cf.tries} times: ${cf.reason}`,
              },
              HOST
            );
            syncIssues(deps.db, deps.sectorId);
          }
        }
        const nxt = await guard(() => handle.next());
        if (nxt === undefined) return;
        ans = nxt;
      }
    }
  }

  const drain = () => {
    draining = draining
      .then(runCycle, runCycle)
      .catch((err) => {
        // Fire-and-forget delivery (room callbacks) discards this promise: a mid-stop failure
        // must not become an unhandled rejection that exits the host.
        if (stopped) return;
        throw err;
      });
    return draining;
  };

  const deliver = async (event: unknown) => {
    if (stopped) return;
    const ev = MissionEventShape.safeParse(event);
    if (ev.success && ev.data.kind === "connection" && ev.data.connection === "mission" && typeof ev.data.body?.mission === "number") {
      if (ev.data.body.closed === true) knownOpenMissions.delete(ev.data.body.mission);
      else knownOpenMissions.add(ev.data.body.mission);
    }
    const err = await guard(() => handle.take(event));
    if (stopped) return;
    if (typeof err === "string" && err.length > 0) throw new Error(`composer take refused: ${err}`);
    await drain();
  };
  let evSeq = 0;
  // Room subscriptions, reconciled against `deployment_bindings` and the loaded versions' rooms.
  // Grouping is by (instance, room): one subscription serves every key on the pair, asking the producer for
  // the largest `last` any key wants; each key still receives its own newest-first window.
  //  - Clock rooms always join the host scope.
  //  - A deliberately stopped handle (`stopped_at`) is left out entirely: its lane detaches, siblings keep running.
  //  - A genuinely broken handle throws here, naming the handle and the reason (targetOf's message), before
  //    anything is (un)subscribed: the caller turns it into an actionable `start_failed` issue, never a host-scope join.
  type RoomGroup = { instanceId: number | null; room: string; clock: boolean; from?: string; keys: Map<string | undefined, { last: number; from?: string }[]> };
  const groupLast = (g: RoomGroup) => Math.max(0, ...[...g.keys.values()].flat().map((e) => e.last));
  const planGroups = (rooms: ComposerRooms["rooms"]): Map<string, RoomGroup> => {
    const groups = new Map<string, RoomGroup>();
    for (const r of rooms) {
      let instanceId: number | null = null;
      if (!r.room.startsWith("clock.") && r.from) {
        try {
          instanceId = targetOf(deps.db, deps.deploymentId, r.from).instanceId;
        } catch (err) {
          const stopped = row(z.object({ stopped_at: z.number().nullable() }), deps.db.query("SELECT stopped_at FROM deployment_bindings WHERE deployment_id = ? AND handle = ?").get(deps.deploymentId, r.from));
          if (stopped && stopped.stopped_at !== null) continue; // deliberate stop: detach this lane
          throw new Error(err instanceof Error ? err.message : String(err));
        }
      }
      const subKey = `${instanceId ?? "host"}:${r.room}`;
      let g = groups.get(subKey);
      if (!g) {
        g = { instanceId, room: r.room, clock: r.room.startsWith("clock."), from: r.from, keys: new Map() };
        groups.set(subKey, g);
      }
      const list = g.keys.get(r.key) ?? [];
      const entry = list.find((e) => e.from === r.from);
      if (entry) entry.last = Math.max(entry.last, r.last); // same (key, source) across versions: deepest window wins for the producer
      else list.push({ last: r.last, ...(r.from ? { from: r.from } : {}) });
      g.keys.set(r.key, list);
    }
    return groups;
  };
  type Sub = { off: (() => void) & { setLast?: (last: number) => void }; last: number; keys: Map<string | undefined, { last: number; from?: string }[]>; lastSent?: number };
  const joinGroup = (subKey: string, g: RoomGroup) => {
    if (!deps.subscribeRoom) return;
    const sub: Sub = { off: () => {}, last: groupLast(g), keys: g.keys };
    sub.off = deps.subscribeRoom(
      g.room,
      sub.last,
      (msg) => {
        // The router's `sent` is strictly increasing per (instance, room): a replayed newest carries a
        // `sent` we've already delivered. Skip it (time alone could repeat); never skip anything newer.
        if (msg.sent !== undefined) {
          if (sub.lastSent !== undefined && msg.sent <= sub.lastSent) return;
          sub.lastSent = msg.sent;
        }
        if (g.clock) {
          const id = `room:${g.room}:${++evSeq}`;
          void deliver({ kind: "clock", id, room: g.room, time: msg.time ?? Date.now() }).catch((err) => {
            if (stopped) return;
            console.error(
              JSON.stringify({
                at: Date.now(),
                event: "composer.deliver_error",
                deployment: deps.deploymentId,
                room: g.room,
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          });
          return;
        }
        for (const [key, entries] of sub.keys) {
          for (const entry of entries) {
            const id = `room:${key ?? g.room}:${++evSeq}`;
            void deliver({
              kind: "data",
              id,
              ...(key ? { key } : {}),
              ...(entry.from ? { from: entry.from } : {}),
              room: g.room,
              body: (msg.body ?? []).slice(0, entry.last),
              time: msg.time ?? Date.now(),
              visible_at: msg.visible_at ?? Date.now(),
            }).catch((err) => {
              if (stopped) return;
              console.error(
                JSON.stringify({
                  at: Date.now(),
                  event: "composer.deliver_error",
                  deployment: deps.deploymentId,
                  room: g.room,
                  ...(key ? { key } : {}),
                  error: err instanceof Error ? err.message : String(err),
                }),
              );
            });
          }
        }
      },
      { from: g.from, instanceId: g.instanceId },
    );
    subs.set(subKey, sub);
  };
  const reconcileRooms = (desired: Map<string, RoomGroup>) => {
    for (const [subKey, sub] of [...subs.entries()]) {
      if (!desired.has(subKey)) {
        sub.off(); // lane stopped/re-bound/removed: detach, siblings keep running
        subs.delete(subKey);
      }
    }
    for (const [subKey, g] of desired) {
      const existing = subs.get(subKey);
      const maxLast = groupLast(g);
      if (!existing) {
        joinGroup(subKey, g);
      } else {
        existing.keys = g.keys; // adopt the windows in place; delivery slices per key
        if (maxLast !== existing.last) {
          existing.last = maxLast;
          if (existing.off.setLast) {
            existing.off.setLast(maxLast); // in-place: no leave/rejoin, no replay
          } else {
            existing.off();
            joinGroup(subKey, g);
          }
        }
      }
    }
  };
  reconcileRooms(planGroups(loaded.rooms));

  const addVersion = async (version: { hash: string; file: string; surface: string; save?: string | null }) => {
    if (stopped) return;
    if (version.hash === currentVersionHash) return;
    const checked = CheckAnswer.parse(deps.checkFile ? await deps.checkFile(version.file, version.surface) : composerCheck(version.file, version.surface));
    if (checked.passed !== true) {
      throw new Error(`composer check refused upgraded file for deployment ${deps.deploymentId}: ${checked.refusals?.map((r) => r.reason ?? "refused").join("; ") || "it didn't pass"}`);
    }
    const saved = version.save ?? "";
    const loadedVersion = await handle.loadVersion(version.file, saved, version.surface);
    if (loadedVersion.refused && loadedVersion.refused.length > 0) {
      throw new Error(`composer load refused upgraded file for deployment ${deps.deploymentId}: ${loadedVersion.refused.join("; ")}`);
    }
    // Stage the merged rooms and validate live bindings BEFORE mutating `allRooms`:
    // a broken handle in the new version refuses here (naming handle/reason) without polluting later `syncRooms()`.
    const nextRooms = new Map(allRooms);
    for (const r of loadedVersion.rooms) {
      const k = `${r.key ?? ""}\0${r.from ?? ""}\0${r.room}`;
      const prev = nextRooms.get(k);
      nextRooms.set(k, { ...(r.key ? { key: r.key } : {}), ...(r.from ? { from: r.from } : {}), room: r.room, last: Math.max(prev?.last ?? 0, r.last) });
    }
    const desired = planGroups([...nextRooms.values()]);
    allRooms.clear();
    for (const [k, v] of nextRooms) allRooms.set(k, v);
    currentVersionHash = version.hash;
    usesByHash.set(version.hash, parseUsesOf(version.file));
    reconcileRooms(desired);
    // The new version starts fresh; drain so any held data wakes it in this loop, not on the next tick.
    await drain();
  };

  // Re-plan from the loaded versions' rooms against the live bindings (manager `sync()` calls this each pass):
  // a deliberately stopped lane detaches here; a genuinely broken one throws naming handle/reason.
  const syncRooms = async () => {
    if (stopped) return;
    try {
      reconcileRooms(planGroups([...allRooms.values()]));
    } catch (err) {
      // Corruption (e.g. a missing binding): detach every old listener first, so nothing keeps
      // delivering after the broken lane surfaces as an actionable issue. Repair re-joins on the next pass.
      for (const sub of subs.values()) sub.off();
      subs.clear();
      throw err;
    }
  };

  // Drain immediately on start/restart so any `resend` outbox is sent once.
  await drain();

  return {
    handle,
    rooms: loaded.rooms,
    get currentVersionHash() { return currentVersionHash; },
    addVersion,
    syncRooms,
    deliver,
    drain,
    async stop() {
      stopped = true;
      for (const sub of subs.values()) sub.off();
      subs.clear();
      await handle.stop();
    },
  };
  } catch (err) {
    stopped = true;
    for (const sub of subs.values()) sub.off();
    subs.clear();
    await handle.stop().catch(() => {});
    throw err;
  }
}
