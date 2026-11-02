import type { Database } from "bun:sqlite";
import { Agent } from "@mastra/core/agent";
import { z } from "zod";
import { canonicalHash } from "../infrastructure/canonical";
import { OrbPolicy, SectorPolicy, committedOn } from "../trading/door";
import type { MoneyWire } from "../units/money";
import { positionOf } from "../trading/positions";
import type { Bar } from "../reflex/tape";
import type { Model } from "./model";

// The scout: one per sector, with no memory. It gets a brief built from local data and a few
// seconds, and says go or no. It can only ever say no to something the door would allow: the
// door checks everything again after it.

const BRIEF_BARS = 50;
const RECENT = 20;

export type Judgement = { go: boolean; reason: string; brief_hash: string; ms: number };
export type Judge = (db: Database, signal: Signal) => Promise<Judgement>;
export type Signal = {
  key: string;
  sector_id: number;
  orb_id: number;
  deployment_id: number;
  pair: string;
  interval: string;
  qty: MoneyWire;
  bar_t: number;
  tape_hash: string;
  bars: Bar[];
};

const Decision = z.object({
  go: z.boolean().describe("true to start the mission, false to let this signal pass"),
  reason: z.string().min(1).max(500).describe("one or two sentences, in plain words"),
});

const INSTRUCTIONS = `You are the scout for one trading sector. A strategy's probe has fired, and the
sector's limits already allow the trade. You decide in seconds whether to take it.

You get a brief: the recent bars, what is already open on this orb, the room left under each
limit, and the sector's recent record. Say go only if the signal makes sense against that
brief. Say no when the bars look wrong, the sector has been losing on this pair, or something
in the record argues against it. Never invent data that isn't in the brief.`;

/** What the scout sees. Kept under its hash, so a decision can always be traced to its inputs. */
export function buildBrief(db: Database, s: Signal) {
  const orb = db.query("SELECT o.policy, s.policy AS sector_policy FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?").get(s.orb_id) as {
    policy: string;
    sector_policy: string;
  };
  const policy = OrbPolicy.parse(JSON.parse(orb.policy));
  const { thresholds, ...sectorPolicy } = SectorPolicy.parse(JSON.parse(orb.sector_policy));
  const open = (db.query("SELECT id, pair, side, state FROM missions WHERE orb_id = ? AND state != 'closed'").all(s.orb_id) as { id: number; pair: string; side: string; state: string }[]).map(
    (m) => ({ ...m, position: String(positionOf(db, m.id)) })
  );
  const committed = String(committedOn(db, s.orb_id, s.qty.asset));
  const recent = (db.query("SELECT seq, type, at, content FROM journal WHERE sector_id = ? ORDER BY seq DESC LIMIT ?").all(s.sector_id, RECENT) as { seq: number; type: string; at: number; content: string }[])
    .reverse()
    .map((e) => ({ seq: e.seq, type: e.type, at: e.at, ...summary(e.type, JSON.parse(e.content)) }));
  return {
    signal: { deployment_id: s.deployment_id, pair: s.pair, interval: s.interval, bar_t: s.bar_t, qty: s.qty, tape_hash: s.tape_hash },
    bars: s.bars.slice(-BRIEF_BARS),
    open_on_orb: open,
    limits: { orb: policy, sector: { ...sectorPolicy, thresholds: (thresholds ?? []).map((t) => t.id) }, committed_in_asset: committed },
    recent,
  };
}

// The parts of an entry worth a decision. What a thread said word for word stays out: it is the
// one place someone else's text could reach a model.
function summary(type: string, c: any): Record<string, unknown> {
  if (type === "fill") return { mission_id: c.mission_id, pair: c.pair, side: c.side, qty: c.qty, price: c.price, pnl: c.pnl };
  if (type === "fill.not_applied") return { action_id: c.action_id, reason: c.reason };
  if (type === "signal") return { pair: c.pair, bar_t: c.bar_t };
  if (type === "halt" || type === "halt.lifted") return { scope: c.scope, key: c.key };
  if (type === "blocked" || type === "no_go" || type === "refused") return { reason: c.reason };
  if (type === "mission.started" || type === "mission.closed") return { mission_id: c.mission_id };
  return {};
}

export function createScout(model: Model, deadlineMs: number): Judge {
  const agent = new Agent({ id: "scout", name: "Scout", instructions: INSTRUCTIONS, model });
  return async (db, s) => {
    const brief = buildBrief(db, s);
    const brief_hash = canonicalHash(brief);
    db.query("INSERT OR IGNORE INTO briefs (hash, content, created_at) VALUES (?, ?, ?)").run(brief_hash, JSON.stringify(brief), Date.now());
    const started = Date.now();
    const ms = () => Date.now() - started;
    try {
      const r = await agent.generate(JSON.stringify(brief), {
        structuredOutput: { schema: Decision },
        abortSignal: AbortSignal.timeout(deadlineMs),
      });
      // A late answer is a no, even if it arrived: its moment was the deadline.
      if (ms() > deadlineMs) return { go: false, reason: `the scout missed its ${deadlineMs} ms deadline`, brief_hash, ms: ms() };
      const d = Decision.safeParse(r.object);
      if (!d.success) return { go: false, reason: "the scout answered in the wrong shape", brief_hash, ms: ms() };
      return { ...d.data, brief_hash, ms: ms() };
    } catch (error) {
      const late = ms() >= deadlineMs;
      return { go: false, reason: late ? `the scout missed its ${deadlineMs} ms deadline` : `the scout failed: ${(error as Error).message.slice(0, 200)}`, brief_hash, ms: ms() };
    }
  };
}

/** No model: a scout that is on can't judge, so every signal it would judge is a no. */
export const noModel: Judge = async (db, s) => {
  const brief = buildBrief(db, s);
  return { go: false, reason: "no model is set: set AGENTIX_MODEL, or turn the scout off", brief_hash: canonicalHash(brief), ms: 0 };
};
