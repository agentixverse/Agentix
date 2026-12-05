import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row, rows, sqlList } from "@agentix/kernel";
import { DEPLOYMENT_WATCHED } from "../lifecycle/machines";
import type { BlockToolName } from "../agents/scout";
import type { Rooms } from "../infrastructure/rooms";
import type { Tools } from "../infrastructure/tools";
import { getMission } from "../trading/positions";
import type { Trading } from "../trading/trading";
import { answerLater, createDoorBridge, createHandleRegistry } from "./door-bridge";
import { rmSync } from "node:fs";
import { STOP_WAIT_MS, sweepComposerProcs } from "../sandbox/composer-spawn";
import { startProgram, type RunningProgram } from "./runtime";
import { deploymentVersions } from "./store";
import { tickExplorations } from "./schedule";
import { openStartFailedIssue, resolveStartFailedIssue } from "../reflex/adjustments";
import { targetOf } from "../reflex/lanes";

const ActiveDep = z.object({ id: z.number(), sector_id: z.number(), orb_id: z.number(), state: z.string() });

/**
 * Manages one workerd composer program per live deployment with a strategy file (`deployments.file IS NOT NULL`),
 * ticks the explore schedule (`tickExplorations`), and delivers scout block tools as `connection` events on `scout`.
 */
export function createComposerManager(deps: {
  db: () => Database | null;
  trading: () => Trading | null;
  rooms: () => Rooms | null;
  tools: () => Pick<Tools, "call"> | null;
  dataDir: string;
  log: (event: string, detail?: Record<string, unknown>) => void;
}) {
  const running = new Map<number, RunningProgram>();
  /** Every socket folder ever created by this owner, including stops `sync()` already took off
   * the running map: `stopAll`'s final removal is owner-level, so no removal can be skipped by
   * an earlier map delete (the sandboxes model: removal is part of the owner's sweep). */
  const ownedFolders = new Set<string>();
  const starting = new Map<number, Promise<void>>();
  const startingPromises = new Set<Promise<void>>();
  const stoppingPromises = new Set<Promise<unknown>>();
  const deliveredMissions = new Set<number>();
  const agentReplyListeners = new Map<number, (ask: { id: string; mission: number; type: string; content: Record<string, unknown> }) => void>();
  let toolCallSeq = 0;
  let stoppedAll = false;
  // Per-host ownership token: the sweep registry only kills composers this host spawned.
  const owner = Symbol("manager-owner");
  const handles = createHandleRegistry();
  // One listener per trading: later door answers reach the program of the mission's deployment as `order_update` events.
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
    if (!d || !tr) return;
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
          sendDoorAsk: createDoorBridge({ db: d, trading: tr, deploymentId: dep.id, handles }),
          callTool: async (call) => {
            const ro = deps.tools();
            if (!ro) throw new Error("no bus tool handler configured");
            const dot = call.tool.indexOf(".");
            if (dot <= 0) throw new Error(`tool name "${call.tool}" must be <handle>.<tool>`);
            // Effects pass `{ connection: ask.to, tool: "<thread>.<tool>" }`; gather passes `{ connection: handle, tool: "<handle>.<tool>" }`.
            // Always resolve `deployment_bindings` via the declared strategy handle (`call.connection`), never the rewritten thread name.
            const handle = call.connection?.trim() || call.tool.slice(0, dot);
            const toolName = call.tool.slice(dot + 1);
            const target = targetOf(d, dep.id, handle);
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
            deps.log("composer.refused", { deployment: dep.id, error: r.error, reason: r.reason });
            running.delete(dep.id);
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
        running.set(dep.id, prog);
        resolveStartFailedIssue(d, dep.id);
        deps.log("composer.started", { deployment: dep.id, rooms: prog.rooms.length, sockets: prog.handle.sockets });
      } catch (err) {
        deps.log("composer.start_failed", { deployment: dep.id, error: err instanceof Error ? err.message : String(err) });
        openStartFailedIssue(d, { id: dep.id, sector_id: dep.sector_id }, err instanceof Error ? err.message : String(err));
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
      d.query(`SELECT id, sector_id, COALESCE((SELECT o.id FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id WHERE b.deployment_id = d.id ORDER BY b.handle LIMIT 1), 0) AS orb_id, state FROM deployments d WHERE file IS NOT NULL AND state IN ${sqlList(DEPLOYMENT_WATCHED)}`).all()
    );
    const activeIds = new Set(active.map((a) => a.id));
    const stopping: Promise<{ id: number; ok: boolean }>[] = [];
    for (const [id, prog] of [...running.entries()]) {
      if (!activeIds.has(id)) {
        running.delete(id);
        // The promise never rejects: allSettled's handling and finally's delete are therefore
        // never a separate rejection (a `finally` child would otherwise fail the host on Bun).
        const sp = prog.stop().then(
          () => ({ id, ok: true }),
          () => ({ id, ok: false }),
        );
        stoppingPromises.add(sp);
        void sp.finally(() => stoppingPromises.delete(sp)).catch(() => { /* the handled `sp` above carries the error; the derived child must not fail the host */ });
        stopping.push(sp);
      }
    }
    // One stop hanging must not block the sync loop or every later stop behind it (the sandbox
    // owner's shape): settle all, then log the ones that did stop.
    const settled = await Promise.allSettled(stopping);
    for (const r of settled) if (r.status === "fulfilled" && r.value.ok) deps.log("composer.stopped", { deployment: r.value.id });

    for (const dep of active) {
      const p = ensureStarted(dep);
      startingPromises.add(p);
      void p.finally(() => startingPromises.delete(p)).catch(() => { /* the awaited `p` above carries the error; the derived child must not fail the host */ });
      await p;
    }
    // A deployment whose current file moved since its program started (an upgrade was approved) loads the
    // new version beside the running one (F1): new explorations start it, running missions keep theirs.
    for (const dep of active) {
      const prog = running.get(dep.id);
      if (!prog) continue;
      const current = deploymentVersions(d, dep.id).find((v) => v.current);
      if (!current || current.hash === prog.currentVersionHash) continue;
      try {
        await prog.addVersion({ hash: current.hash, file: current.file, surface: current.surface, save: current.save });
        deps.log("composer.upgraded", { deployment: dep.id, version: current.hash });
      } catch (err) {
        deps.log("composer.upgrade_failed", { deployment: dep.id, reason: err instanceof Error ? err.message : String(err) });
      }
    }
    // Room lifecycle reconciliation: a deliberately stopped binding detaches its lane (siblings keep running),
    // and a genuinely broken one surfaces as an actionable start-failed issue naming handle/reason.
    for (const dep of active) {
      const prog = running.get(dep.id);
      if (!prog) continue;
      try {
        await prog.syncRooms();
        resolveStartFailedIssue(d, dep.id);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        deps.log("composer.rooms_failed", { deployment: dep.id, error: reason });
        openStartFailedIssue(d, { id: dep.id, sector_id: dep.sector_id }, reason);
      }
    }
  }

  async function tick() {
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
    const pendingDepIds = new Set<number>(begun);
    for (const depId of running.keys()) pendingDepIds.add(depId);
    for (const depId of pendingDepIds) {
      const prog = running.get(depId);
      if (!prog) continue;
      const ms = rows(
        z.object({ id: z.number() }),
        d.query("SELECT id FROM missions WHERE deployment_id = ? AND state = 'exploring' ORDER BY id ASC").all(depId),
      );
      for (const m of ms) {
        if (deliveredMissions.has(m.id)) continue;
        deliveredMissions.add(m.id);
        await prog.deliver({ kind: "connection", id: `mission:${m.id}`, connection: "mission", body: { mission: m.id } });
      }
    }
  }

  async function blockTool(missionId: number, toolName: BlockToolName, input: Record<string, unknown>) {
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
    // One overall budget for the whole shutdown walk: every phase races against the time left,
    // so the folder removal is always reached inside the host's grace (drainMs + 5s), whatever
    // the phases cost individually. Sequential waits were the leak: one wedged stop aborted the
    // walk and every later composer's folder survived.
    // The host's grace (drainMs + 5s) starts on SIGTERM, before its own drain; the manager's
    // budget starts when stopAll runs, so it must be short: folder removal cannot wait on
    // full stop waits (the exit fallback kills procs, but removes no folder).
    const t0 = Date.now();
    const STOP_ALL_BUDGET_MS = 8_000;
    const cap = async (p: Promise<unknown>, ms: number): Promise<boolean> => {
      if (ms <= 0) { void Promise.resolve(p).catch(() => {}); return false; }
      return Promise.race([Promise.resolve(p).then(() => true, () => true), Bun.sleep(Math.max(0, ms)).then(() => false)]);
    };
    // All stops go together (sync-removed, running): in-flight starts are not awaited first, so a
    // readiness loop can never hold running composers' stops hostage.
    const batch = Promise.allSettled([...stoppingPromises, ...[...running.values()].map((prog) => prog.stop())]);
    running.clear();
    try {
      await cap(batch, STOP_WAIT_MS * 2 + 1_000);
    } finally {
      // Sweep procs AND their folders: the registry owns folders from creation, so this covers
      // starts that were still in flight when the settle timed out (the manager's ownedFolders
      // only learns a folder after its start finished).
      await sweepComposerProcs(owner);
      // Settle in-flight starts within the remaining budget for their own stop to run.
      await cap(Promise.allSettled([...startingPromises]), Math.max(0, STOP_ALL_BUDGET_MS - (Date.now() - t0)));
      await sweepComposerProcs(owner);
      for (const sockets of ownedFolders) {
        try {
          rmSync(sockets, { recursive: true, force: true });
        } catch {
          // A removal the OS refuses has no owner-local remedy; the run's folder reaper (tmp.ts)
          // is the backstop, exactly as it is for a SIGKILLed host.
        }
      }
      ownedFolders.clear();
    }
  }

  return { sync, tick, blockTool, stopAll, get: (depId: number) => running.get(depId) };
}

export type ComposerManager = ReturnType<typeof createComposerManager>;
