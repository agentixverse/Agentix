import type { Database } from "bun:sqlite";
import { z } from "zod";
import { rows as rowsOf, singleFlight } from "@agentix/kernel";
import { budgetLeft } from "../reflex/adjustments";
import { append, journalWindow, KillEntry, type By, type Entry } from "../trading/journal";
import { covers, missionTarget } from "../trading/kills";
import { getMission, homeOrbOf, orbsOf, type Mission } from "../trading/positions";
import { Refusal } from "../tradespace/errors";
import type { Tools } from "../infrastructure/tools";
import type { Rooms } from "../infrastructure/rooms";
import { readTools, type ReadDone } from "./reads";
import type { Model } from "./model";
import { createRunner, type ModelMessage, type Runner } from "./runner";

// ── Per-mission scout (6.7b): one scout per mission, whose only memory is its mission's journal ──

const SCOUT_BY: By = { kind: "scout" };
const SCOUT_LISTENS = [
  "fill",
  "fill.not_applied",
  "refused",
  "kill",
  "kill.lifted",
  "chat",
  "checkin.due",
  "mission.closed",
  "block.notified",
  "block.asked",
  "block.failed",
  "expectation.missed",
] as const;

const MISSION_SCOUT_INSTRUCTIONS = `You are the scout for one trading mission: one position on one orb. You wake when
something happens to it, or when its owner writes to you.

Say briefly what happened and whether anything needs attention. Answer questions plainly, using
only what is in front of you. You have no direct door call: you read only, and when your mission
closes you write a brief reflection.`;

const seenKills = (d: Database, sectorId: number) => {
  const raised = rowsOf(z.object({ content: z.string() }), d.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'kill'").all(sectorId));
  return new Map(
    raised.map((r) => {
      const k = KillEntry.parse(JSON.parse(r.content));
      return [k.id, k.scope] as const;
    })
  );
};

function describeEntry(type: string, c: Record<string, unknown>): string {
  if (type === "chat") return `The owner wrote: ${String(c.text ?? "")}`;
  if (type === "checkin.due") return `A check-in you scheduled fell due (every ${String(c.every_ms ?? "")} ms): look at the mission.`;
  if (type === "fill") return `Fill: ${JSON.stringify(c.qty)} at ${String(c.price ?? "")}.`;
  if (type === "fill.not_applied") return `A report about action ${String(c.action_id ?? "")} wasn't applied: ${String(c.reason ?? "")}.`;
  if (type === "refused") return `The door refused a ${String(c.side ?? c.effect ?? "")}: ${String(c.reason ?? "")}.`;
  if (type === "kill") return `A ${String(c.level ?? "")} kill now covers this mission: ${String(c.why ?? "")}.`;
  if (type === "kill.lifted") return `A kill over this mission was lifted: ${String(c.why ?? "")}.`;
  if (type === "mission.closed") return "The mission is closed: its position is flat and nothing is in flight.";
  if (type === "block.notified") return `Block ${String(c.block ?? "")} notified: ${JSON.stringify(c.values ?? {})}.`;
  if (type === "block.asked") return `Block ${String(c.block ?? "")} asked: ${String(c.question ?? JSON.stringify(c.values ?? {}))}.`;
  if (type === "block.failed") return `Block ${String(c.block ?? "")} failed: ${JSON.stringify(c.error ?? {})}.`;
  if (type === "expectation.missed") return `An expectation missed: ${String(c.measure ?? "")} was ${c.value === null ? "missing" : String(c.value)} (normal ${String(c.normal ?? "")}, limit ${String(c.limit ?? "")}, by ${String(c.by ?? "")}) on block ${String(c.block ?? "")}; on_miss: ${String(c.on_miss ?? "")}.`;
  return type;
}

const RecordShape = z.record(z.string(), z.unknown());

function toMessages(entries: Entry[]): ModelMessage[] {
  const out: ModelMessage[] = [];
  for (const e of entries) {
    const parsed = RecordShape.safeParse(e.content);
    const c = parsed.success ? parsed.data : {};
    if (e.type === "scout.said" || e.type === "manager.said") {
      if (typeof c.text === "string") out.push({ role: "assistant", content: c.text });
    } else if (e.type !== "agent.read" && e.type !== "scout.failed" && e.type !== "manager.failed" && e.type !== "scout.answered") {
      out.push({ role: "user", content: describeEntry(e.type, c) });
    }
  }
  return out;
}

export type BlockToolName = "select" | "read" | "fill" | "set";

const NO_MODEL = "no model is set";

export function createMissionScouts(deps: {
  db: () => Database | null;
  runner: Runner;
  tools: () => Pick<Tools, "call"> | null;
  rooms?: () => Pick<Rooms, "newest"> | null;
  blockTool?: (missionId: number, name: BlockToolName, input: Record<string, unknown>) => Promise<unknown>;
  log: (event: string, detail?: Record<string, unknown>) => void;
}) {
  const flights = singleFlight(deps.log);
  const seenSeq = new Map<number, number>();

  const db = () => {
    const d = deps.db();
    if (!d) throw new Error("the database is closed");
    return d;
  };

  function lastSeen(d: Database, m: Mission): number {
    const cached = seenSeq.get(m.id);
    if (cached !== undefined) return cached;
    const row = rowsOf(
      z.object({ seq: z.number().nullable() }),
      d.query("SELECT MAX(seq) AS seq FROM journal WHERE sector_id = ? AND mission_id = ? AND type IN ('scout.said', 'scout.failed', 'manager.said', 'manager.failed')").all(m.sector_id, m.id)
    )[0];
    if (row?.seq !== null && row?.seq !== undefined) {
      seenSeq.set(m.id, row.seq);
      return row.seq;
    }
    const started = rowsOf(
      z.object({ seq: z.number().nullable() }),
      d.query("SELECT seq FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'mission.started' ORDER BY seq DESC LIMIT 1").all(m.sector_id, m.id)
    )[0];
    const s = started?.seq ?? 0;
    seenSeq.set(m.id, s);
    return s;
  }

  function pending(d: Database, m: Mission) {
    const since = lastSeen(d, m);
    const list = rowsOf(
      z.object({ seq: z.number(), type: z.string(), content: z.string(), mission_id: z.number().nullable() }),
      d
        .query(`SELECT seq, type, content, mission_id FROM journal WHERE sector_id = ? AND seq > ? AND type IN (${SCOUT_LISTENS.map(() => "?").join(", ")}) ORDER BY seq`)
        .all(m.sector_id, since, ...SCOUT_LISTENS)
    );
    const events: { seq: number; type: string; content: Record<string, unknown> }[] = [];
    for (const r of list) {
      const c = RecordShape.parse(JSON.parse(r.content));
      // A question to you is yours, not the scout's: it never wakes it (agent-channel rule 10).
      if (r.type === "block.asked" && c.to === "user") continue;
      // Build plan 8.2a (composer/expectations.8): an expectation miss only wakes when its on_miss says "wake".
      if (r.type === "expectation.missed" && c.on_miss !== "wake") continue;
      let mine = r.mission_id === m.id;
      if (r.type === "kill") {
        const scope = KillEntry.shape.scope.safeParse(c.scope);
        const lanesOfKill = orbsOf(d, m.id);
        mine = scope.success && (lanesOfKill.length ? lanesOfKill.some((orb) => covers(scope.data, missionTarget(d, m, orb))) : covers(scope.data, missionTarget(d, m)));
      } else if (r.type === "kill.lifted") {
        const scope = seenKills(d, m.sector_id).get(String(c.id));
        const lanesOfLifted = orbsOf(d, m.id);
        mine = scope !== undefined && (lanesOfLifted.length ? lanesOfLifted.some((orb) => covers(scope, missionTarget(d, m, orb))) : covers(scope, missionTarget(d, m)));
      } else if (r.type === "fill.not_applied") {
        mine = rowsOf(z.object({ mission_id: z.number().nullable() }), d.query("SELECT mission_id FROM actions WHERE id = ?").all(String(c.action_id)))[0]?.mission_id === m.id;
      }
      if (!mine) continue;
      // A closed mission's scout wakes on nothing (its journal has ended) — except `mission.closed`
      // itself and, crucially, expectation.missed: a wake miss can land on the final fill that closed
      // the mission, and it must not be dropped just because the fill arrived first (8.2a).
      if (m.state === "closed" && r.type !== "chat" && r.type !== "mission.closed" && r.type !== "expectation.missed") continue;
      events.push({ seq: r.seq, type: r.type, content: c });
    }
    return { events, through: list.length ? list[list.length - 1]!.seq : since };
  }

  async function wake(missionId: number) {
    const d = db();
    const m = getMission(d, missionId);
    if (!m) return;
    const { events, through } = pending(d, m);
    if (!events.length) {
      if (through > lastSeen(d, m)) seenSeq.set(m.id, through);
      return;
    }
    const history = toMessages(journalWindow(d, { sector_id: m.sector_id, mission_id: m.id }).filter((e) => e.seq < events[0]!.seq));
    const prompt = [`Mission ${m.id} (${m.state}):`, "Since you last looked:", ...events.map((e) => describeEntry(e.type, e.content))].join("\n");
    const blockTools =
      m.state === "closed" || !deps.blockTool
        ? {}
        : Object.fromEntries(
            (["select", "read", "fill", "set"] as const).map((name) => [
              name,
              {
                description: `Composer block tool: ${name}`,
                inputSchema: z.record(z.string(), z.unknown()),
                execute: async (input: Record<string, unknown>) => await deps.blockTool!(m.id, name, input),
              },
            ])
          );
    const tools =
      m.state === "closed"
        ? undefined
        : { ...readTools(deps, { by: SCOUT_BY, missionId: m.id, sectorId: m.sector_id, orbId: homeOrbOf(d, m.id) ?? 0 }), ...blockTools };
    // Past the sector's daily model budget the scout waits: its pending events stay unheard until tomorrow.
    if (budgetLeft(d, "scout", m.sector_id) <= 0) return;
    const answer = await deps.runner.run({
      role: "scout",
      sectorId: m.sector_id,
      instructions: MISSION_SCOUT_INSTRUCTIONS,
      messages: [...history, { role: "user", content: prompt }],
      ...(tools ? { tools } : {}),
      steps: 4,
    });

    d.transaction(() => {
      if (!answer || "reason" in answer) {
        // Every failed turn journals (GPT round 2): the budget counts journaled
        // turns, so a repeat failure is a turn and must be counted.
        if (answer) {
          append(d, { sector_id: m.sector_id, mission_id: m.id, type: "scout.failed", by: SCOUT_BY, cause: String(m.id), content: { reason: answer.reason, through_seq: through } });
        }
        if (answer) seenSeq.set(m.id, through);
        return;
      }
      if (answer.toolCalls?.length && getMission(d, m.id)?.state !== "closed") {
        for (const call of answer.toolCalls) {
          append(d, { sector_id: m.sector_id, mission_id: m.id, type: "scout.answered", by: SCOUT_BY, cause: String(m.id), content: { tool: call.toolName, input: call.input, changed: [], refused: [] } });
        }
      }
      const kind = events.some((e) => e.type === "mission.closed") ? "reflection" : events.some((e) => e.type === "chat") ? "reply" : "analysis";
      append(d, { sector_id: m.sector_id, mission_id: m.id, type: "scout.said", by: SCOUT_BY, cause: String(m.id), content: { kind, text: answer.text } });
      seenSeq.set(m.id, through);
    }).immediate();
  }

  /** Whether the block with this stable id asks the scout for a go or no-go, read from its deployment's strategy file. */
  function asksGo(d: Database, m: Mission, blockId: unknown): boolean {
    if (typeof blockId !== "string" || m.deployment_id === null) return false;
    const file = rowsOf(z.object({ file: z.string().nullable() }), d.query("SELECT file FROM deployments WHERE id = ?").all(m.deployment_id))[0]?.file;
    if (!file) return false;
    const find = (node: unknown): unknown => {
      if (!node || typeof node !== "object") return undefined;
      const n = node as { id?: unknown; children?: unknown[] };
      if (n.id === blockId) return n;
      for (const child of n.children ?? []) {
        const found = find(child);
        if (found) return found;
      }
      return undefined;
    };
    return (find((JSON.parse(file) as { tree?: unknown }).tree) as { asks_scout?: unknown } | undefined)?.asks_scout === "go";
  }

  /**
   * With no model, nobody can think, so a block that asks the scout gets a no now, not at its deadline, and the
   * journal says why (agents "The scout needs a model"). A go is answered `fill(go, false)`, the way the scout says
   * no (agent-channel, "Answering a go or no-go"). A value has no no to send: it ends at its deadline, as any late
   * answer does, with the reason on the record now.
   */
  async function answerWithNoModel(missionId: number) {
    const d = db();
    const m = getMission(d, missionId);
    if (!m) return;
    const { events, through } = pending(d, m);
    for (const e of events) {
      if (e.type !== "block.asked" || e.content.to !== "scout") continue;
      const block = String(e.content.block);
      const input = { selector: `[number="${block}"]`, name: "go", value: false };
      const go = asksGo(d, m, e.content.id);
      if (go && deps.blockTool) await deps.blockTool(m.id, "fill", input);
      // The program journals the call as `scout.answered` itself (logic rule 4); this says why. No model call
      // was spent, so `free` marks it as not-a-turn for the model budget (GPT round 2).
      d.transaction(() => append(d, { sector_id: m.sector_id, mission_id: m.id, type: "scout.failed", by: SCOUT_BY, cause: String(m.id), content: { block, reason: NO_MODEL, free: true } })).immediate();
    }
    seenSeq.set(m.id, through);
  }

  function tick() {
    const d = deps.db();
    if (!d) return;
    if (!deps.runner.available()) {
      for (const { id } of rowsOf(z.object({ id: z.number() }), d.query("SELECT id FROM missions WHERE state != 'closed'").all())) {
        const m = getMission(d, id);
        if (m && pending(d, m).events.some((e) => e.type === "block.asked")) flights.run(`scout:${id}`, () => answerWithNoModel(id));
      }
      return;
    }
    const missions = rowsOf(z.object({ id: z.number() }), d.query("SELECT id FROM missions").all());
    for (const { id } of missions) {
      const m = getMission(d, id);
      if (!m) continue;
      if (!pending(d, m).events.length) continue;
      flights.run(`scout:${id}`, async () => {
        const before = lastSeen(d, m);
        await wake(id);
        if (lastSeen(d, m) > before) queueMicrotask(tick);
      });
    }
  }

  return {
    available: () => deps.runner.available(),
    tick,
    chat(missionId: number, text: string) {
      const d = db();
      if (!deps.runner.available()) throw new Refusal(409, `${NO_MODEL}, so no scout can answer: set AGENTIX_MODEL`);
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      return d.transaction(() => {
        append(d, { sector_id: m.sector_id, mission_id: m.id, type: "chat", by: { kind: "user" }, cause: String(m.id), content: { text } });
        return rowsOf(z.object({ seq: z.number() }), d.query("SELECT MAX(seq) AS seq FROM journal WHERE sector_id = ?").all(m.sector_id))[0]!.seq;
      }).immediate();
    },
    drain: () => flights.drain(),
  };
}
export type MissionScouts = ReturnType<typeof createMissionScouts>;
