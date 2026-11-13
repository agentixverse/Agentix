import type { Database } from "bun:sqlite";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { move, row as rowOf, singleFlight } from "@agentix/kernel";
import { managerMachine } from "../lifecycle/machines";
import { Refused } from "../trading/door";
import { append, type By, KillEntry } from "../trading/journal";
import { covers, missionTarget } from "../trading/kills";
import { getMission, type Mission } from "../trading/positions";
import type { Trading } from "../trading/trading";
import { Refusal } from "../tradespace/errors";
import type { Tools } from "../infrastructure/tools";
import type { Sandboxes } from "../sandbox/sandboxes";
import { readTools } from "./reads";
import type { Runner } from "./runner";

// A manager per mission. It sleeps until something happens to its mission, then reads what
// happened since it last looked, all at once, and answers. The journal is the truth and the
// queue: `seen_seq` is how far it has read, so a crash re-delivers what it hadn't finished.
// Its conversation lives in Mastra's memory, keyed by ids, never names. It acts only through
// the door, as `manager`, so it can't do anything policy wouldn't let you do.

const MANAGER: By = { kind: "manager" };
// What a manager listens to (docs/concepts/agents.mdx#what-an-agent-is).
const LISTENS = ["fill", "fill.not_applied", "refused", "kill", "kill.lifted", "chat", "mission.closed"] as const;

const INSTRUCTIONS = `You manage one trading mission: one position on one orb. You wake when
something happens to it, or when its owner writes to you.

Say briefly what happened and whether anything needs attention. Answer questions plainly, using
only what is in front of you. You may close the mission, or part of it, or arm a stop, with your
tools. Do that only when the owner asks, or when the mission is plainly at risk, and say why.
The door checks every action against policy and may refuse it; if it does, say so. Exits are
the strategy's job, so don't close just because the price moved.`;

type Row = { id: number; sector_id: number; state: "asleep" | "thinking" | "ended"; seen_seq: number };
type Event = { seq: number; type: string; content: any };

/** What each kill covered, since its lifting doesn't say. */
const seenKills = (d: Database, sectorId: number) => {
  const raised = d.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'kill'").all(sectorId) as { content: string }[];
  return new Map(raised.map((r) => {
    const k = KillEntry.parse(JSON.parse(r.content));
    return [k.id, k.scope] as const;
  }));
};

export function createManagers(deps: {
  db: () => Database | null;
  runner: Runner;
  sandboxes: Pick<Sandboxes, "statementOf">;
  /** `call`, which an agent reads through (build plan 6.2d). */
  tools: () => Pick<Tools, "call"> | null;
  trading: Pick<Trading, "close" | "armStop" | "view">;
  log: (event: string, detail?: Record<string, unknown>) => void;
}) {
  const flights = singleFlight(deps.log);

  const db = () => {
    const d = deps.db();
    if (!d) throw new Error("the database is closed");
    return d;
  };

  // A manager starts reading where its mission started, so it never wakes on older news. A
  // mission that closed before its manager was made gets one that has ended, so it can still
  // answer you, with nothing to catch up on.
  function enlist(d: Database) {
    d.query(
      `INSERT OR IGNORE INTO managers (id, sector_id, state, seen_seq, created_at)
       SELECT m.id, m.sector_id,
              CASE WHEN m.state = 'closed' THEN 'ended' ELSE 'asleep' END,
              CASE WHEN m.state = 'closed'
                THEN COALESCE((SELECT MAX(j.seq) FROM journal j WHERE j.sector_id = m.sector_id), 0)
                ELSE COALESCE((SELECT j.seq FROM journal j WHERE j.sector_id = m.sector_id AND j.type = 'mission.started'
                               AND json_extract(j.content, '$.mission_id') = m.id), 0)
              END, ?
       FROM missions m WHERE NOT EXISTS (SELECT 1 FROM managers x WHERE x.id = m.id)`
    ).run(Date.now());
  }

  /** What happened to this mission since its manager last looked. Once ended, only your chat. */
  function pending(d: Database, row: Row, m: Mission): { events: Event[]; through: number } {
    const rows = d
      .query(`SELECT seq, type, content FROM journal WHERE sector_id = ? AND seq > ? AND type IN (${LISTENS.map(() => "?").join(", ")}) ORDER BY seq`)
      .all(row.sector_id, row.seen_seq, ...LISTENS) as { seq: number; type: string; content: string }[];
    const events: Event[] = [];
    for (const r of rows) {
      const c = JSON.parse(r.content);
      const mine =
        r.type === "kill"
          ? covers(c.scope, missionTarget(d, m))
          : r.type === "kill.lifted"
            ? seenKills(d, row.sector_id).get(c.id) !== undefined && covers(seenKills(d, row.sector_id).get(c.id)!, missionTarget(d, m))
          : r.type === "fill.not_applied"
            ? (d.query("SELECT mission_id FROM actions WHERE id = ?").get(c.action_id) as { mission_id: number | null } | null)?.mission_id === m.id
            : c.mission_id === m.id;
      if (!mine) continue;
      if (row.state === "ended" && r.type !== "chat") continue;
      events.push({ seq: r.seq, type: r.type, content: c });
    }
    return { events, through: rows.length ? rows[rows.length - 1]!.seq : row.seen_seq };
  }

  // What a thread said word for word stays out of its wake-up: it reads that for itself, marked as evidence.
  const describe = (e: Event) => {
    const c = e.content;
    if (e.type === "chat") return `The owner wrote: ${c.text}`;
    if (e.type === "fill") return `Fill: ${c.qty.amount} ${c.qty.asset} at ${c.price}, on ${JSON.stringify(c.trade ?? { side: c.side })}${c.pnl ? `, realized ${c.pnl.amount} ${c.pnl.asset}` : ""}.`;
    if (e.type === "fill.not_applied") return `A report about action ${c.action_id} wasn't applied: ${c.reason}.`;
    if (e.type === "refused") return `The door refused a ${c.effect}: ${c.reason}.`;
    if (e.type === "kill") return `A ${c.level} kill now covers this mission: ${c.why}.`;
    if (e.type === "kill.lifted") return `A kill over this mission was lifted: ${c.why}.`;
    if (e.type === "mission.closed") return "The mission is closed: its position is flat and nothing is in flight.";
    return e.type;
  };

  function toolsFor(missionId: number) {
    const result = async (work: () => Promise<unknown>) => {
      try {
        await work();
        return { ok: true, mission: deps.trading.view(getMission(db(), missionId)!) };
      } catch (error) {
        if (error instanceof Refused || error instanceof Refusal) return { ok: false, refused: error.message };
        throw error;
      }
    };
    return {
      close_mission: createTool({
        id: "close_mission",
        description: "Close this mission through the door: all of it, or `qty` of it in whole units of the entry's asset.",
        inputSchema: z.object({ qty: z.string().regex(/^[1-9]\d*$/).optional() }),
        execute: async ({ qty }) => result(() => deps.trading.close(missionId, qty, MANAGER)),
      }),
      arm_stop: createTool({
        id: "arm_stop",
        description: "Arm a stop that rests at the venue, for the whole position, at a trigger price.",
        inputSchema: z.object({ trigger_price: z.string().regex(/^\d+(\.\d+)?$/) }),
        execute: async ({ trigger_price }) => result(() => deps.trading.armStop(missionId, trigger_price, MANAGER)),
      }),
    };
  }

  async function wake(missionId: number) {
    const d = db();
    const row = d.query("SELECT * FROM managers WHERE id = ?").get(missionId) as Row;
    const m = getMission(d, missionId)!;
    const { events, through } = pending(d, row, m);
    if (!events.length) {
      if (through > row.seen_seq) d.query("UPDATE managers SET seen_seq = ? WHERE id = ?").run(through, missionId);
      return;
    }
    // An ended manager still answers you, but nothing about it moves: its mission is over.
    const ended = row.state === "ended";
    if (!ended) d.transaction(() => move(d, managerMachine, "managers", missionId, row.state, "thinking")).immediate();

    const view = deps.trading.view(m);
    const message = [`Mission ${m.id}, now: ${JSON.stringify(view)}`, "Since you last looked:", ...events.map(describe)].join("\n");
    const answer = await deps.runner.run({
      role: "manager",
      sectorId: m.sector_id,
      instructions: INSTRUCTIONS,
      conversation: `mission-${m.id}`,
      message,
      // A closed mission can't act: the door would refuse it anyway, so it isn't offered.
      tools: { ...(m.state === "closed" ? {} : toolsFor(m.id)), ...readTools(deps, { by: { kind: "manager", id: String(m.id) }, sectorId: m.sector_id, orbId: m.orb_id }) },
      steps: 4,
    });

    d.transaction(() => {
      // Past its budget or with the model down, it keeps its place and looks again. An outage is said once, not on every try.
      if (!answer || "reason" in answer) {
        const last = rowOf(z.object({ type: z.string() }), d.query("SELECT type FROM journal WHERE sector_id = ? AND cause = ? AND type IN ('manager.said', 'manager.failed') ORDER BY seq DESC LIMIT 1").get(m.sector_id, String(m.id)));
        if (answer && last?.type !== "manager.failed") append(d, { sector_id: m.sector_id, type: "manager.failed", by: MANAGER, cause: String(m.id), content: { mission_id: m.id, reason: answer.reason, through_seq: through } });
        if (!ended) move(d, managerMachine, "managers", m.id, "thinking", "asleep");
        return;
      }
      append(d, { sector_id: m.sector_id, type: "manager.said", by: MANAGER, cause: String(m.id), content: { mission_id: m.id, text: answer.text, through_seq: through } });
      d.query("UPDATE managers SET seen_seq = ? WHERE id = ?").run(through, m.id);
      if (ended) return;
      move(d, managerMachine, "managers", m.id, "thinking", "asleep");
      if (getMission(d, m.id)!.state === "closed") move(d, managerMachine, "managers", m.id, "asleep", "ended");
    }).immediate();
  }

  function tick() {
    const d = deps.db();
    if (!d || !deps.runner.available()) return;
    enlist(d);
    // Ended managers stay listed, so they can still answer you. They can't act.
    const rows = d
      .query(`SELECT id FROM managers m WHERE EXISTS (SELECT 1 FROM journal j WHERE j.sector_id = m.sector_id AND j.seq > m.seen_seq AND j.type IN (${LISTENS.map(() => "?").join(", ")}))`)
      .all(...LISTENS) as { id: number }[];
    for (const { id } of rows) {
      flights.run(`manager:${id}`, async () => {
        const seenBy = () => rowOf(z.object({ seen_seq: z.number() }), d.query("SELECT seen_seq FROM managers WHERE id = ?").get(id))?.seen_seq ?? 0;
        const before = seenBy();
        await wake(id);
        // What arrived while it was thinking has no message left to wake it. If it made no
        // progress, the next recheck tries again.
        if (seenBy() > before) queueMicrotask(tick);
      });
    }
  }

  return {
    available: () => deps.runner.available(),

    /** A manager that was thinking when the host died starts over from its last seen seq. */
    recover(d: Database) {
      for (const { id } of d.query("SELECT id FROM managers WHERE state = 'thinking'").all() as { id: number }[]) {
        move(d, managerMachine, "managers", id, "thinking", "asleep");
      }
    },

    tick,

    /** You write to a mission's manager. It is a journal entry, so it can't be lost. */
    chat(missionId: number, text: string) {
      const d = db();
      if (!deps.runner.available()) throw new Refusal(409, "no model is set, so no manager can answer: set AGENTIX_MODEL");
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      return d.transaction(() => {
        append(d, { sector_id: m.sector_id, type: "chat", by: { kind: "user" }, cause: String(m.id), content: { mission_id: m.id, text } });
        return (d.query("SELECT MAX(seq) AS seq FROM journal WHERE sector_id = ?").get(m.sector_id) as { seq: number }).seq;
      }).immediate();
    },

    /** The conversation, from the journal: what you wrote and what the manager said. */
    conversation(missionId: number) {
      const d = db();
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      const manager = d.query("SELECT state, seen_seq FROM managers WHERE id = ?").get(missionId) as { state: string; seen_seq: number } | null;
      const rows = d
        .query("SELECT seq, type, at, content FROM journal WHERE sector_id = ? AND type IN ('chat', 'manager.said', 'manager.failed') AND cause = ? ORDER BY seq")
        .all(m.sector_id, String(m.id)) as { seq: number; type: string; at: number; content: string }[];
      return { manager, messages: rows.map((r) => ({ seq: r.seq, type: r.type, at: r.at, ...JSON.parse(r.content) })) };
    },

    drain: () => flights.drain(),
  };
}
export type Managers = ReturnType<typeof createManagers>;
