// Check-ins you schedule (build plan 9.5; agents.mdx, "Once the mission is live"): one
// row per mission, and on each host recheck the due ones write `checkin.due`, which wakes
// the scout the way a chat does (scout.ts listens for it). A closed mission's row is
// deleted and nothing more is written: the journal refuses new entries on closed missions.
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { rows } from "@agentix/kernel";
import { append, type By } from "../trading/journal";
import { getMission } from "../trading/positions";
import { Refusal } from "../tradespace/errors";

const HOST: By = { kind: "host" };
export const MIN_EVERY_MS = 60_000;
// A host down across several intervals writes at most this many dues on one tick, then
// jumps to the next slot after now: the scout wakes once per due, and a long gap is not
// replayed as a flood (plan Q3).
const MAX_CATCHUP = 8;

const Checkin = z.object({ mission_id: z.number(), every_ms: z.number(), next_at: z.number() });

/** Starts (or replaces) a mission's check-in: the first due is one interval from `now`. */
export function setCheckin(db: Database, missionId: number, everyMs: number, now = Date.now()): { mission_id: number; every_ms: number; next_at: number } {
  if (!Number.isInteger(everyMs) || everyMs < MIN_EVERY_MS) throw new Refusal(400, `every_ms must be at least ${MIN_EVERY_MS}`);
  const m = getMission(db, missionId);
  if (!m) throw new Refusal(404, `no mission ${missionId}`);
  if (m.state === "closed") throw new Refusal(409, `mission ${missionId} is closed: check-ins end when it closes`);
  const nextAt = now + everyMs;
  db.query("INSERT INTO mission_checkins (mission_id, every_ms, next_at) VALUES (?, ?, ?) ON CONFLICT (mission_id) DO UPDATE SET every_ms = excluded.every_ms, next_at = excluded.next_at").run(missionId, everyMs, nextAt);
  return { mission_id: missionId, every_ms: everyMs, next_at: nextAt };
}

/** Stops a mission's check-in. A due already written stays in the journal. */
export function stopCheckin(db: Database, missionId: number): { ok: true } {
  if (!getMission(db, missionId)) throw new Refusal(404, `no mission ${missionId}`);
  db.query("DELETE FROM mission_checkins WHERE mission_id = ?").run(missionId);
  return { ok: true };
}

/** One pass of the host clock: every due check-in writes its `checkin.due`, in order. */
export function tickCheckins(db: Database, now = Date.now()): void {
  const due = rows(Checkin, db.query("SELECT * FROM mission_checkins WHERE next_at <= ? ORDER BY mission_id").all(now));
  for (const c of due) {
    const m = getMission(db, c.mission_id);
    if (!m) {
      db.query("DELETE FROM mission_checkins WHERE mission_id = ?").run(c.mission_id);
      continue;
    }
    if (m.state === "closed") {
      db.query("DELETE FROM mission_checkins WHERE mission_id = ?").run(c.mission_id);
      continue;
    }
    let nextAt = c.next_at;
    let written = 0;
    db.transaction(() => {
      while (nextAt <= now && written < MAX_CATCHUP) {
        append(db, { sector_id: m.sector_id, mission_id: m.id, type: "checkin.due", by: HOST, content: { every_ms: c.every_ms } });
        nextAt += c.every_ms;
        written++;
      }
      // Still behind after the cap: skip, unwritten, to the next slot after now.
      while (nextAt <= now) nextAt += c.every_ms;
      db.query("UPDATE mission_checkins SET next_at = ? WHERE mission_id = ?").run(nextAt, c.mission_id);
    }).immediate();
  }
}

// ── A block asking you (agent-channel rule 10): the answer, and the deadline as a no ──

export type DeliverFill = (missionId: number, name: "fill", input: { selector: string; name: string; value: unknown }) => Promise<unknown>;
export type Answer = "yes" | "no";
const USER: By = { kind: "user" };

const AskedRow = z.object({ seq: z.number(), mission_id: z.number(), content: z.string() });
const Asked = z.object({ block: z.string().optional(), to: z.string().optional(), deadline: z.number().optional() });

type UserAsk = { seq: number; deadline: number };

function latestUserAsk(db: Database, missionId: number, block: string): UserAsk | null {
  const found = rows(AskedRow, db.query("SELECT seq, mission_id, content FROM journal WHERE mission_id = ? AND type = 'block.asked' ORDER BY seq DESC").all(missionId));
  for (const r of found) {
    const c = Asked.safeParse(JSON.parse(r.content));
    if (!c.success) continue;
    if (c.data.to === "user" && c.data.block === block && typeof c.data.deadline === "number") return { seq: r.seq, deadline: c.data.deadline };
  }
  return null;
}

function answeredAfter(db: Database, missionId: number, block: string, seq: number): boolean {
  const found = rows(AskedRow, db.query("SELECT seq, mission_id, content FROM journal WHERE mission_id = ? AND type = 'user.answered' AND seq > ? ORDER BY seq").all(missionId, seq));
  return found.some((r) => Asked.safeParse(JSON.parse(r.content)).data?.block === block);
}

/** Records your answer to a block's question and delivers it as a fill of `go`. Past the
 * deadline the answer is recorded as a no and nothing is delivered (`late`, the route 409s).
 *
 * The answer is delivered before it is journaled, so a failed delivery leaves the question
 * unanswered and the retry answers the same question (never twice, never lost). */
export async function answerUserQuestion(db: Database, missionId: number, block: string, answer: Answer, opts: { deliver: DeliverFill; now?: number }): Promise<{ seq: number; late: boolean }> {
  const mission = getMission(db, missionId);
  if (!mission) throw new Refusal(404, `no mission ${missionId}`);
  if (mission.state === "closed") throw new Refusal(409, `mission ${missionId} is closed`);
  const ask = latestUserAsk(db, missionId, block);
  if (!ask) throw new Refusal(404, `no block ${block} asked you on mission ${missionId}`);
  if (answeredAfter(db, missionId, block, ask.seq)) throw new Refusal(409, `block ${block} was already answered`);
  if ((opts.now ?? Date.now()) >= ask.deadline) {
    const seq = append(db, { sector_id: mission.sector_id, mission_id: missionId, type: "user.answered", by: USER, content: { block, answer: "no" } });
    return { seq, late: true };
  }
  await opts.deliver(missionId, "fill", { selector: `[number="${block}"]`, name: "go", value: answer === "yes" });
  // Re-check inside the append transaction: an answer landing between the delivery and the journal
  // must not double-record the question.
  const seq = db.transaction(() => {
    if (answeredAfter(db, missionId, block, ask.seq)) throw new Refusal(409, `block ${block} was already answered`);
    return append(db, { sector_id: mission.sector_id, mission_id: missionId, type: "user.answered", by: USER, content: { block, answer } });
  }).immediate();
  return { seq, late: false };
}

/** One pass of the host clock: every unanswered question to you whose deadline has passed
 * is recorded as your no. Closed missions are left alone (the journal would refuse anyway), and
 * rows of a block.asked on no mission (which the Zod asked-row schema below rejects) never
 * enter the pass: the query skips them, so they can never crash it either. */
export function expireUserAnswers(db: Database, now = Date.now()): number {
  const found = rows(AskedRow, db.query("SELECT seq, mission_id, content FROM journal WHERE type = 'block.asked' AND mission_id IS NOT NULL AND mission_id IN (SELECT id FROM missions WHERE state != 'closed') ORDER BY seq").all());
  const latest = new Map<string, UserAsk & { missionId: number; block: string }>();
  for (const r of found) {
    const parsed = Asked.safeParse(JSON.parse(r.content));
    if (!parsed.success) continue;
    const c = parsed.data;
    if (c.to !== "user" || typeof c.block !== "string" || typeof c.deadline !== "number") continue;
    latest.set(`${r.mission_id}|${c.block}`, { seq: r.seq, deadline: c.deadline, missionId: r.mission_id, block: c.block });
  }
  let written = 0;
  for (const ask of latest.values()) {
    if (ask.deadline > now) continue;
    const mission = getMission(db, ask.missionId);
    if (!mission || mission.state === "closed") continue;
    if (answeredAfter(db, ask.missionId, ask.block, ask.seq)) continue;
    append(db, { sector_id: mission.sector_id, mission_id: ask.missionId, type: "user.answered", by: USER, content: { block: ask.block, answer: "no" } });
    written++;
  }
  return written;
}
