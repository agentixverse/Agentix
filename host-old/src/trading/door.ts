import type { Database } from "bun:sqlite";
import { z } from "zod";
import { AssetId, isOneOf, type MoneyWire, move, newActionId } from "@agentix/kernel";
import { MISSION_CLOSABLE, missionMachine } from "../lifecycle/machines";
import { Manifest } from "../threads/manifest";
import { append, type By } from "./journal";
import { type Act, killsOver, levelOf, missionTarget, orbTarget, refusal, type Target } from "./kills";
import { actionsOf, closableOf, filledOf, getMission, isInFlight, positionOf, type Action, type Mission, type Side } from "./positions";

// The only place an action is created. It checks and creates in one transaction, so two
// requests can't both spend the same room. Everything is rebuilt from the database; nothing a
// caller says about scope is believed.

export class Refused extends Error {
  constructor(
    readonly step: "scope" | "mission" | "kind" | "kill" | "policy",
    message: string
  ) {
    super(message);
  }
}

// A limit always names its asset.
const Limit = z.strictObject({ asset: AssetId, amount: z.string().regex(/^\d+$/) });
export const OrbPolicy = z.strictObject({
  pairs: z.array(z.string().min(1)).optional(),
  max_per_trade: Limit.optional(),
  max_position: Limit.optional(),
});
export const SectorPolicy = z.strictObject({
  max_open_missions: z.number().int().min(0).optional(),
  // Enforced by the reflex, on every beat. `code` runs in its own sandbox. The effect is the
  // level of the kill a breach raises.
  thresholds: z.array(z.strictObject({ id: z.string().min(1), code: z.string().min(1), effect: z.enum(["reduce", "flatten"]) })).optional(),
});

type OrbRow = { id: number; sector_id: number; state: string; policy: string };

export function requireOrb(db: Database, orbId: number): OrbRow & { sector_state: string; sector_policy: string } {
  const orb = db
    .query(
      `SELECT o.id, o.sector_id, o.state, o.policy, s.state AS sector_state, s.policy AS sector_policy
       FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?`
    )
    .get(orbId) as (OrbRow & { sector_state: string; sector_policy: string }) | null;
  if (!orb) throw new Refused("scope", `no orb ${orbId}`);
  if (orb.state !== "connected") throw new Refused("scope", `orb ${orbId} is ${orb.state}, so it can't act`);
  if (orb.sector_state !== "active") throw new Refused("scope", `sector ${orb.sector_id} is archived`);
  return orb;
}

/** The attached thread on this orb that declared this kind. It is config, never the asker's choice. */
export function threadFor(db: Database, orbId: number, kind: string): { id: number; release_hash: string; name: string } {
  const rows = db
    .query(
      `SELECT t.id, t.release_hash, t.name, r.manifest FROM threads t
       JOIN thread_registry r ON r.hash = t.release_hash WHERE t.orb_id = ? AND t.state = 'attached'`
    )
    .all(orbId) as { id: number; release_hash: string; name: string; manifest: string }[];
  const declaring = rows.filter((r) => {
    const actions = Manifest.parse(JSON.parse(r.manifest)).contributes?.actions;
    return Array.isArray(actions) && actions.includes(kind);
  });
  if (!declaring.length) throw new Refused("kind", `no thread on orb ${orbId} declares ${kind}`);
  if (declaring.length > 1) throw new Refused("kind", `more than one thread on orb ${orbId} declares ${kind}`);
  const { manifest: _, ...thread } = declaring[0]!;
  return thread;
}

/** The door's one question to the kill switch: may this go, under every kill over it? Returns the level that stands. */
function requireAllowed(db: Database, act: Act, target: Target, by: By["kind"]) {
  const kills = killsOver(db, target);
  const level = levelOf(kills);
  const why = refusal(level, act, by);
  if (why) throw new Refused("kill", `${why}: ${kills.map((k) => k.why).join("; ")}`);
  return level;
}

/**
 * Positions in this asset plus what entries still out could add. An `unknown` entry counts: it
 * may have happened. A position is in its entry's asset, so others never add in.
 */
export function committedOn(db: Database, orbId: number, asset: string): bigint {
  let n = 0n;
  const missions = db.query("SELECT id FROM missions WHERE orb_id = ? AND state != 'closed'").all(orbId) as { id: number }[];
  for (const { id } of missions) {
    const entry = actionsOf(db, id).find((a) => a.effect === "open");
    if (!entry || entry.qty_asset !== asset) continue;
    n += positionOf(db, id);
    if (isInFlight(entry)) n += BigInt(entry.qty_amount) - filledOf(db, entry.id);
  }
  return n;
}

// Every layer must pass. A crash in here counts as a refusal.
function checkPolicy(db: Database, orb: ReturnType<typeof requireOrb>, pair: string, qty: MoneyWire, newMission: boolean) {
  let orbPolicy: z.infer<typeof OrbPolicy>;
  let sectorPolicy: z.infer<typeof SectorPolicy>;
  try {
    orbPolicy = OrbPolicy.parse(JSON.parse(orb.policy));
    sectorPolicy = SectorPolicy.parse(JSON.parse(orb.sector_policy));
  } catch (error) {
    throw new Refused("policy", `the policy can't be read: ${(error as Error).message}`);
  }
  if (orbPolicy.pairs && !orbPolicy.pairs.includes(pair)) throw new Refused("policy", `${pair} isn't allowed on this orb`);
  const amount = BigInt(qty.amount);
  // A limit the door can't measure this trade against refuses it, the way a crash does. It is
  // never skipped: that let a 100 USDC limit wave through a 5 ETH trade.
  const measurable = (limit: { asset: string }, name: string) => {
    if (limit.asset !== qty.asset) {
      throw new Refused("policy", `the ${name} limit is in ${limit.asset} and this trade is in ${qty.asset}, so the door can't measure it`);
    }
  };
  const perTrade = orbPolicy.max_per_trade;
  if (perTrade) {
    measurable(perTrade, "per-trade");
    if (amount > BigInt(perTrade.amount)) throw new Refused("policy", `${qty.amount} ${qty.asset} is over the limit of ${perTrade.amount} per trade`);
  }
  const maxPos = orbPolicy.max_position;
  if (maxPos) {
    measurable(maxPos, "position");
    const committed = committedOn(db, orb.id, qty.asset);
    if (committed + amount > BigInt(maxPos.amount)) {
      throw new Refused("policy", `${committed + amount} ${qty.asset} would pass the limit of ${maxPos.amount}`);
    }
  }
  if (newMission && sectorPolicy.max_open_missions !== undefined) {
    const { n } = db
      .query("SELECT COUNT(*) AS n FROM missions WHERE sector_id = ? AND state != 'closed'")
      .get(orb.sector_id) as { n: number };
    if (n >= sectorPolicy.max_open_missions) throw new Refused("policy", `the sector is at its limit of ${sectorPolicy.max_open_missions} open missions`);
  }
}

export type StartMission = { orb_id: number; pair: string; side: Side; qty: MoneyWire; started_by: By["kind"]; command_id: string; command_hash: string };

/** The pre-check and start_mission's guard: the same question, creating nothing. */
export function checkStart(db: Database, c: Pick<StartMission, "orb_id" | "pair" | "qty">) {
  const orb = requireOrb(db, c.orb_id);
  threadFor(db, c.orb_id, "trade");
  const busy = db.query("SELECT id FROM missions WHERE orb_id = ? AND pair = ? AND state != 'closed'").get(c.orb_id, c.pair);
  if (busy) throw new Refused("mission", `${c.pair} is busy on orb ${c.orb_id}`);
  requireAllowed(db, "start", orbTarget(db, orb.sector_id, orb.id), "user");
  checkPolicy(db, orb, c.pair, c.qty, true);
  return orb;
}

function mint(db: Database, a: Omit<Action, "id" | "state" | "mismatches" | "reason" | "created_at">): Action {
  const id = newActionId();
  db.query(
    `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, target_id, pair, side,
       qty_amount, qty_asset, qty_decimals, trigger_price, state, started_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?)`
  ).run(
    id, a.sector_id, a.orb_id, a.mission_id, a.thread_id, a.kind, a.effect, a.target_id, a.pair, a.side,
    a.qty_amount, a.qty_asset, a.qty_decimals, a.trigger_price, a.started_by, Date.now()
  );
  return db.query("SELECT * FROM actions WHERE id = ?").get(id) as Action;
}

function requireOpen(db: Database, missionId: number): Mission {
  const m = getMission(db, missionId);
  if (!m) throw new Refused("mission", `no mission ${missionId}`);
  if (m.state === "closed") throw new Refused("mission", `mission ${missionId} is closed`);
  return m;
}

const opposite = (s: Side): Side => (s === "buy" ? "sell" : "buy");
const entryOf = (db: Database, m: Mission) => actionsOf(db, m.id).find((a) => a.effect === "open");
const activeStop = (db: Database, m: Mission) => actionsOf(db, m.id).find((a) => a.effect === "stop" && isInFlight(a));

/** The entry. Checks everything again: the answer the pre-check gave may be stale. */
export function admitEntry(db: Database, missionId: number, qty: MoneyWire, by: By): Action {
  const m = requireOpen(db, missionId);
  db.query("UPDATE missions SET entry_tried = 1 WHERE id = ?").run(m.id);
  if (m.state !== "opening") throw new Refused("mission", `mission ${m.id} is ${m.state}, so it can't enter`);
  const orb = requireOrb(db, m.orb_id);
  requireAllowed(db, "start", missionTarget(db, m), by.kind);
  checkPolicy(db, orb, m.pair, qty, false);
  return mint(db, {
    sector_id: m.sector_id, orb_id: m.orb_id, mission_id: m.id, thread_id: m.thread_id, kind: "trade", effect: "open",
    target_id: null, pair: m.pair, side: m.side, qty_amount: qty.amount, qty_asset: qty.asset, qty_decimals: qty.decimals,
    trigger_price: null, started_by: by.kind,
  });
}

/**
 * Closes pass `reduce` and risk limits, but only as far as what is left: the position minus closes
 * in flight, so two closes can't flip it short. A resting stop is cancelled first, or both
 * would fire. Returns what to send; null means there's nothing to do until something settles.
 */
export function admitClose(db: Database, missionId: number, by: By, partial?: bigint): Action | null {
  const m = requireOpen(db, missionId);
  const orb = db.query("SELECT state FROM orbs WHERE id = ?").get(m.orb_id) as { state: string };
  if (orb.state === "archived") throw new Refused("scope", `orb ${m.orb_id} is archived`);
  // Under flatten a part close closes the whole: everything in scope is being closed anyway.
  const level = requireAllowed(db, partial === undefined ? "close" : "close_part", missionTarget(db, m), by.kind);
  if (level === "flatten") partial = undefined;

  const stop = activeStop(db, m);
  if (partial !== undefined) {
    if (m.state !== "live") throw new Refused("mission", `mission ${m.id} is ${m.state}, so it can't reduce`);
    if (stop) throw new Refused("mission", "a stop is resting; close the whole position or cancel it first");
    const closable = closableOf(db, m.id);
    if (partial <= 0n || partial > closable) throw new Refused("policy", `only ${closable} is left to close`);
    return mintClose(db, m, partial, by);
  }

  if (isOneOf(MISSION_CLOSABLE, m.state)) move(db, missionMachine, "missions", m.id, m.state, "closing");

  if (stop) {
    const asked = actionsOf(db, m.id).some((a) => a.effect === "cancel" && a.target_id === stop.id && a.state !== "failed");
    if (asked) return null;
    return mint(db, {
      sector_id: m.sector_id, orb_id: m.orb_id, mission_id: m.id, thread_id: m.thread_id, kind: "cancel", effect: "cancel",
      target_id: stop.id, pair: null, side: null, qty_amount: "0", qty_asset: "none", qty_decimals: 0, trigger_price: null, started_by: by.kind,
    });
  }
  const closable = closableOf(db, m.id);
  return closable > 0n ? mintClose(db, m, closable, by) : null;
}

function mintClose(db: Database, m: Mission, qty: bigint, by: By): Action {
  const entry = entryOf(db, m)!;
  return mint(db, {
    sector_id: m.sector_id, orb_id: m.orb_id, mission_id: m.id, thread_id: m.thread_id, kind: "trade", effect: "close",
    target_id: null, pair: m.pair, side: opposite(m.side), qty_amount: String(qty), qty_asset: entry.qty_asset,
    qty_decimals: entry.qty_decimals, trigger_price: null, started_by: by.kind,
  });
}

/** A stop that rests at the venue, so it holds while Agentix is offline. */
export function admitStop(db: Database, missionId: number, triggerPrice: string, by: By): Action {
  const m = requireOpen(db, missionId);
  if (m.state !== "live") throw new Refused("mission", `mission ${m.id} is ${m.state}, so it can't arm a stop`);
  requireOrb(db, m.orb_id);
  requireAllowed(db, "arm_stop", missionTarget(db, m), by.kind);
  if (activeStop(db, m)) throw new Refused("mission", "a stop is already resting");
  const pos = positionOf(db, m.id);
  if (closableOf(db, m.id) !== pos || pos <= 0n) throw new Refused("mission", "a close is in flight");
  const entry = entryOf(db, m)!;
  return mint(db, {
    sector_id: m.sector_id, orb_id: m.orb_id, mission_id: m.id, thread_id: m.thread_id, kind: "trade", effect: "stop",
    target_id: null, pair: m.pair, side: opposite(m.side), qty_amount: String(pos), qty_asset: entry.qty_asset,
    qty_decimals: entry.qty_decimals, trigger_price: triggerPrice, started_by: by.kind,
  });
}

export function journalRefusal(db: Database, sectorId: number, missionId: number | null, effect: string, r: Refused, by: By) {
  append(db, { sector_id: sectorId, type: "refused", by, cause: missionId === null ? null : String(missionId), content: { mission_id: missionId, effect, step: r.step, reason: r.message } });
}
