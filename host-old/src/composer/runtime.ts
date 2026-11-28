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
const DoorReport = z.object({
  status: z.enum(["refused", "sent", "unknown", "resting", "done", "failed"]),
  filled: z.string().optional(),
  price: z.number().optional(),
  trade: z.string().optional(),
  reason: z.string().optional(),
  coin: z.string().optional(),
  side: z.string().optional(),
});
const Surface = z.object({ tools: z.record(z.string(), z.object({ pure: z.boolean().optional() }).loose()).optional() }).loose();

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
  /** Executes a door ask (`to` is a trade connection). Must be idempotent by `ask.id`. */
  sendDoorAsk: (ask: { id: string; mission: number; block: string; block_id?: string; to: string; body: unknown }) => Promise<{
    status: "refused" | "sent" | "unknown" | "resting" | "done" | "failed";
    filled?: string;
    trade?: string;
    reason?: string;
    coin?: string;
    side?: string;
  }>;
  /** Called when `next`/`answer` returns `refused` (e.g. `commit_too_large`). */
  onRefused?: (r: { error: string; reason: string; bytes: number; limit: number }) => void;
  /** Optional hook to simulate a crash between Commit (storage write) and Send (outbox delivery). */
  beforeSend?: (commit: Extract<ComposerAnswer, { answer: "commit" }>) => void;
  /** Optional hook called whenever Composer emits an `agent` outbox ask (e.g. `agent.read`, `scout.answered`). */
  onAgentAsk?: (ask: { id: string; mission: number; block: string; to: string; type: string; content: Record<string, unknown> }) => void;
  /** Optional room subscriber: joins each room returned by `load` and forwards messages to `onMessage`. */
  subscribeRoom?: (room: string, last: number, onMessage: (msg: { room: string; body?: unknown[]; time?: number; visible_at?: number }) => void) => () => void;
};

export type RunningProgram = {
  handle: ComposerHandle;
  rooms: ComposerRooms["rooms"];
  /** The version new missions start under, as a file hash (F1). Moves on `addVersion`. */
  readonly currentVersionHash: string;
  /** Loads one more version beside the live ones (F1): new missions start it, old missions keep theirs. No restart. */
  addVersion: (version: { hash: string; file: string; surface: string; save?: string | null }) => Promise<void>;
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

function isDoorTo(to: string): boolean {
  // The door is the one `to` that is neither the scout, nor you, nor the journal: it takes an order.
  return to !== "scout" && to !== "user" && to !== "journal";
}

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
  const offs: (() => void)[] = [];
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
  const allRooms = new Map<string, number>();
  for (const [i, v] of versionsOrSingle.entries()) {
    const loaded = i === 0 ? await handle.load(v.file, preparedSaves[i]!, v.surface) : await handle.loadVersion(v.file, preparedSaves[i]!, v.surface);
    if (loaded.refused && loaded.refused.length > 0) {
      throw new Error(`composer load refused deployment ${deps.deploymentId}: ${loaded.refused.join("; ")}`);
    }
    for (const r of loaded.rooms) allRooms.set(r.room, Math.max(allRooms.get(r.room) ?? 0, r.last));
  }
  const loaded = { rooms: [...allRooms.entries()].map(([room, last]) => ({ room, last })) };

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
        const { save, version, outbox } = ans;
        // 1. Write the commit through `agentix:storage` first (runtime rule 7), under its version (F1).
        const wrote = await guard(() => handle.callBinding("storage", { save: JSON.stringify(save), version }));
        if (wrote === undefined) return;
        // Test hook: allows simulating a crash between Commit and Send.
        deps.beforeSend?.(ans);
        // 2. Send outbox asks (idempotent by ask.id).
        for (const ask of outbox) {
          if (sentAskIds.has(ask.id)) continue;
          sentAskIds.add(ask.id);
          // A pause or a kill may have closed the mission since the commit (D6). Its ask is not sent: it goes on
          // the sector's record, and the rest of the outbox, other missions' exits among them, still goes. A door
          // ask that already made an action is a replay: the door answers it from the record (runtime rule 8).
          if (missionClosed(deps.db, ask.mission) && !(isDoorTo(ask.to) && askMadeAction(deps.db, ask.mission, ask.id))) {
            skipClosed(deps.db, deps.sectorId, ask, isDoorTo(ask.to));
            continue;
          }
          if (isDoorTo(ask.to)) {
            const tradeRes = await guard(() => handle.callBinding("trade", ask));
            if (tradeRes === undefined) return;
            const report = DoorReport.parse(tradeRes);
            const takeErr = await guard(() => handle.take({
              kind: "connection",
              id: `door:${ask.id}`,
              connection: ask.to,
              time: Date.now(),
              body: { ask: ask.id, ...report },
            }));
            if (takeErr === undefined) return;
            if (typeof takeErr === "string" && takeErr.length > 0) throw new Error(`composer take(door) refused: ${takeErr}`);
          } else {
            const sent = await guard(() => handle.callBinding("agent", ask));
            if (sent === undefined) return;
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
    const ev = event as { kind?: unknown; connection?: unknown; body?: { mission?: unknown; closed?: unknown } } | null;
    if (ev?.kind === "connection" && ev.connection === "mission" && typeof ev.body?.mission === "number") {
      if (ev.body.closed === true) knownOpenMissions.delete(ev.body.mission);
      else knownOpenMissions.add(ev.body.mission);
    }
    const err = await guard(() => handle.take(event));
    if (stopped) return;
    if (typeof err === "string" && err.length > 0) throw new Error(`composer take refused: ${err}`);
    await drain();
  };

  // Join every room `load` returned (including `clock.1s`). New rooms from an added version join the same way.
  let evSeq = 0;
  const subscribed = new Set<string>();
  const subscribeRooms = (rooms: { room: string; last: number }[]) => {
    if (!deps.subscribeRoom) return;
    for (const r of rooms) {
      if (subscribed.has(r.room)) continue;
      subscribed.add(r.room);
      offs.push(
        deps.subscribeRoom(r.room, r.last, (msg) => {
          const id = `room:${r.room}:${++evSeq}`;
          const ev =
            r.room.startsWith("clock.")
              ? { kind: "clock", id, room: r.room, time: msg.time ?? Date.now() }
              : { kind: "data", id, room: r.room, body: msg.body ?? [], time: msg.time ?? Date.now(), visible_at: msg.visible_at ?? Date.now() };
          void deliver(ev).catch((err) => {
            if (stopped) return;
            console.error(
              JSON.stringify({
                at: Date.now(),
                event: "composer.deliver_error",
                deployment: deps.deploymentId,
                room: r.room,
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          });
        })
      );
    }
  };
  subscribeRooms(loaded.rooms);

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
    currentVersionHash = version.hash;
    subscribeRooms(loadedVersion.rooms);
    // The new version starts fresh; drain so any held data wakes it in this loop, not on the next tick.
    await drain();
  };

  // Drain immediately on start/restart so any `resend` outbox is sent once.
  await drain();

  return {
    handle,
    rooms: loaded.rooms,
    get currentVersionHash() { return currentVersionHash; },
    addVersion,
    deliver,
    drain,
    async stop() {
      stopped = true;
      for (const off of offs.splice(0)) off();
      await handle.stop();
    },
  };
  } catch (err) {
    stopped = true;
    for (const off of offs.splice(0)) off();
    await handle.stop().catch(() => {});
    throw err;
  }
}
