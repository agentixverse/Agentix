import type { Database } from "bun:sqlite";
import { z } from "zod";
import { syncIssues } from "../reflex/adjustments";
import { append, type By } from "../trading/journal";
import { raiseKill, standingKills } from "../trading/kills";
import { actionsOf, closeMission, isInFlight, MissionRow } from "../trading/positions";
import { spawnComposer, type ComposerAnswer, type ComposerHandle, type ComposerRooms } from "../sandbox/composer-spawn";
import { canonicalHash, row, rows, sqlList } from "@agentix/kernel";
import { NARRATIVE } from "@agentix/spec";
import { capped } from "../agents/reads";
import { DEPLOYMENT_HELD, MISSION_OPEN } from "../lifecycle/machines";
import { deploymentProgram, writeSave as persistSave } from "./store";
import { CheckAnswer, composerCheck } from "./wasm";

// What crosses the program's bindings and its `check`, read by shape (shapes.rs), never assumed.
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
  /** Optional room subscriber: joins each room returned by `load` and forwards messages to `onMessage`. */
  subscribeRoom?: (room: string, last: number, onMessage: (msg: { room: string; body?: unknown[]; time?: number; visible_at?: number }) => void) => () => void;
};

export type RunningProgram = {
  handle: ComposerHandle;
  rooms: ComposerRooms["rooms"];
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
 */
export function prepareRestartSave(db: Database, deploymentId: number, sectorId: number, rawSave: string | null): string {
  const exploring = rows(
    MissionRow,
    db.query("SELECT * FROM missions WHERE deployment_id = ? AND state = 'exploring'").all(deploymentId)
  );
  const closedIds = new Set<number>();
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
      for (const ask of entry.open_asks ?? []) {
        const askId = typeof ask === "string" ? ask : (ask.id ?? "");
        if (!askId) continue;
        append(db, {
          sector_id: sectorId,
          mission_id: m.id,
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
      delete missionsMap![String(m.id)];
    }
    closeMission(db, m.id, HOST);
    closedIds.add(m.id);
  }
  if (!rawSave || rawSave === "null") return "";
  if (closedIds.size === 0 || !parsed) return rawSave;
  return JSON.stringify(parsed);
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
    deploymentId: deps.deploymentId,
    dataDir: deps.dataDir,
    handlers: {
      bus: async (payload) => {
        if (!deps.callTool) throw new Error("no bus tool handler configured");
        return await deps.callTool(ToolCall.parse(payload));
      },
      trade: async (payload) => deps.sendDoorAsk(DoorAsk.parse(payload)),
      storage: async (payload) => {
        const { save } = z.object({ save: z.string() }).parse(payload);
        if (deps.writeSave) deps.writeSave(save);
        else persistSave(deps.db, deps.deploymentId, save);
        return { ok: true };
      },
      agent: async (payload) => {
        // Journal `block.*` entries for the mission's scout to hear (agent-channel).
        const ask = AgentAsk.parse(payload);
        if (!alreadyJournaled(deps.db, deps.sectorId, ask.id)) {
          const type = ask.body.type ?? "block.notified";
          const content = ask.body.content ?? { block: ask.block, ...ask.body };
          append(deps.db, {
            sector_id: deps.sectorId,
            mission_id: ask.mission,
            type,
            by: COMPOSER,
            cause: ask.id,
            content,
          });
        }
        return { ok: true };
      },
    },
  });

  try {
  const preparedSave = prepareRestartSave(deps.db, deps.deploymentId, deps.sectorId, prog.save);
  const loaded = await handle.load(prog.file, preparedSave, prog.surface);
  if (loaded.refused && loaded.refused.length > 0) {
    throw new Error(`composer load refused deployment ${deps.deploymentId}: ${loaded.refused.join("; ")}`);
  }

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
    rows(z.object({ id: z.number() }), deps.db.query(`SELECT id FROM missions WHERE deployment_id = ? AND state IN ${sqlList(MISSION_OPEN)} ORDER BY id`).all(deps.deploymentId));

  async function syncDeploymentState(): Promise<void> {
    const dep = row(z.object({ state: z.string() }), deps.db.query("SELECT state FROM deployments WHERE id = ?").get(deps.deploymentId));
    if (!dep) return;
    const state = DEPLOYMENT_HELD.find((s) => s === dep.state) ?? "deployed";
    if (state === lastDeploymentState) return;
    lastDeploymentState = state;
    const err = await handle.take({ kind: "deployment", id: `dep:${deps.deploymentId}:${state}:${++depEventSeq}`, state });
    if (typeof err === "string" && err.length > 0) throw new Error(`composer take(deployment) refused: ${err}`);
  }

  async function runCycle(): Promise<void> {
    if (stopped) return;
    await syncDeploymentState();
    let ans = await handle.next();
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
            // An answer for a tool that isn't `pure` goes in the journal of every open mission, since each reads it, so a
            // replay can read it (runtime "A tool's answer"); its cause names the cycle's event, the call and its input.
            if (!isPure) {
              const cause = `${ans.event ? `${ans.event}:` : ""}${call.connection}:${call.tool}:${canonicalHash(call.input)}`;
              const answer = capped(JSON.stringify(res.output ?? null));
              for (const m of openMissions()) {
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
        ans = await handle.answer({ answers });
        continue;
      }
      if (ans.answer === "commit") {
        // 1. Write the commit through `agentix:storage` first (runtime rule 7).
        await handle.callBinding("storage", { save: JSON.stringify(ans.save) });
        // Test hook: allows simulating a crash between Commit and Send.
        deps.beforeSend?.(ans);
        // 2. Send outbox asks (idempotent by ask.id).
        for (const ask of ans.outbox) {
          if (sentAskIds.has(ask.id)) continue;
          sentAskIds.add(ask.id);
          if (isDoorTo(ask.to)) {
            const report = DoorReport.parse(await handle.callBinding("trade", ask));
            const takeErr = await handle.take({
              kind: "connection",
              id: `door:${ask.id}`,
              connection: ask.to,
              time: Date.now(),
              body: { ask: ask.id, ...report },
            });
            if (typeof takeErr === "string" && takeErr.length > 0) throw new Error(`composer take(door) refused: ${takeErr}`);
          } else {
            await handle.callBinding("agent", ask);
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
        ans = await handle.next();
      }
    }
  }

  const drain = () => {
    draining = draining.then(runCycle, runCycle);
    return draining;
  };

  const deliver = async (event: unknown) => {
    if (stopped) return;
    const err = await handle.take(event);
    if (typeof err === "string" && err.length > 0) throw new Error(`composer take refused: ${err}`);
    await drain();
  };

  // Join every room `load` returned (including `clock.1s`).
  if (deps.subscribeRoom) {
    let evSeq = 0;
    for (const r of loaded.rooms) {
      offs.push(
        deps.subscribeRoom(r.room, r.last, (msg) => {
          const id = `room:${r.room}:${++evSeq}`;
          const ev =
            r.room.startsWith("clock.")
              ? { kind: "clock", id, room: r.room, time: msg.time ?? Date.now() }
              : { kind: "data", id, room: r.room, body: msg.body ?? [], time: msg.time ?? Date.now(), visible_at: msg.visible_at ?? Date.now() };
          void deliver(ev);
        })
      );
    }
  }

  // Drain immediately on start/restart so any `resend` outbox is sent once.
  await drain();

  return {
    handle,
    rooms: loaded.rooms,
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
