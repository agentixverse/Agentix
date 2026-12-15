import type { Database } from "bun:sqlite";
import { z } from "zod";
import { DEPLOYMENT_HELD, row, rows } from "@agentix/kernel";
import { NARRATIVE } from "@agentix/spec";
import { append, type By } from "../../activity/journal";
import type { ComposerAnswer, ComposerHandle, ComposerRooms, SpawnComposerOptions } from "../../ports";
import { actionsOf, closeExploration, isInFlight, MissionRow } from "../../trading/positions";
import { isHostHandle } from "../../user/sector-threads";
import { targetOf } from "../lanes";
import { GatherPlan, runGatherPlan, runPureTool, type PureInvokeFn, type UsesMap } from "../pure-tools";
import { boundedToolRecord, resolveThreadTool, routeToolAsk, TOOL_ASK_CAUSE, toolReplyEvent, type RecordedToolReply } from "./recorded-tool";
import { deploymentProgram, deploymentVersions, fileHash, writeSave as persistSave, writeVersionSave } from "./store";
import { deploymentSystem } from "./system";
import { CheckAnswer, composerCheck } from "./wasm";

export { isHostHandle };

const HOST: By = { kind: "host" };
const COMPOSER: By = { kind: "composer" };

const SavedMissions = z.looseObject({
  missions: z.record(z.string(), z.looseObject({ open_asks: z.array(z.union([z.string(), z.looseObject({ id: z.string().optional() })])).optional() })).optional(),
});
const DoorAsk = z.object({ id: z.string(), mission: z.number(), block: z.string(), block_id: z.string().optional(), to: z.string(), body: z.unknown() });
const AgentAsk = z.object({
  id: z.string(),
  mission: z.number(),
  block: z.string(),
  to: z.string(),
  body: z.looseObject({
    type: z.custom<keyof typeof NARRATIVE>((t) => typeof t === "string" && Object.hasOwn(NARRATIVE, t)).optional(),
    content: z.record(z.string(), z.unknown()).optional(),
  }),
});
const TraceLine = z.object({ mission: z.number(), block: z.string(), id: z.string().optional(), from: z.string(), to: z.string() });
const V2AskBody = z.looseObject({
  tool: z.string(),
  scope: z.string().optional(),
  input: z.unknown().optional(),
  deadline_ms: z.number().nullable().optional(),
  money: z.boolean().optional(),
});
const FileUsesSchema = z.looseObject({
  uses: z.record(z.string(), z.looseObject({ orb: z.string().optional(), thread: z.string().optional(), in_test: z.string().optional() })).optional(),
});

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

export type ProgramDeps = {
  owner?: symbol;
  db: Database;
  deploymentId: number;
  sectorId: number;
  orbId: number;
  dataDir: string;
  spawnComposer: (opts: SpawnComposerOptions) => Promise<ComposerHandle>;
  readProgram?: () => { file: string; surface: string; save: string | null } | null;
  writeSave?: (save: string) => void;
  checkFile?: (file: string, surface: string) => Promise<unknown>;
  callTool?: (call: { connection: string; tool: string; input: unknown; deadline_ms: number }) => Promise<{ output: unknown; pure?: boolean }>;
  sendDoorAsk: (ask: { id: string; mission: number; block: string; block_id?: string; to: string; body: unknown }) => Promise<{
    status?: "refused" | "sent" | "unknown" | "resting" | "done" | "failed";
    filled?: string;
    price?: number;
    trade?: string;
    reason?: string;
    value?: unknown;
    error?: { kind: string; message: string };
  }>;
  onRefused?: (r: { error: string; reason: string; bytes: number; limit: number }) => void;
  onMissionAborted?: (missionId: number, block: string) => Promise<void> | void;
  onAgentAsk?: (ask: { id: string; mission: number; block: string; to: string; type: string; content: Record<string, unknown> }) => void;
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
  readonly currentVersionHash: string;
  addVersion: (version: { hash: string; file: string; surface: string; save?: string | null }) => Promise<void>;
  syncRooms: () => Promise<void>;
  deliver: (event: unknown) => Promise<void>;
  drain: () => Promise<void>;
  stop: () => Promise<void>;
};

export function prepareRestartSave(db: Database, deploymentId: number, sectorId: number, rawSave: string | null): string {
  return db.transaction(() => {
    const exploring = rows(MissionRow, db.query("SELECT * FROM missions WHERE deployment_id = ? AND state = 'exploring'").all(deploymentId));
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
      if (missionsMap?.[String(m.id)]) {
        delete missionsMap[String(m.id)];
        changed = true;
      }
      closeExploration(db, m.id, HOST);
    }
    if (!rawSave || rawSave === "null") return "";
    if (!changed || !parsed) return rawSave;
    return JSON.stringify(parsed);
  })();
}

export async function startProgram(deps: ProgramDeps): Promise<RunningProgram> {
  const custom = deps.readProgram?.();
  const versions = custom
    ? [{ versionId: null, hash: fileHash(custom.file), file: custom.file, surface: custom.surface, save: custom.save, current: true }]
    : deploymentVersions(deps.db, deps.deploymentId);
  if (!versions.length) throw new Error(`deployment ${deps.deploymentId} has no strategy program`);

  const check = deps.checkFile ?? (async (f: string, s: string) => composerCheck(f, s));
  for (const v of versions) {
    const answer = CheckAnswer.parse(await check(v.file, v.surface));
    if (answer.passed !== true) throw new Error(answer.refusals?.[0]?.reason ?? "the strategy file failed its check");
  }

  const handle = await deps.spawnComposer({ owner: deps.owner, deploymentId: deps.deploymentId, dataDir: deps.dataDir });
  let currentVersionHash = versions.at(-1)!.hash;
  let uses: UsesMap = parseUsesOf(versions.at(-1)!.file);
  let allRooms: ComposerRooms["rooms"] = [];
  const subs = new Map<string, () => void>();
  let queue: Promise<void> = Promise.resolve();
  let stopped = false;

  const enqueue = (fn: () => Promise<void>): Promise<void> => {
    const next = queue.then(fn, fn);
    queue = next.then(() => undefined, () => undefined);
    return next;
  };

  const subscribeAll = () => {
    if (!deps.subscribeRoom) return;
    const wanted = new Map<string, { room: string; last: number; from?: string }>();
    for (const r of allRooms) {
      const prev = wanted.get(r.room);
      if (!prev || r.last > prev.last) wanted.set(r.room, r);
    }
    for (const [room, unsub] of [...subs.entries()]) {
      if (!wanted.has(room)) {
        unsub();
        subs.delete(room);
      }
    }
    for (const [room, spec] of wanted) {
      if (subs.has(room)) continue;
      let instanceId: number | null = null;
      if (spec.from && !isHostHandle(spec.from)) {
        try {
          instanceId = targetOf(deps.db, deps.deploymentId, spec.from).instanceId;
        } catch {
          instanceId = null;
        }
      }
      const unsub = deps.subscribeRoom(
        room,
        spec.last,
        (msg) => {
          if (stopped) return;
          const barTime = msg.time ?? Date.now();
          if (msg.room.includes(".bar.") && Number.isFinite(barTime)) {
            try {
              deps.db.query("UPDATE deployments SET last_bar = MAX(COALESCE(last_bar, 0), ?) WHERE id = ?").run(Math.trunc(barTime), deps.deploymentId);
            } catch {
              // best-effort telemetry
            }
          }
          void deliver({
            kind: "data",
            id: `room:${room}:${barTime}`,
            room: msg.room,
            time: barTime,
            visible_at: msg.visible_at ?? barTime,
            body: msg.body ?? [],
          });
        },
        { from: spec.from, instanceId },
      );
      subs.set(room, unsub);
    }
  };

  try {
    for (const v of versions) {
      const saved = prepareRestartSave(deps.db, deps.deploymentId, deps.sectorId, v.save);
      const sys = deploymentSystem(deps.db, deps.deploymentId, v.hash);
      const loaded = await handle.load(v.file, saved, v.surface, JSON.stringify({ sys }));
      if (loaded.refused?.length) {
        throw new Error(`composer load refused: ${loaded.refused.join("; ")}`);
      }
      allRooms = loaded.rooms ?? [];
    }
    subscribeAll();
  } catch (err) {
    for (const unsub of subs.values()) unsub();
    subs.clear();
    await handle.stop().catch(() => {});
    throw err;
  }

  const abortedMissions = new Set<number>();

  const pureInvoke: PureInvokeFn = async (scope, tool, input) => {
    const thread = uses[scope]?.thread ?? uses[scope]?.orb ?? scope;
    const pure = runPureTool(`${thread}.${tool}`, input);
    if (pure) return pure;
    if (deps.callTool) {
      try {
        const res = await deps.callTool({ connection: scope, tool: `${scope}.${tool}`, input, deadline_ms: 10_000 });
        return { output: res.output };
      } catch (err) {
        return { error: { kind: "tool", message: err instanceof Error ? err.message : String(err) } };
      }
    }
    return { error: { kind: "missing_runner", message: `no runner for ${thread}.${tool}` } };
  };

  async function runCycle(): Promise<void> {
    for (let step = 0; step < 64; step++) {
      const ans: ComposerAnswer = await handle.next();
      if (ans.answer === "idle") return;
      if (ans.answer === "refused") {
        deps.onRefused?.({ error: ans.error, reason: ans.reason, bytes: ans.bytes, limit: ans.limit });
        return;
      }
      if (ans.answer === "gather") {
        const rawPlan =
          ans.plan && typeof ans.plan === "object" && !Array.isArray(ans.plan)
            ? (ans.plan as Record<string, unknown>)
            : null;
        if (rawPlan && Object.keys(rawPlan).length > 0) {
          const planParsed = GatherPlan.safeParse(rawPlan);
          const results = planParsed.success
            ? await runGatherPlan(planParsed.data, pureInvoke, uses)
            : Object.fromEntries(
                Object.keys(rawPlan).map((k) => [
                  k,
                  { error: { kind: "invalid_plan", message: planParsed.error.issues[0]?.message ?? "invalid gather plan" } },
                ]),
              );
          await handle.answer({ answers: results });
          continue;
        }
        const callAnswers: {
          connection: string;
          id?: string;
          answered_at: number;
          output?: unknown;
          error?: { kind: string; message: string };
        }[] = [];
        for (const c of ans.calls ?? []) {
          const dot = c.tool.indexOf(".");
          const scope = c.connection?.trim() || (dot > 0 ? c.tool.slice(0, dot) : "");
          const toolName = dot > 0 ? c.tool.slice(dot + 1) : c.tool;
          const res = await pureInvoke(scope, toolName, c.input);
          callAnswers.push(
            "error" in res
              ? { connection: c.connection, id: c.id, answered_at: Date.now(), error: res.error }
              : { connection: c.connection, id: c.id, answered_at: Date.now(), output: res.output },
          );
        }
        await handle.answer({ answers: callAnswers });
        continue;
      }
      if (ans.answer === "commit") {
        if (deps.writeSave) deps.writeSave(ans.save);
        else writeVersionSave(deps.db, deps.deploymentId, currentVersionHash, ans.save, currentVersionHash);

        const newlyAborted: { mission: number; block: string }[] = [];
        for (const t of ans.trace ?? []) {
          const tr = TraceLine.safeParse(t);
          if (!tr.success) continue;
          if (tr.data.to === "failed" && !abortedMissions.has(tr.data.mission)) {
            abortedMissions.add(tr.data.mission);
            newlyAborted.push({ mission: tr.data.mission, block: tr.data.block });
          }
          try {
            append(deps.db, {
              sector_id: deps.sectorId,
              mission_id: tr.data.mission,
              deployment_id: deps.deploymentId,
              type: "block.moved",
              by: COMPOSER,
              content: { block: tr.data.block, ...(tr.data.id ? { id: tr.data.id } : {}), from: tr.data.from, to: tr.data.to },
            });
          } catch {
            // ignore trace errors on closed missions
          }
        }
        for (const ab of newlyAborted) {
          await deps.onMissionAborted?.(ab.mission, ab.block);
        }

        const followUps: unknown[] = [];
        for (const item of ans.outbox ?? []) {
          const agent = AgentAsk.safeParse(item);
          if (agent.success && agent.data.body.type) {
            deps.onAgentAsk?.({
              id: agent.data.id,
              mission: agent.data.mission,
              block: agent.data.block,
              to: agent.data.to,
              type: String(agent.data.body.type),
              content: agent.data.body.content ?? {},
            });
            continue;
          }
          const door = DoorAsk.safeParse(item);
          if (!door.success) continue;
          const v2 = V2AskBody.safeParse(door.data.body);
          const route = routeToolAsk(v2.success ? v2.data.tool : null, v2.success ? v2.data.money : undefined);
          if (route === "door") {
            const rep = await deps.sendDoorAsk(door.data);
            if (rep.status !== "sent" && rep.status !== "unknown") {
              if (rep.status === "refused" || rep.status === "failed") {
                followUps.push({
                  kind: "connection",
                  id: `door:${door.data.id}`,
                  connection: door.data.to,
                  time: Date.now(),
                  error: rep.error ?? { kind: rep.status === "refused" ? "refused" : "venue", message: rep.reason ?? "order failed", ask: door.data.id },
                });
              } else {
                followUps.push({
                  kind: "connection",
                  id: `door:${door.data.id}`,
                  connection: door.data.to,
                  time: Date.now(),
                  body: { ask: door.data.id, value: rep.value ?? rep },
                });
              }
            }
          } else if (route === "bus" && v2.success && deps.callTool) {
            const threadTool = resolveThreadTool(v2.data.tool, uses);
            let reply: RecordedToolReply;
            try {
              const res = await deps.callTool({
                connection: door.data.to,
                tool: threadTool,
                input: v2.data.input,
                deadline_ms: v2.data.deadline_ms ?? 10_000,
              });
              reply = { version: 2, status: "done", value: res.output as z.infer<typeof RecordedToolReply> extends { value: infer V } ? V : never };
            } catch (err) {
              reply = { version: 2, status: "failed", error: { kind: "tool", message: err instanceof Error ? err.message : String(err) } };
            }
            const rec = boundedToolRecord(door.data.to, threadTool, v2.data.input, reply);
            try {
              append(deps.db, {
                sector_id: deps.sectorId,
                mission_id: door.data.mission,
                deployment_id: deps.deploymentId,
                type: "tool.answered",
                by: COMPOSER,
                cause: `${TOOL_ASK_CAUSE}${door.data.id}`,
                content: rec,
              });
            } catch {
              // best-effort
            }
            followUps.push(toolReplyEvent(door.data.id, door.data.to, Date.now(), reply));
          }
        }
        if (!followUps.length) return;
        for (const ev of followUps) await handle.take(ev);
      }
    }
  }

  const deliver = (event: unknown) =>
    enqueue(async () => {
      if (stopped) return;
      const depState = row(z.object({ state: z.string() }), deps.db.query("SELECT state FROM deployments WHERE id = ?").get(deps.deploymentId))?.state;
      if (depState && DEPLOYMENT_HELD.includes(depState as (typeof DEPLOYMENT_HELD)[number])) {
        const e = event as { kind?: string; connection?: string; body?: { closed?: boolean } };
        if (e.kind === "connection" && e.connection === "mission" && !e.body?.closed) return;
      }
      await handle.take(event);
      await runCycle();
    });

  const drain = () => enqueue(() => (stopped ? Promise.resolve() : runCycle()));

  const addVersion = (version: { hash: string; file: string; surface: string; save?: string | null }) =>
    enqueue(async () => {
      if (stopped) return;
      const sys = deploymentSystem(deps.db, deps.deploymentId, version.hash);
      const loaded = await handle.load(version.file, version.save ?? "", version.surface, JSON.stringify({ sys }));
      if (loaded.refused?.length) {
        throw new Error(`composer load refused: ${loaded.refused.join("; ")}`);
      }
      currentVersionHash = version.hash;
      uses = parseUsesOf(version.file);
      allRooms = loaded.rooms ?? [];
      subscribeAll();
    });

  const syncRooms = () =>
    enqueue(async () => {
      if (stopped) return;
      subscribeAll();
    });

  const stop = async () => {
    stopped = true;
    for (const unsub of subs.values()) unsub();
    subs.clear();
    await handle.stop();
  };

  return {
    handle,
    get rooms() {
      return allRooms;
    },
    get currentVersionHash() {
      return currentVersionHash;
    },
    addVersion,
    syncRooms,
    deliver,
    drain,
    stop,
  };
}
