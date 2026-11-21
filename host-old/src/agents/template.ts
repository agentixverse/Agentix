// The template scout (build plan 7.2b): one per template, whose only memory is that template's
// chats (cause `template:<id>`). It wakes on the owner's words, reads with readTools, writes
// proposals with agentix.propose, and never saves anything itself.
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { rows as rowsOf, singleFlight } from "@agentix/kernel";
import { budgetLeft } from "../reflex/adjustments";
import { append, type By, type Entry } from "../trading/journal";
import type { Runner } from "./runner";
import { proposeTools, readTools } from "./reads";
import type { Tools } from "../infrastructure/tools";
import type { Rooms } from "../infrastructure/rooms";

const SCOUT_BY: By = { kind: "scout" };

const TEMPLATE_INSTRUCTIONS = `You are the scout for one strategy template: its strategy file is being changed before you approve them. Nothing is saved until the owner approves a proposal.

Propose changes through agentix.propose, as an RFC 6902 patch against the template's newest version. If a proposal is refused, read the refusal and try again in the same turn. You have no direct door call: you read only, and you never approve anything.`;

const RecordShape = z.record(z.string(), z.unknown());

function toMessages(entries: Entry[]): { role: "user" | "assistant"; content: string }[] {
  const out: { role: "user" | "assistant"; content: string }[] = [];
  for (const e of entries) {
    const parsed = RecordShape.safeParse(e.content);
    const c = parsed.success ? parsed.data : {};
    if (e.type === "chat") out.push({ role: "user", content: `You wrote: ${String(c.text ?? "")}` });
    else if (e.type === "scout.said") out.push({ role: "assistant", content: String(c.text ?? "") });
  }
  return out;
}

export function createTemplateScout(deps: {
  db: () => Database | null;
  runner?: Runner | null;
  tools?: () => Pick<Tools, "call"> | null;
  rooms?: () => Pick<Rooms, "newest"> | null;
  log: (event: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
}) {
  const flights = singleFlight(deps.log);
  const seenSeq = new Map<number, number>();

  function lastSeen(d: Database, templateId: number): number {
    const cached = seenSeq.get(templateId);
    if (cached !== undefined) return cached;
    const cause = `template:${templateId}`;
    const row = rowsOf(
      z.object({ seq: z.number().nullable() }),
      d.query("SELECT MAX(seq) AS seq FROM journal WHERE cause = ? AND type IN ('scout.said', 'scout.failed')").all(cause)
    )[0];
    const s = (row?.seq ?? 1) - 1;
    seenSeq.set(templateId, s);
    return s;
  }

  function pending(d: Database, templateId: number) {
    const since = lastSeen(d, templateId);
    const cause = `template:${templateId}`;
    const list = rowsOf(
      z.object({ seq: z.number(), sector_id: z.number(), type: z.string(), content: z.string() }),
      d.query("SELECT seq, sector_id, type, content FROM journal WHERE cause = ? AND seq > ? AND type = 'chat' ORDER BY seq").all(cause, since)
    );
    return {
      events: list.map((r) => ({ seq: r.seq, sector_id: r.sector_id, type: r.type, content: RecordShape.parse(JSON.parse(r.content)) as Record<string, unknown> })),
      through: list.length ? list[list.length - 1]!.seq : since,
    };
  }

  function history(d: Database, templateId: number, beforeSeq: number) {
    const cause = `template:${templateId}`;
    const list = rowsOf(
      z.object({ seq: z.number(), sector_id: z.number(), type: z.string(), content: z.string() }),
      d.query("SELECT seq, sector_id, type, content FROM journal WHERE cause = ? AND seq < ? AND type IN ('chat', 'scout.said') ORDER BY seq LIMIT 50").all(cause, beforeSeq)
    );
    return list.map((r) => ({ seq: r.seq, sector_id: r.sector_id, type: r.type, content: RecordShape.parse(JSON.parse(r.content)) })) as Entry[];
  }

  async function turn(templateId: number) {
    const d = deps.db();
    const runner = deps.runner;
    if (!d || !runner) return;
    const { events, through } = pending(d, templateId);
    if (!events.length) {
      if (through > lastSeen(d, templateId)) seenSeq.set(templateId, through);
      return;
    }
    const sectorId = events[0]!.sector_id;
    if (budgetLeft(d, "scout", sectorId) <= 0) return;
    const prompt = events.map((e) => `You wrote: ${String(e.content.text ?? "")}`).join("\n");
    const hist = toMessages(history(d, templateId, events[0]!.seq));
    const answer = await runner.run({
      role: "scout",
      sectorId,
      instructions: TEMPLATE_INSTRUCTIONS,
      messages: [...hist, { role: "user", content: prompt }],
      tools: {
        ...readTools({ db: () => d, tools: () => deps.tools?.() ?? null, rooms: () => deps.rooms?.() ?? null }, { by: SCOUT_BY, sectorId, orbId: null }),
        ...proposeTools({ db: () => d, tools: () => deps.tools?.() ?? null, rooms: () => deps.rooms?.() ?? null }, { by: SCOUT_BY, sectorId, orbId: null }),
      },
      steps: 2,
    });
    d.transaction(() => {
      const now = deps.now ? deps.now() : Date.now();
      if (!answer || "reason" in answer) {
        if (answer) {
          append(d, { sector_id: sectorId, mission_id: null, type: "scout.failed", by: SCOUT_BY, cause: `template:${templateId}`, content: { reason: answer.reason, through_seq: through } });
          seenSeq.set(templateId, through);
        }
        return;
      }
      if (answer.toolCalls?.length) {
        for (const call of answer.toolCalls) {
          append(d, { sector_id: sectorId, mission_id: null, type: "scout.answered", by: SCOUT_BY, cause: `template:${templateId}`, content: { tool: call.toolName, input: (call as { input?: unknown }).input ?? null, changed: [], refused: [] } });
        }
      }
      append(d, { sector_id: sectorId, mission_id: null, type: "scout.said", by: SCOUT_BY, cause: `template:${templateId}`, content: { kind: "reply", text: answer.text } });
      seenSeq.set(templateId, through);
      void now;
    }).immediate();
  }

  return {
    tick() {
      const d = deps.db();
      if (!d) return;
      const ids = rowsOf(z.object({ id: z.number() }), d.query("SELECT id FROM templates ORDER BY id").all());
      for (const { id } of ids) flights.run(`template:${id}`, () => turn(id));
    },
    available: () => deps.runner?.available() ?? false,
    drain: () => flights.drain(),
  };
}
