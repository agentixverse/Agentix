import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Amounts, AssetId, isOneOf, Money, MoneyWire, move, newActionId, row, rows } from "@agentix/kernel";
import { MISSION_CLOSABLE, missionMachine } from "../lifecycle/machines";
import { parseStored } from "../threads/manifest";
import { venueScope } from "../threads/paper";
import { byHash } from "../threads/releases";
import { append, type By } from "./journal";
import { cantSimulate } from "../../../threads/paper-venue/logic/fill.js";
import { decideClose, decideEntry, decideStart, decideStop, type Kills, type MissionView, type OrbView, Refused, type Refusal, type UsdMeasure } from "./engine";
import { killsOver, levelOf, missionTarget, orbTarget, type Target } from "./kills";
import { actionsOf, closableOf, filledOf, getMission, isInFlight, positionOf, type Action, type Mission, type Side } from "./positions";

// The only place an action is created. It checks and creates in one transaction, so two
// requests can't both spend the same room. Everything is rebuilt from the database; nothing a
// caller says about scope is believed.

export { Refused };

// A limit always names its asset.
const Limit = z.strictObject({ asset: AssetId, amount: z.string().regex(/^\d+$/) });
export const OrbPolicy = z.strictObject({
  pairs: z.array(z.string().min(1)).optional(),
  max_per_trade: Limit.optional(),
  max_position: Limit.optional(),
});
export const SectorPolicy = z.strictObject({
  max_open_missions: z.number().int().min(0).optional(),
  // Your mandate: long-only unless this says otherwise. A short also needs the venue to declare it.
  allow_short: z.boolean().optional(),
  // Enforced by the reflex, on each close and fill. `code` runs in its own sandbox. The effect is the
  // level of the kill a breach raises.
  thresholds: z.array(z.strictObject({ id: z.string().min(1), code: z.string().min(1), effect: z.enum(["reduce", "flatten"]) })).optional(),
  // What posts without you, in USD at 8 places. Unset, everything comes to you.
  auto_approve_usd: z.string().regex(/^\d+$/).optional(),
  // A difference this small is posted and blocks nothing. Unset, any difference goes to suspense.
  dust_usd: z.string().regex(/^\d+$/).optional(),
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
  const found = declaring(db, orbId, kind);
  if (!found.length) throw new Refused("kind", `no thread on orb ${orbId} declares ${kind}`);
  if (found.length > 1) throw new Refused("kind", `more than one thread on orb ${orbId} declares ${kind}`);
  return found[0]!;
}

/** The attached threads on an orb whose manifests declare this kind. */
function declaring(db: Database, orbId: number, kind: string) {
  const paperServed = venueScope(db, orbId) !== null;
  const attached = rows(
    z.object({ id: z.number(), release_hash: z.string(), name: z.string(), manifest: z.string() }),
    db.query(
      `SELECT t.id, t.release_hash, t.name, r.manifest FROM threads t
       JOIN thread_registry r ON r.hash = t.release_hash WHERE t.orb_id = ? AND t.state = 'attached'`
    ).all(orbId)
  );
  return attached
    .filter((r) => {
      const c = parseStored(JSON.parse(r.manifest)).capabilities;
      // Where the paper venue answers orders, a thread that lists pairs is what they are for.
      return kind === "transfer" ? !!c.transfer : !!c.trade || (paperServed && c.simulated === true && !!c.instruments);
    })
    .map(({ manifest: _, ...thread }) => thread);
}

/** Only what the thread declared gets through. A close is never asked: it must always be able to go. */
export function requireDeclared(db: Database, threadId: number, ask: { side?: Side; order_type?: "stop" }) {
  const r = row(z.object({ name: z.string(), orb_id: z.number(), manifest: z.string() }), db.query("SELECT t.name, t.orb_id, r.manifest FROM threads t JOIN thread_registry r ON r.hash = t.release_hash WHERE t.id = ?").get(threadId));
  if (!r) throw new Refused("kind", `no thread ${threadId}`);
  const trade = parseStored(JSON.parse(r.manifest)).capabilities.trade;
  // On paper an order must be one the paper venue can simulate, and one the real thread declares.
  const venue = venueScope(db, r.orb_id);
  if (venue) {
    const simulates = byHash(db, venue.release_hash)!.manifest.capabilities.trade!;
    if (ask.side === "sell" && !simulates.sides.includes("short")) throw new Refused("kind", cantSimulate("spot", "sell")!);
    if (ask.order_type && !simulates.order_types.includes(ask.order_type)) throw new Refused("kind", `the paper venue doesn't simulate ${ask.order_type} orders`);
    if (!trade) return; // a thread that only serves prices declares no orders of its own
  }
  if (!trade) throw new Refused("kind", `${r.name} doesn't declare trade`);
  if (ask.side === "sell" && !trade.sides.includes("short")) throw new Refused("kind", `${r.name} doesn't declare short`);
  if (ask.side === "buy" && !trade.sides.includes("long")) throw new Refused("kind", `${r.name} doesn't declare long`);
  if (ask.order_type && !trade.order_types.includes(ask.order_type)) throw new Refused("kind", `${r.name} doesn't declare ${ask.order_type} orders`);
}

/**
 * Positions in this asset plus what entries still out could add. An `unknown` entry counts: it
 * may have happened. A position is in its entry's asset, so others never add in.
 */
export function committedOn(db: Database, orbId: number, asset: string): bigint {
  return committedByMission(db, orbId)
    .filter((m) => m.qty.asset === asset)
    .reduce((n, m) => n + BigInt(m.qty.amount), 0n);
}

/** What each open mission on an orb has committed: its position, and what its entry could still add. */
export function committedByMission(db: Database, orbId: number) {
  const missions = rows(z.object({ id: z.number(), pair: z.string(), side: z.enum(["buy", "sell"]), thread_id: z.number() }), db.query("SELECT id, pair, side, thread_id FROM missions WHERE orb_id = ? AND state != 'closed'").all(orbId));
  return missions.flatMap((m) => {
    const entry = actionsOf(db, m.id).find((a) => a.effect === "open");
    if (!entry) return [];
    const amount = positionOf(db, m.id) + (isInFlight(entry) ? BigInt(entry.qty_amount) - filledOf(db, entry.id) : 0n);
    return [{ ...m, qty: { amount: String(amount), asset: entry.qty_asset, decimals: entry.qty_decimals } satisfies MoneyWire }];
  });
}

/** The sector's facts, as a threshold reads them. */
export function sectorFacts(d: Database, sectorId: number) {
  const realized = new Amounts();
  const fills = rows(z.object({ content: z.string() }), d.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'fill'").all(sectorId));
  for (const r of fills) {
    const pnl = z.object({ pnl: MoneyWire.optional() }).parse(JSON.parse(r.content)).pnl;
    if (pnl) realized.add(Money.from(pnl));
  }
  const open = row(z.object({ n: z.number() }), d.query("SELECT COUNT(*) AS n FROM missions WHERE sector_id = ? AND state != 'closed'").get(sectorId))?.n ?? 0;
  return { open_missions: open, realized: realized.toRecord(), fills: fills.length };
}

export type StartMission = { orb_id: number; pair: string; side: Side; qty: MoneyWire; started_by: By["kind"]; command_id: string; command_hash: string };

// The door reads what the engine needs from the database, asks the engine, and writes what it
// decides. Every check lives in the engine once; a studio test asks the same functions.

const killsOn = (db: Database, t: Target): Kills => {
  const kills = killsOver(db, t);
  return { level: levelOf(kills), why: kills.map((k) => k.why), closesByYouOnly: kills.some((k) => k.reason === "no_statement") };
};

/** The orb as the engine sees it, or null when there is no such orb. */
export function orbView(db: Database, orbId: number): OrbView | null {
  const orb = row(
    z.object({ id: z.number(), sector_id: z.number(), state: z.string(), policy: z.string(), sector_state: z.string(), sector_policy: z.string() }),
    db.query(
      `SELECT o.id, o.sector_id, o.state, o.policy, s.state AS sector_state, s.policy AS sector_policy
       FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?`
    ).get(orbId)
  );
  if (!orb) return null;
  let rules: OrbView["rules"];
  try {
    rules = { orb: OrbPolicy.parse(JSON.parse(orb.policy)), sector: SectorPolicy.parse(JSON.parse(orb.sector_policy)) };
  } catch (error) {
    rules = { unreadable: (error as Error).message };
  }
  const open = rows(z.object({ pair: z.string() }), db.query("SELECT pair FROM missions WHERE orb_id = ? AND state != 'closed'").all(orbId));
  const openMissions = row(z.object({ n: z.number() }), db.query("SELECT COUNT(*) AS n FROM missions WHERE sector_id = ? AND state != 'closed'").get(orb.sector_id))?.n ?? 0;
  return {
    id: orb.id,
    sectorId: orb.sector_id,
    state: orb.state,
    sectorActive: orb.sector_state === "active",
    traders: declaring(db, orbId, "trade").length,
    busy: new Set(open.map((m) => m.pair)),
    committed: (asset) => committedOn(db, orbId, asset),
    openMissions,
    rules,
    kills: killsOn(db, orbTarget(db, orb.sector_id, orb.id)),
  };
}

/** A mission as the engine sees it. */
export function missionView(db: Database, m: Mission): MissionView {
  const stop = activeStop(db, m);
  return {
    id: m.id,
    pair: m.pair,
    state: m.state,
    position: positionOf(db, m.id),
    closable: closableOf(db, m.id),
    stop: stop ? { id: stop.id, cancelAsked: actionsOf(db, m.id).some((a) => a.effect === "cancel" && a.target_id === stop.id && a.state !== "failed") } : null,
    kills: killsOn(db, missionTarget(db, m)),
  };
}

const refuse = (r: Refusal | null) => {
  if (r) throw new Refused(r.step, r.reason);
};

/** The pre-check and start_mission's guard: the same question, creating nothing. */
export function checkStart(db: Database, c: Pick<StartMission, "orb_id" | "pair" | "qty"> & { side?: Side }, usd?: UsdMeasure) {
  const o = orbView(db, c.orb_id);
  if (!o) throw new Refused("scope", `no orb ${c.orb_id}`);
  refuse(decideStart({ ...o, usd }, c));
  if (c.side) requireDeclared(db, threadFor(db, c.orb_id, "trade").id, { side: c.side });
  return requireOrb(db, c.orb_id);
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
export function admitEntry(db: Database, missionId: number, qty: MoneyWire, by: By, usd?: UsdMeasure): Action {
  const m = requireOpen(db, missionId);
  db.query("UPDATE missions SET entry_tried = 1 WHERE id = ?").run(m.id);
  refuse(decideEntry({ ...orbView(db, m.orb_id)!, usd }, missionView(db, m), qty, by.kind, m.side));
  requireDeclared(db, m.thread_id, { side: m.side });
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
export function admitClose(db: Database, missionId: number, by: By, partial?: bigint, cap?: bigint): Action | null {
  const m = requireOpen(db, missionId);
  const orb = row(z.object({ id: z.number(), state: z.string() }), db.query("SELECT id, state FROM orbs WHERE id = ?").get(m.orb_id))!;
  // Never more than the venue holds: a sell sized to a position that's gone could open a short.
  const view = missionView(db, m);
  const d = decideClose(orb, cap !== undefined && cap < view.closable ? { ...view, closable: cap } : view, by.kind, partial);
  if ("refusal" in d) throw new Refused(d.refusal.step, d.refusal.reason);
  if (d.closing && isOneOf(MISSION_CLOSABLE, m.state)) move(db, missionMachine, "missions", m.id, m.state, "closing");
  if (!d.send) return null;
  if ("cancel" in d.send) {
    return mint(db, {
      sector_id: m.sector_id, orb_id: m.orb_id, mission_id: m.id, thread_id: m.thread_id, kind: "cancel", effect: "cancel",
      target_id: d.send.cancel, pair: null, side: null, qty_amount: "0", qty_asset: "none", qty_decimals: 0, trigger_price: null, started_by: by.kind,
    });
  }
  return mintClose(db, m, d.send.close, by);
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
  const d = decideStop(orbView(db, m.orb_id)!, missionView(db, m), by.kind);
  if ("refusal" in d) throw new Refused(d.refusal.step, d.refusal.reason);
  requireDeclared(db, m.thread_id, { order_type: "stop" });
  const pos = d.qty;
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
