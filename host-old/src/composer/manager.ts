import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row, rows, sqlList } from "@agentix/kernel";
import { DEPLOYMENT_WATCHED } from "../lifecycle/machines";
import type { BlockToolName } from "../agents/scout";
import type { Rooms } from "../infrastructure/rooms";
import type { Tools } from "../infrastructure/tools";
import { getMission } from "../trading/positions";
import type { Trading } from "../trading/trading";
import { answerLater, createDoorBridge } from "./door-bridge";
import { startProgram, type RunningProgram } from "./runtime";
import { deploymentProgram, deploymentVersions } from "./store";
import { tickExplorations } from "./schedule";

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
  const starting = new Set<number>();
  const startingPromises = new Set<Promise<void>>();
  const stoppingPromises = new Set<Promise<void>>();
  const deliveredMissions = new Set<number>();
  let stoppedAll = false;
  // One listener per trading: later door answers reach the program of the mission's deployment (order rule 10).
  let listening: { trading: Trading; off: () => void } | null = null;
  function listen(d: Database, tr: Trading) {
    if (listening?.trading === tr) return;
    listening?.off();
    const program = (missionId: number) => {
      const depId = getMission(d, missionId)?.deployment_id;
      return depId == null ? undefined : running.get(depId);
    };
    listening = { trading: tr, off: answerLater({ db: d, trading: tr, program, log: deps.log }) };
  }

  async function ensureStarted(dep: z.infer<typeof ActiveDep>) {
    if (stoppedAll || running.has(dep.id) || starting.has(dep.id)) return;
    const d = deps.db();
    const tr = deps.trading();
    const rm = deps.rooms();
    if (!d || !tr) return;
    listen(d, tr);
    starting.add(dep.id);
    try {
      const prog = await startProgram({
        db: d,
        deploymentId: dep.id,
        sectorId: dep.sector_id,
        orbId: dep.orb_id,
        dataDir: deps.dataDir,
        sendDoorAsk: createDoorBridge({ db: d, trading: tr, deploymentId: dep.id }),
        callTool: async (call) => {
          const ro = deps.tools();
          if (!ro) throw new Error("no bus tool handler configured");
          return { output: await ro.call(call.tool, call.input, { host: true, orb: dep.orb_id }, { deadlineMs: call.deadline_ms }) };
        },
        subscribeRoom: rm
          ? (room, last, onMessage) =>
              rm.subscribe(room, { last, who: "host", name: `composer:${dep.id}` }, (m) => {
                if ("body" in m) onMessage({ room: m.room, body: m.body, time: m.time, visible_at: m.visible_at });
              })
          : undefined,
        onRefused: (r) => {
          deps.log("composer.refused", { deployment: dep.id, error: r.error, reason: r.reason });
          running.delete(dep.id);
        },
      });
      if (stoppedAll) {
        await prog.stop();
        return;
      }
      running.set(dep.id, prog);
      deps.log("composer.started", { deployment: dep.id, rooms: prog.rooms.length });
    } catch (err) {
      deps.log("composer.start_failed", { deployment: dep.id, error: err instanceof Error ? err.message : String(err) });
    } finally {
      starting.delete(dep.id);
    }
  }

  async function sync() {
    if (stoppedAll) return;
    const d = deps.db();
    if (!d) return;
    const active = rows(
      ActiveDep,
      d.query(`SELECT id, sector_id, (SELECT orb_id FROM deployment_lanes WHERE deployment_id = d.id ORDER BY connection LIMIT 1) AS orb_id, state FROM deployments d WHERE file IS NOT NULL AND state IN ${sqlList(DEPLOYMENT_WATCHED)}`).all()
    );
    const activeIds = new Set(active.map((a) => a.id));
    for (const [id, prog] of [...running.entries()]) {
      if (!activeIds.has(id)) {
        running.delete(id);
        const sp = prog.stop();
        stoppingPromises.add(sp);
        void sp.finally(() => stoppingPromises.delete(sp));
        await sp;
        deps.log("composer.stopped", { deployment: id });
      }
    }
    for (const dep of active) {
      const p = ensureStarted(dep);
      startingPromises.add(p);
      void p.finally(() => startingPromises.delete(p));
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
  }

  async function tick() {
    const d = deps.db();
    if (!d) return;
    await sync();
    const begun = tickExplorations(d);
    for (const depId of begun) {
      const prog = running.get(depId);
      if (!prog) continue;
      const m = row(z.object({ id: z.number() }), d.query("SELECT id FROM missions WHERE deployment_id = ? AND state = 'exploring' ORDER BY id DESC LIMIT 1").get(depId));
      if (!m || deliveredMissions.has(m.id)) continue;
      deliveredMissions.add(m.id);
      await prog.deliver({ kind: "connection", id: `mission:${m.id}`, connection: "mission", body: { mission: m.id } });
    }
  }

  async function blockTool(missionId: number, toolName: BlockToolName, input: Record<string, unknown>) {
    const d = deps.db();
    if (!d) throw new Error("the database is closed");
    const m = getMission(d, missionId);
    if (!m || m.deployment_id === null) throw new Error(`mission ${missionId} has no composer deployment`);
    const prog = running.get(m.deployment_id);
    if (!prog) throw new Error(`composer program for deployment ${m.deployment_id} is not running`);
    await prog.deliver({
      kind: "connection",
      id: `scout:${missionId}:${Date.now()}`,
      connection: "scout",
      body: { mission: missionId, tool: toolName, input },
    });
    return { ok: true };
  }

  async function stopAll() {
    stoppedAll = true;
    listening?.off();
    listening = null;
    await Promise.allSettled([...startingPromises, ...stoppingPromises]);
    for (const [id, prog] of [...running.entries()]) {
      running.delete(id);
      await prog.stop();
    }
    await Promise.allSettled([...stoppingPromises]);
  }

  return { sync, tick, blockTool, stopAll, get: (depId: number) => running.get(depId) };
}

export type ComposerManager = ReturnType<typeof createComposerManager>;
