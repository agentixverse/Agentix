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
import { createRunner, type ModelMessage, type Runner, type ToolSet } from "./runner";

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

You have no direct door or order call: you act on the mission only through Composer's block tools
(select, read, fill, set), and you may read market/thread data to inform your decision.

When a block asks you for a decision (block.asked), you MUST answer it before its deadline by
calling the \`fill\` tool — do not just reply in text without calling \`fill\`:
- For a go/no-go gate, call \`fill\` with \`{ selector: "[number=\\"<block>\\"]", name: "go", value: true }\` to approve or \`value: false\` to hold off.
- Be decisive and fast so your \`fill\` call lands before the deadline.

Then say briefly what you decided and why. Answer owner questions plainly using only what is in
front of you, and when your mission closes write a brief reflection.`;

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
  if (type === "block.asked") {
    const block = String(c.block ?? "");
    const title = typeof c.title === "string" && c.title ? ` (${c.title})` : "";
    const prompt = typeof c.directions === "string" && c.directions
      ? c.directions
      : typeof c.question === "string" && c.question
        ? c.question
        : JSON.stringify(c.values ?? {});
    const values = c.values && typeof c.values === "object" && Object.keys(c.values as Record<string, unknown>).length
      ? ` Values: ${JSON.stringify(c.values)}.`
      : "";
    const secs = typeof c.deadline === "number" ? Math.max(0, Math.round((c.deadline - Date.now()) / 1000)) : null;
    const deadlineNote = secs !== null ? ` Deadline: ~${secs}s.` : "";
    return `Block ${block}${title} asked you: ${prompt}${values}${deadlineNote} Upstream gates in this lane have already passed to reach this block (you can call \`read\` on prior blocks like \`[number="1.2"]\` to inspect stored values, or check venue bars/quote if needed). You MUST call \`fill\` with selector \`[number="${block}"]\`, name \`"go"\`, and value \`true\` or \`false\` before the deadline.`;
  }
  if (type === "block.failed") return `Block ${String(c.block ?? "")} failed: ${JSON.stringify(c.error ?? {})}.`;
  if (type === "expectation.missed") return `An expectation missed: ${String(c.measure ?? "")} was ${c.value === null ? "missing" : String(c.value)} (normal ${String(c.normal ?? "")}, limit ${String(c.limit ?? "")}, by ${String(c.by ?? "")}) on block ${String(c.block ?? "")}; on_miss: ${String(c.on_miss ?? "")}.`;
  return type;
}

const RecordShape = z.record(z.string(), z.unknown());

function toMessages(entries: Entry[]): ModelMessage[] {
  // Track which block.asked entries already received a scout.answered `fill` later in the journal,
  // so the scout never re-submits `fill [number="1.3"] go=true` on subsequent wakes.
  const answeredAfter = new Set<number>();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.type !== "block.asked") continue;
    const c = RecordShape.safeParse(e.content);
    const block = c.success ? String(c.data.block ?? "") : "";
    for (let j = i + 1; j < entries.length; j++) {
      const next = entries[j]!;
      if (next.type !== "scout.answered") continue;
      const nc = RecordShape.safeParse(next.content);
      if (!nc.success) continue;
      const tool = String(nc.data.tool ?? "");
      const changed = Array.isArray(nc.data.changed) ? nc.data.changed : [];
      if (tool === "fill" && (changed.length > 0 || (block && JSON.stringify(nc.data.input ?? "").includes(block)))) {
        answeredAfter.add(i);
        break;
      }
    }
  }
  const out: ModelMessage[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    const parsed = RecordShape.safeParse(e.content);
    const c = parsed.success ? parsed.data : {};
    if (e.type === "scout.said" || e.type === "manager.said") {
      if (typeof c.text === "string") out.push({ role: "assistant", content: c.text });
    } else if (e.type === "scout.answered") {
      const tool = String(c.tool ?? "");
      if (tool === "fill" || tool === "set") {
        const changed = Array.isArray(c.changed) ? c.changed : [];
        const refused = Array.isArray(c.refused) ? c.refused : [];
        out.push({ role: "assistant", content: `[Already answered via ${tool}: changed=${JSON.stringify(changed)}, refused=${JSON.stringify(refused)}]` });
      }
    } else if (e.type === "block.asked" && answeredAfter.has(i)) {
      const block = String(c.block ?? "");
      out.push({ role: "user", content: `Block ${block} previously asked for a decision (already answered below — do not call fill for it again).` });
    } else if (e.type !== "agent.read" && e.type !== "scout.failed" && e.type !== "manager.failed") {
      out.push({ role: "user", content: describeEntry(e.type, c) });
    }
  }
  return out;
}

const MONEY_TOOLS = new Set(["trade", "amend", "cancel", "close", "transfer"]);

/**
 * Validates a `sys.scout.ask` structured reply against its declared `output_schema` (agentix: 2 §4.3).
 * Returns `null` when valid, or a concise error message describing the schema mismatch.
 */
export function validateScoutAskOutput(output: unknown, outputSchema: unknown): string | null {
  const schema = RecordShape.safeParse(outputSchema);
  if (!schema.success) return null;
  const s = schema.data;
  if (s.type === "object") {
    const rec = RecordShape.safeParse(output);
    if (!rec.success) return "sys.scout.ask output must be a JSON object";
    if (Array.isArray(s.required)) {
      for (const key of s.required) {
        if (typeof key === "string" && !(key in rec.data)) {
          return `sys.scout.ask output missing required property "${key}"`;
        }
      }
    }
    const props = RecordShape.safeParse(s.properties);
    if (props.success) {
      for (const [k, propSchemaRaw] of Object.entries(props.data)) {
        if (!(k in rec.data)) continue;
        const propSchema = RecordShape.safeParse(propSchemaRaw);
        if (!propSchema.success) continue;
        const val = rec.data[k];
        const pt = propSchema.data.type;
        if (pt === "boolean" && typeof val !== "boolean") return `sys.scout.ask "${k}" must be boolean`;
        if (pt === "string" && typeof val !== "string") return `sys.scout.ask "${k}" must be string`;
        if ((pt === "number" || pt === "integer") && typeof val !== "number") return `sys.scout.ask "${k}" must be number`;
        if (typeof val === "number") {
          if (pt === "integer" && !Number.isInteger(val)) return `sys.scout.ask "${k}" must be integer`;
          if (typeof propSchema.data.minimum === "number" && val < propSchema.data.minimum) {
            return `sys.scout.ask "${k}" (${val}) is below minimum ${propSchema.data.minimum}`;
          }
          if (typeof propSchema.data.maximum === "number" && val > propSchema.data.maximum) {
            return `sys.scout.ask "${k}" (${val}) exceeds maximum ${propSchema.data.maximum}`;
          }
        }
      }
    }
  }
  return null;
}

/**
 * Derives Scout's non-money tool exposure strictly from an `agentix: 2` deployment's `uses` map (§4.5):
 * exposes read-only tools + non-money channel send tools, and NEVER exposes money tools (`trade`/`amend`/`cancel`/`close`/`transfer`).
 */
export function scoutAllowedChannelHandles(file: string | null | undefined): { handle: string; thread: string }[] {
  if (!file) return [];
  try {
    const parsed = z
      .looseObject({
        uses: z.record(z.string(), z.looseObject({ thread: z.string().optional(), orb: z.string().optional() })).optional(),
      })
      .safeParse(JSON.parse(file));
    if (!parsed.success || !parsed.data.uses) return [];
    const out: { handle: string; thread: string }[] = [];
    for (const [handle, u] of Object.entries(parsed.data.uses)) {
      if (typeof u.thread === "string" && u.thread && !MONEY_TOOLS.has(u.thread) && u.thread !== "scout" && u.thread !== "indicators") {
        out.push({ handle, thread: u.thread });
      }
    }
    return out;
  } catch {
    return [];
  }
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
      z.object({ seq: z.number(), type: z.string(), content: z.string(), mission_id: z.number().nullable(), cause: z.string().nullable() }),
      d
        .query(`SELECT seq, type, content, mission_id, cause FROM journal WHERE sector_id = ? AND seq > ? AND type IN (${SCOUT_LISTENS.map(() => "?").join(", ")}) ORDER BY seq`)
        .all(m.sector_id, since, ...SCOUT_LISTENS)
    );
    const events: { seq: number; type: string; content: Record<string, unknown> }[] = [];
    for (const r of list) {
      const c = RecordShape.parse(JSON.parse(r.content));
      // A mission's opening directions are its history, read when the scout wakes for something else: they don't wake it.
      if (r.type === "chat" && r.cause?.endsWith(":directions")) continue;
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
    // Pre-attach a concise snapshot of passed/waiting blocks on `block.asked` so the scout can
    // decide in 1-2 turns inside tight deadlines without burning 5 round-trips on `select`/`read`.
    let blockSnapshot = "";
    const hasScoutAsk = m.state !== "closed" && events.some((e) => e.type === "block.asked" && e.content.to === "scout");
    if (hasScoutAsk && deps.blockTool) {
      try {
        const readRes = (await deps.blockTool(m.id, "read", { selector: '[state="passed"], [state="waiting"]' })) as {
          answer?: Array<{ number?: string; title?: string; state?: string; passed_at?: number; store?: Record<string, unknown> }>;
        } | null;
        if (Array.isArray(readRes?.answer) && readRes.answer.length > 0) {
          const lines = readRes.answer.map((b) => {
            const store = b.store && Object.keys(b.store).length > 0 ? ` store=${JSON.stringify(b.store)}` : "";
            return `- ${b.number ?? "?"} (${b.title ?? "block"}): ${b.state ?? "?"}${store}`;
          });
          blockSnapshot = `\nCurrent strategy blocks (already read from Composer — no need to re-read these):\n${lines.join("\n")}`;
        }
      } catch {
        // Non-fatal: the scout can still call `select`/`read` directly if needed.
      }
    }
    const prompt = [
      `Mission ${m.id} (${m.state}):`,
      "Since you last looked:",
      ...events.map((e) => describeEntry(e.type, e.content)),
      ...(blockSnapshot ? [blockSnapshot] : []),
    ].join("\n");
    const blockTools: ToolSet =
      m.state === "closed" || !deps.blockTool
        ? {}
        : {
            select: {
              description: "List matching blocks in this mission's Composer strategy tree (number, title, type, state).",
              inputSchema: z.object({
                selector: z.string().describe('Block selector, e.g. "*" or \'[number="1.3"]\''),
              }),
              execute: async (input: Record<string, unknown>) => await deps.blockTool!(m.id, "select", input),
            },
            read: {
              description: "Read the fields, properties, store, and trace of matching Composer blocks.",
              inputSchema: z.object({
                selector: z.string().describe('Block selector, e.g. \'[number="1.3"]\''),
              }),
              execute: async (input: Record<string, unknown>) => await deps.blockTool!(m.id, "read", input),
            },
            fill: {
              description:
                'Answer a waiting Composer block. For a go/no-go gate (block.asked), pass selector \'[number="<block>"]\', name "go", and value true (approve) or false (hold off).',
              inputSchema: z.object({
                selector: z.string().describe('Target block selector, e.g. \'[number="1.3"]\''),
                name: z.string().describe('Field to fill — use "go" for a go/no-go gate, or the value connection name'),
                value: z.union([z.boolean(), z.number(), z.string()]).describe("true/false for a go gate, or the requested value"),
              }),
              execute: async (input: Record<string, unknown>) => await deps.blockTool!(m.id, "fill", input),
            },
            set: {
              description: 'Enable or disable matching Composer blocks by setting property "active" to true or false.',
              inputSchema: z.object({
                selector: z.string().describe('Target block selector, e.g. ".exits" or \'[number="1.4"]\''),
                property: z.literal("active"),
                value: z.boolean(),
              }),
              execute: async (input: Record<string, unknown>) => await deps.blockTool!(m.id, "set", input),
            },
          };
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
      steps: 6,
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
      const kind = events.some((e) => e.type === "mission.closed") ? "reflection" : events.some((e) => e.type === "chat") ? "reply" : "analysis";
      append(d, { sector_id: m.sector_id, mission_id: m.id, type: "scout.said", by: SCOUT_BY, cause: String(m.id), content: { kind, text: answer.text } });
      // Advance seenSeq past non-urgent entries from our own turn (e.g. immediate fills from our `fill` call)
      // so `tick()` doesn't double-wake, while NEVER swallowing urgent mid-turn events (`chat`, `mission.closed`, etc.).
      const urgentSeq = rowsOf(
        z.object({ seq: z.number().nullable() }),
        d.query(
          "SELECT MIN(seq) AS seq FROM journal WHERE sector_id = ? AND mission_id = ? AND seq > ? AND type IN ('chat', 'mission.closed', 'kill', 'block.failed', 'block.asked', 'expectation.missed')",
        ).all(m.sector_id, m.id, through),
      )[0]?.seq;
      if (urgentSeq != null) {
        seenSeq.set(m.id, Math.max(through, urgentSeq - 1));
      } else {
        const latestSeq = rowsOf(
          z.object({ seq: z.number().nullable() }),
          d.query("SELECT MAX(seq) AS seq FROM journal WHERE sector_id = ? AND mission_id = ?").all(m.sector_id, m.id),
        )[0]?.seq ?? through;
        seenSeq.set(m.id, Math.max(through, latestSeq));
      }
    }).immediate();
  }

  /** Whether the `agentix: 2` node with this stable id is a `sys.scout.ask` call, read from its deployment's strategy file. */
  function asksGo(d: Database, m: Mission, blockId: unknown): boolean {
    if (typeof blockId !== "string" || m.deployment_id === null) return false;
    const file = rowsOf(z.object({ file: z.string().nullable() }), d.query("SELECT file FROM deployments WHERE id = ?").all(m.deployment_id))[0]?.file;
    if (!file) return false;
    const NodeCheck = z.looseObject({
      id: z.string().optional(),
      kind: z.string().optional(),
      tool: z.string().optional(),
      children: z.array(z.unknown()).optional(),
      then: z.array(z.unknown()).optional(),
      else: z.array(z.unknown()).optional(),
    });
    const find = (node: unknown): z.infer<typeof NodeCheck> | undefined => {
      const parsed = NodeCheck.safeParse(node);
      if (!parsed.success) return undefined;
      if (parsed.data.id === blockId) return parsed.data;
      for (const list of [parsed.data.children, parsed.data.then, parsed.data.else]) {
        if (!list) continue;
        for (const child of list) {
          const found = find(child);
          if (found) return found;
        }
      }
      return undefined;
    };
    const doc = z.looseObject({ tree: z.unknown().optional() }).safeParse(JSON.parse(file));
    if (!doc.success) return false;
    const target = find(doc.data.tree);
    return target?.kind === "call" && typeof target.tool === "string" && target.tool.endsWith(".ask");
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
