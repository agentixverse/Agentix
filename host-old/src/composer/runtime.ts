import type { Database } from "bun:sqlite";
import { z } from "zod";
import { syncIssues } from "../reflex/adjustments";
import { append, type By } from "../trading/journal";
import { raiseKill, standingKills } from "../trading/kills";
import { actionsOf, closeMission, isInFlight, MissionRow } from "../trading/positions";
import { spawnComposer, type ComposerAnswer, type ComposerHandle, type ComposerRooms } from "../sandbox/composer-spawn";
import { rows } from "@agentix/kernel";
import { deploymentProgram, writeSave as persistSave } from "./store";
import { composerCheck } from "./wasm";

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
  checkFile?: (file: string, surface: string) => Promise<{ ok?: boolean; errors?: unknown[]; refused?: unknown[] }>;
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
  let parsed: Record<string, unknown> | null = null;
  if (rawSave && rawSave !== "null") {
    try {
      parsed = JSON.parse(rawSave) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }
  const missionsMap =
    parsed && typeof parsed === "object" && parsed.missions && typeof parsed.missions === "object"
      ? (parsed.missions as Record<string, Record<string, unknown>>)
      : null;

  for (const m of exploring) {
    if (actionsOf(db, m.id).some(isInFlight)) continue;
    // Journal any open scout asks as `timeout` BEFORE closing the mission (closed missions reject block.failed).
    const entry = missionsMap?.[String(m.id)];
    if (entry && typeof entry === "object") {
      const asks = Array.isArray(entry.open_asks) ? entry.open_asks : [];
      for (const ask of asks) {
        const askId = typeof ask === "string" ? ask : String((ask as { id?: string })?.id ?? "");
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
  return to !== "scout" && to !== "journal";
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

  // Before load and restart: run check(file, surface) against the stored surface (Q4).
  const checked = (deps.checkFile
    ? await deps.checkFile(prog.file, prog.surface)
    : composerCheck(prog.file, prog.surface)) as { ok?: boolean; errors?: unknown[]; refused?: unknown[] };
  if (checked.ok === false || (Array.isArray(checked.errors) && checked.errors.length > 0) || (Array.isArray(checked.refused) && checked.refused.length > 0)) {
    throw new Error(`composer check refused deployment ${deps.deploymentId}: ${JSON.stringify(checked)}`);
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
        return await deps.callTool(payload as { connection: string; tool: string; input: unknown; deadline_ms: number });
      },
      trade: async (payload) => deps.sendDoorAsk(payload as Parameters<ProgramDeps["sendDoorAsk"]>[0]),
      storage: async (payload) => {
        const { save } = z.object({ save: z.string() }).parse(payload);
        if (deps.writeSave) deps.writeSave(save);
        else persistSave(deps.db, deps.deploymentId, save);
        return { ok: true };
      },
      agent: async (payload) => {
        // Journal `block.*` entries for the mission's scout to hear (agent-channel).
        const ask = payload as { id: string; mission: number; block: string; to: string; body: Record<string, unknown> };
        if (!alreadyJournaled(deps.db, deps.sectorId, ask.id)) {
          const type = (typeof ask.body?.type === "string" ? ask.body.type : "block.notified") as Parameters<typeof append>[1]["type"];
          const content =
            ask.body?.content && typeof ask.body.content === "object"
              ? (ask.body.content as Record<string, unknown>)
              : { block: ask.block, ...ask.body };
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

  const preparedSave = prepareRestartSave(deps.db, deps.deploymentId, deps.sectorId, prog.save);
  const loaded = (await handle.load(prog.file, preparedSave, prog.surface)) as ComposerRooms & { refused?: string[] };
  if (loaded.refused && loaded.refused.length > 0) {
    await handle.stop();
    throw new Error(`composer load refused deployment ${deps.deploymentId}: ${loaded.refused.join("; ")}`);
  }

  const parsedSurface = (() => {
    try {
      return JSON.parse(prog.surface) as { tools?: Record<string, { pure?: boolean }> };
    } catch {
      return {};
    }
  })();

  let draining: Promise<void> = Promise.resolve();
  let lastDeploymentState: string | null = null;
  let depEventSeq = 0;

  async function syncDeploymentState(): Promise<void> {
    const row = deps.db.query("SELECT state FROM deployments WHERE id = ?").get(deps.deploymentId) as { state: string } | null;
    if (!row) return;
    const state = row.state === "paused" || row.state === "winding_down" ? row.state : "deployed";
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
            const res = (await handle.callBinding("bus", call)) as { output: unknown; pure?: boolean };
            const isPure = res.pure ?? parsedSurface.tools?.[call.tool]?.pure ?? false;
            if (!isPure) {
              append(deps.db, {
                sector_id: deps.sectorId,
                mission_id: null,
                type: "tool.answered",
                by: COMPOSER,
                cause: `${call.connection}:${call.tool}:${answered_at}`,
                content: { connection: call.connection, tool: call.tool, output: res.output, answered_at },
              });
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
            const report = (await handle.callBinding("trade", ask)) as Awaited<ReturnType<ProgramDeps["sendDoorAsk"]>>;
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
}
