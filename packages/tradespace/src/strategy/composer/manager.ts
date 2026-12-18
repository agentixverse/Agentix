import { rmSync } from "node:fs";
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { DEPLOYMENT_WATCHED, rows, sqlList, type Rooms } from "@agentix/kernel";
import type { SandboxPort, ToolsPort } from "../../ports";
import { raiseKill } from "../../trading/kills";
import { closeExploration, getMission } from "../../trading/positions";
import type { Trading } from "../../trading/trading";
import { targetOf } from "../lanes";
import { answerLater, createDoorBridge, createHandleRegistry } from "./door-bridge";
import { startProgram, type RunningProgram } from "./runtime";
import { tickExplorations } from "./schedule";
import { deploymentVersions } from "./store";

const ActiveDep = z.object({ id: z.number(), sector_id: z.number(), orb_id: z.number(), state: z.string() });

export const DENIED_PROPSTREAM_PANEL_TOOLS = new Set([
  "arena_status",
  "join_round",
  "toggle_auto_renew",
  "claim_winnings",
  "pause_participation",
]);

export function assertComposerToolAllowed(thread: string, toolName: string): void {
  if (thread === "propstream" && DENIED_PROPSTREAM_PANEL_TOOLS.has(toolName)) {
    throw new Error(
      `Tool "propstream.${toolName}" is denied in strategy runtime (stateful Propstream panel tool)`,
    );
  }
}

export type DeploymentRuntimeStatus = {
  runtime: "running" | "starting" | "failed" | "stopped";
  error?: string;
};

export function createComposerManager(deps: {
  db: () => Database | null;
  trading: () => Trading | null;
  rooms: () => Rooms | null;
  sandboxes: Pick<SandboxPort, "spawnComposer" | "sweepComposerProcs">;
  tools: () => ToolsPort | null;
  dataDir: string;
  log: (event: string, detail?: Record<string, unknown>) => void;
  onStatusChange?: (deploymentId: number) => void;
}) {
  const running = new Map<number, RunningProgram>();
  const ownedFolders = new Set<string>();
  const starting = new Map<number, Promise<void>>();
  const lastErrors = new Map<number, string>();
  const deliveredMissions = new Set<number>();
  const agentReplyListeners = new Map<number, (ask: { id: string; mission: number; type: string; content: Record<string, unknown> }) => void>();
  let toolCallSeq = 0;
  let stoppedAll = false;
  const owner = Symbol("manager-owner");
  const handles = createHandleRegistry();

  let listening: { trading: Trading; off: () => void } | null = null;
  function listen(d: Database, tr: Trading) {
    if (listening?.trading === tr) return;
    listening?.off();
    const program = (missionId: number) => {
      const depId = getMission(d, missionId)?.deployment_id;
      return depId == null ? undefined : running.get(depId);
    };
    listening = { trading: tr, off: answerLater({ db: d, trading: tr, program, handles, log: deps.log }) };
  }

  async function ensureStarted(dep: z.infer<typeof ActiveDep>) {
    if (stoppedAll || running.has(dep.id)) return;
    const inflight = starting.get(dep.id);
    if (inflight) {
      await inflight;
      return;
    }
    const d = deps.db();
    const tr = deps.trading();
    const rm = deps.rooms();
    if (!d || !tr || !deps.sandboxes.spawnComposer) return;
    listen(d, tr);
    const work = (async () => {
      try {
        const prog = await startProgram({
          owner,
          db: d,
          deploymentId: dep.id,
          sectorId: dep.sector_id,
          orbId: dep.orb_id,
          dataDir: deps.dataDir,
          spawnComposer: deps.sandboxes.spawnComposer!,
          sendDoorAsk: createDoorBridge({ db: d, trading: tr, deploymentId: dep.id, handles }),
          callTool: async (call) => {
            const ro = deps.tools();
            if (!ro) throw new Error("no bus tool handler configured");
            const dot = call.tool.indexOf(".");
            if (dot <= 0) throw new Error(`tool name "${call.tool}" must be <handle>.<tool>`);
            const rawPrefix = call.tool.slice(0, dot);
            const handle = call.connection?.trim() || rawPrefix;
            const toolName = call.tool.slice(dot + 1);
            assertComposerToolAllowed(rawPrefix, toolName);
            const target = targetOf(d, dep.id, handle);
            assertComposerToolAllowed(target.thread, toolName);
            return {
              output: await ro.call(
                `${target.thread}.${toolName}`,
                call.input,
                { host: true, target: { kind: "instance", ...target } },
                { deadlineMs: call.deadline_ms },
              ),
            };
          },
          subscribeRoom: rm
            ? (room, last, onMessage, opts) =>
                rm.subscribe(room, { last, who: "host", instanceId: opts?.instanceId ?? null, name: `composer:${dep.id}` }, (m) => {
                  if ("body" in m) onMessage({ room: m.room, body: m.body, time: m.time, visible_at: m.visible_at, sent: m.sent });
                })
            : undefined,
          onRefused: (r) => {
            const msg = r.reason || r.error;
            deps.log("composer.refused", { deployment: dep.id, error: r.error, reason: r.reason });
            lastErrors.set(dep.id, msg);
            running.delete(dep.id);
            deps.onStatusChange?.(dep.id);
          },
          onMissionAborted: async (missionId, block) => {
            const m = getMission(d, missionId);
            if (!m || m.state === "closed") return;
            const HOST = { kind: "host" as const };
            if (m.state === "exploring") {
              d.transaction(() => closeExploration(d, missionId, HOST)).immediate();
              return;
            }
            const scope = { kind: "mission" as const, id: missionId };
            const kill = d
              .transaction(() =>
                raiseKill(
                  d,
                  dep.sector_id,
                  {
                    reason: "mission_aborted",
                    scope,
                    why: `block ${block} failed; emergency flattening mission ${missionId}`,
                  },
                  HOST,
                ),
              )
              .immediate();
            deps.log("composer.mission_aborted_flatten", {
              deployment: dep.id,
              mission: missionId,
              block,
              killId: kill.id,
            });
            await tr.exitScope(dep.sector_id, scope, HOST, false, kill.id);
          },
          onAgentAsk: (ask) => {
            agentReplyListeners.get(ask.mission)?.(ask);
          },
        });
        ownedFolders.add(prog.handle.sockets);
        if (stoppedAll) {
          await prog.stop();
          return;
        }
        lastErrors.delete(dep.id);
        running.set(dep.id, prog);
        deps.log("composer.started", { deployment: dep.id, rooms: prog.rooms.length });
        deps.onStatusChange?.(dep.id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastErrors.set(dep.id, msg);
        deps.log("composer.start_failed", { deployment: dep.id, error: msg });
        deps.onStatusChange?.(dep.id);
      } finally {
        starting.delete(dep.id);
      }
    })();
    starting.set(dep.id, work);
    await work;
  }

  async function sync() {
    if (stoppedAll) return;
    const d = deps.db();
    if (!d) return;
    const active = rows(
      ActiveDep,
      d
        .query(
          `SELECT id, sector_id, COALESCE((SELECT o.id FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id WHERE b.deployment_id = d.id ORDER BY b.handle LIMIT 1), 0) AS orb_id, state
           FROM deployments d WHERE file IS NOT NULL AND state IN ${sqlList(DEPLOYMENT_WATCHED)}`,
        )
        .all(),
    );
    const activeIds = new Set(active.map((a) => a.id));
    for (const [id, prog] of [...running.entries()]) {
      if (!activeIds.has(id)) {
        running.delete(id);
        lastErrors.delete(id);
        await prog.stop().catch(() => {});
        deps.log("composer.stopped", { deployment: id });
      }
    }
    for (const id of [...lastErrors.keys()]) {
      if (!activeIds.has(id)) lastErrors.delete(id);
    }
    for (const dep of active) await ensureStarted(dep);
    for (const dep of active) {
      const prog = running.get(dep.id);
      if (!prog) continue;
      const current = deploymentVersions(d, dep.id).find((v) => v.current);
      if (current && current.hash !== prog.currentVersionHash) {
        await prog.addVersion({ hash: current.hash, file: current.file, surface: current.surface, save: current.save }).catch((err) => {
          deps.log("composer.upgrade_failed", { deployment: dep.id, reason: err instanceof Error ? err.message : String(err) });
        });
      }
      await prog.syncRooms().catch((err) => {
        deps.log("composer.rooms_failed", { deployment: dep.id, error: err instanceof Error ? err.message : String(err) });
      });
    }
  }

  async function tick() {
    if (stoppedAll) return;
    const d = deps.db();
    if (!d) return;
    await sync();
    for (const mid of [...deliveredMissions]) {
      const m = getMission(d, mid);
      if (m && m.state !== "closed") continue;
      deliveredMissions.delete(mid);
      const prog = m?.deployment_id != null ? running.get(m.deployment_id) : undefined;
      if (prog) await prog.drain();
    }
    const begun = tickExplorations(d, undefined, new Set(running.keys()));
    const pendingDepIds = new Set<number>([...begun, ...running.keys()]);
    for (const depId of pendingDepIds) {
      const prog = running.get(depId);
      if (!prog) continue;
      const ms = rows(z.object({ id: z.number() }), d.query("SELECT id FROM missions WHERE deployment_id = ? AND state = 'exploring' ORDER BY id ASC").all(depId));
      for (const m of ms) {
        if (deliveredMissions.has(m.id)) continue;
        deliveredMissions.add(m.id);
        await prog.deliver({ kind: "connection", id: `mission:${m.id}`, connection: "mission", body: { mission: m.id } });
      }
    }
  }

  async function blockTool(missionId: number, toolName: string, input: Record<string, unknown>) {
    const d = deps.db();
    if (!d) throw new Error("the database is closed");
    const m = getMission(d, missionId);
    if (!m || m.deployment_id === null) throw new Error(`mission ${missionId} has no composer deployment`);
    if (m.state === "closed") return { closed: true, error: "mission is already closed" };
    const prog = running.get(m.deployment_id);
    if (!prog) throw new Error(`composer program for deployment ${m.deployment_id} is not running`);
    let reply: Record<string, unknown> | null = null;
    const prev = agentReplyListeners.get(missionId);
    agentReplyListeners.set(missionId, (ask) => {
      prev?.(ask);
      if ((ask.type === "agent.read" || ask.type === "scout.answered") && ask.content.tool === toolName) {
        reply = ask.content;
      }
    });
    try {
      await prog.deliver({
        kind: "connection",
        id: `scout:${missionId}:${Date.now()}:${++toolCallSeq}`,
        connection: "scout",
        body: { mission: missionId, tool: toolName, input },
      });
    } finally {
      if (prev) agentReplyListeners.set(missionId, prev);
      else agentReplyListeners.delete(missionId);
    }
    if (reply !== null) {
      const r = reply as Record<string, unknown>;
      return "answer" in r ? { tool: toolName, answer: r.answer } : r;
    }
    return { ok: true };
  }

  async function stopAll() {
    stoppedAll = true;
    listening?.off();
    listening = null;
    await Promise.allSettled([...running.values()].map((prog) => prog.stop()));
    running.clear();
    await deps.sandboxes.sweepComposerProcs?.(owner);
    for (const sockets of ownedFolders) {
      try {
        rmSync(sockets, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    ownedFolders.clear();
  }

  function statusOf(depId: number): DeploymentRuntimeStatus {
    if (running.has(depId)) return { runtime: "running" };
    if (starting.has(depId)) return { runtime: "starting" };
    const err = lastErrors.get(depId);
    if (err !== undefined) return { runtime: "failed", error: err };
    return { runtime: "stopped" };
  }

  return { sync, tick, blockTool, stopAll, statusOf, get: (depId: number) => running.get(depId) };
}

export type ComposerManager = ReturnType<typeof createComposerManager>;
