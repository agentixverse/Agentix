import { type AssetList, assetsKey, assetsText, sameAssets } from "../modes/assets";
import { DECIMAL, places, scaled } from "../threads/market";
import { isOneOf } from "@agentix/kernel";
import { MISSION_CLOSABLE, MISSION_ENTERABLE, MISSION_HOLDING, type MissionState } from "../lifecycle/machines";
import type { By, KILL_LEVELS } from "./journal";

type Who = By["kind"];

// The one engine (docs/concepts/strategies.mdx#one-engine): decide and apply as plain functions,
// with money in whole numbers and no database, clock or I/O, so they run in Bun and in workerd
// alike. The door decides with them over views it reads from the database; a studio test decides
// with them over a book it keeps in memory. A trade one refuses, the other refuses.

export type Level = (typeof KILL_LEVELS)[number];
export type Act = "start" | "close" | "close_part" | "arm_stop";

/**
 * What the door's kill check says to one act, by one kind of actor. Null means it may go. Under
 * `flatten` a part close goes, and the caller closes the whole.
 */
export function refusal(level: Level | null, act: Act, by: By["kind"]): string | null {
  if (level === null) return null;
  if (act === "start") return `no new risk under ${level}`;
  if (by === "scout" && level !== "reduce") return level === "flatten" ? "a manager has no tools while its mission is closing" : "nothing is sent under freeze";
  if (level === "freeze") return "nothing is sent under freeze";
  if (act === "arm_stop" && level === "flatten") return "no stop under flatten: it is closing anyway";
  return null;
}

/** The door's no, wherever it is asked: live, on paper, or in a test. */
export class Refused extends Error {
  constructor(
    readonly step: "scope" | "mission" | "kind" | "kill" | "policy" | "instrument",
    message: string
  ) {
    super(message);
  }
}

export type Step = "scope" | "mission" | "kind" | "kill" | "policy";
export type Refusal = { step: Step; reason: string };

/** A policy limit: always USD, whole at 8 places (docs/concepts/policy.mdx). */
type Limit = { asset: "fiat:usd"; amount: string };
export type Rules = {
  orb: { assets?: AssetList[]; max_per_trade?: Limit; max_position?: Limit; max_trades_per_day?: number; max_out_per_day?: Limit };
  sector: { max_open_missions?: number; max_trades_per_run?: number; max_trades_per_day?: number; max_out_per_day?: Limit; modes?: string[]; reserve_floor_usd?: Limit };
  tradespace?: { max_at_risk_usd?: Limit };
};
/**
 * A trade in USD, as the door read it before its transaction: this entry, and everything committed
 * on the orb, whole numbers at 8 places. The prices are read first; the quantities are read inside.
 */
export type UsdMeasure = { trade: bigint; committed: () => bigint; free: () => bigint; tradespace: () => bigint; midpoint?: string };
/** The strongest kill over a thing, and why each kill over it was raised. */
export type Kills = { level: Level | null; why: readonly string[]; closesByYouOnly?: boolean };
export const NO_KILLS: Kills = { level: null, why: [] };

/** What the door sees of an orb when it decides. */
export type OrbView = {
  id: number;
  sectorId: number;
  state: string;
  sectorActive: boolean;
  /** How many attached threads declare `trade`: exactly one may. */
  traders: number;
  /** Missions still open in its sector. */
  openMissions: number;
  rules: Rules | { unreadable: string };
  kills: Kills;
  /** Absent means nothing was read, so a limit in USD can't be measured and refuses. */
  usd?: UsdMeasure;
  orbTradesToday?: number;
  sectorTradesToday?: number;
  orbOutTodayUsd?: bigint;
  sectorOutTodayUsd?: bigint;
};

/** What the door sees of a mission when it decides. */
export type MissionView = {
  id: number;
  assets: AssetList;
  state: MissionState;
  position: bigint;
  /** The position less closes already out. */
  closable: bigint;
  /** A stop resting at the venue, and whether its cancel has been asked for. */
  stop: { id: string; cancelAsked: boolean; triggerPrice?: string } | null;
  kills: Kills;
  tradesInMission?: number;
  /** An open on this coin is still unknown: no new entry on that coin goes (composer rule 9, copied to the door). */
  unknownOpen?: boolean;
};
const refused = (step: Step, reason: string): Refusal => ({ step, reason });

/** What `scope` reads of an orb: whether it, and its sector, can act. */
type OrbScope = Pick<OrbView, "id" | "sectorId" | "state" | "sectorActive">;

function scope(o: OrbScope): Refusal | null {
  if (o.state !== "connected") return refused("scope", `orb ${o.id} is ${o.state}, so it can't act`);
  if (!o.sectorActive) return refused("scope", `sector ${o.sectorId} is archived`);
  return null;
}

function kind(o: OrbView): Refusal | null {
  if (o.traders === 0) return refused("kind", `no thread on orb ${o.id} declares trade`);
  if (o.traders > 1) return refused("kind", `more than one thread on orb ${o.id} declares trade`);
  return null;
}

/** The kill switch's answer, with every reason over the thing. */
function killed(k: Kills, act: Act, by: Who): Refusal | null {
  const why = refusal(k.level, act, by);
  return why ? refused("kill", `${why}: ${k.why.join("; ")}`) : null;
}

/**
 * Every layer of policy. A limit the door can't measure a trade against refuses it, the way a
 * crash does: it is never skipped, since that let a 100 USDC limit wave through a 5 ETH trade.
 * Policy limits are in USD, so one limit measures every trade, whatever it is in.
 */
function policy(o: OrbView, assets: AssetList, mode: string, newMission: boolean, tradesInMission = 0): Refusal | null {
  if ("unreadable" in o.rules) return refused("policy", `the policy can't be read: ${o.rules.unreadable}`);
  const { orb, sector } = o.rules;
  const unmeasurable = (name: string) => (o.usd ? null : refused("policy", `the ${name} limit is in USD and nothing could price this trade`));
  if (o.rules.tradespace?.max_at_risk_usd) {
    const r = unmeasurable("tradespace");
    if (r) return r;
    const after = o.usd!.tradespace() + o.usd!.trade;
    if (after > BigInt(o.rules.tradespace.max_at_risk_usd.amount)) return refused("policy", `the tradespace would have ${after} fiat:usd at risk, over its limit of ${o.rules.tradespace.max_at_risk_usd.amount}`);
  }
  if (orb.assets && !orb.assets.some((a) => sameAssets(a, assets))) return refused("policy", `${assetsText(assets)} isn't allowed on this orb`);
  // Your mandate is the modes you allow: shorting, leverage and lending are each a mode.
  if (sector.modes && !sector.modes.includes(mode)) return refused("policy", `your policy doesn't allow ${mode}`);
  if (sector.reserve_floor_usd) {
    const r = unmeasurable("reserve floor");
    if (r) return r;
    const after = o.usd!.free() - o.usd!.trade;
    if (after < BigInt(sector.reserve_floor_usd.amount)) return refused("policy", `entering would leave ${after} fiat:usd free, below the reserve floor of ${sector.reserve_floor_usd.amount}; this one costs ${o.usd!.trade}, priced 1% above`);
  }
  if (orb.max_per_trade) {
    const r = unmeasurable("per-trade");
    if (r) return r;
    if (o.usd!.trade > BigInt(orb.max_per_trade.amount)) return refused("policy", `${o.usd!.trade} fiat:usd is over the limit of ${orb.max_per_trade.amount} per trade`);
  }
  if (orb.max_position) {
    const r = unmeasurable("position");
    if (r) return r;
    const after = o.usd!.committed() + o.usd!.trade;
    if (after > BigInt(orb.max_position.amount)) return refused("policy", `${after} fiat:usd would pass the limit of ${orb.max_position.amount}`);
  }
  if (newMission && sector.max_open_missions !== undefined && o.openMissions >= sector.max_open_missions) {
    return refused("policy", `the sector is at its limit of ${sector.max_open_missions} open missions`);
  }
  if (sector.max_trades_per_run !== undefined && tradesInMission >= sector.max_trades_per_run) {
    return refused("policy", `the mission is at its limit of ${sector.max_trades_per_run} trades per run`);
  }
  if (orb.max_trades_per_day !== undefined && (o.orbTradesToday ?? 0) >= orb.max_trades_per_day) {
    return refused("policy", `the orb is at its limit of ${orb.max_trades_per_day} trades per day`);
  }
  if (sector.max_trades_per_day !== undefined && (o.sectorTradesToday ?? 0) >= sector.max_trades_per_day) {
    return refused("policy", `the sector is at its limit of ${sector.max_trades_per_day} trades per day`);
  }
  if (orb.max_out_per_day) {
    const r = unmeasurable("daily out");
    if (r) return r;
    const after = (o.orbOutTodayUsd ?? 0n) + o.usd!.trade;
    if (after > BigInt(orb.max_out_per_day.amount)) return refused("policy", `${after} fiat:usd would pass the orb limit of ${orb.max_out_per_day.amount} out per day`);
  }
  if (sector.max_out_per_day) {
    const r = unmeasurable("daily out");
    if (r) return r;
    const after = (o.sectorOutTodayUsd ?? 0n) + o.usd!.trade;
    if (after > BigInt(sector.max_out_per_day.amount)) return refused("policy", `${after} fiat:usd would pass the sector limit of ${sector.max_out_per_day.amount} out per day`);
  }
  return null;
}

export const decideStart = (o: OrbView, c: { assets: AssetList; mode: string }): Refusal | null =>
  scope(o) ?? kind(o) ?? killed(o.kills, "start", "user") ?? policy(o, c.assets, c.mode, true);

/** A new exploration's pre-check: standing kills and the caps, no pair. `max_trades_per_run` stays with
 * the door: a new exploration has no trades yet (missions rules 5 and 9). */
export function decideExploration(o: OrbView): Refusal | null {
  const kill = killed(o.kills, "start", "composer");
  if (kill) return kill;
  if ("unreadable" in o.rules) return refused("policy", `the policy can't be read: ${o.rules.unreadable}`);
  const { orb, sector } = o.rules;
  if (sector.max_open_missions !== undefined && o.openMissions >= sector.max_open_missions) {
    return refused("policy", `the sector is at its limit of ${sector.max_open_missions} open missions`);
  }
  if (orb.max_trades_per_day !== undefined && (o.orbTradesToday ?? 0) >= orb.max_trades_per_day) {
    return refused("policy", `the orb is at its limit of ${orb.max_trades_per_day} trades per day`);
  }
  if (sector.max_trades_per_day !== undefined && (o.sectorTradesToday ?? 0) >= sector.max_trades_per_day) {
    return refused("policy", `the sector is at its limit of ${sector.max_trades_per_day} trades per day`);
  }
  if (orb.max_out_per_day && (o.orbOutTodayUsd ?? 0n) >= BigInt(orb.max_out_per_day.amount)) {
    return refused("policy", `the orb is at its limit of ${orb.max_out_per_day.amount} out per day`);
  }
  if (sector.max_out_per_day && (o.sectorOutTodayUsd ?? 0n) >= BigInt(sector.max_out_per_day.amount)) {
    return refused("policy", `the sector is at its limit of ${sector.max_out_per_day.amount} out per day`);
  }
  return null;
}

export function decideEntry(o: OrbView, m: MissionView, mode: string, by: Who): Refusal | null {
  if (m.state === "closed") return refused("mission", `mission ${m.id} is closed`);
  if (!isOneOf(MISSION_ENTERABLE, m.state)) return refused("mission", `mission ${m.id} is ${m.state}, so it can't enter`);
  if (m.unknownOpen) return refused("mission", `an open on ${assetsText(m.assets)} is unknown, so no new entry on that coin goes`);
  return scope(o) ?? killed(m.kills, "start", by) ?? policy(o, m.assets, mode, false, m.tradesInMission ?? 0);
}

export type Close = { refusal: Refusal } | { closing: boolean; send: { cancel: string } | { close: bigint } | null };

/**
 * A close passes `reduce` and risk limits, but only as far as what is left: the position less
 * closes in flight, so two closes can't flip it short. A resting stop is cancelled first, or both
 * would fire. Under `flatten` a part close closes the whole. `send: null` is nothing to do until
 * something settles; `closing` is the mission moving to `closing`.
 */
export function decideClose(orb: { id: number; state: string }, m: MissionView, by: Who, partial?: bigint): Close {
  const no = (r: Refusal): Close => ({ refusal: r });
  if (m.state === "closed") return no(refused("mission", `mission ${m.id} is closed`));
  if (!isOneOf(MISSION_HOLDING, m.state)) return no(refused("mission", `mission ${m.id} is ${m.state}, so it can't close`));
  if (orb.state === "archived") return no(refused("scope", `orb ${orb.id} is archived`));
  const k = killed(m.kills, partial === undefined ? "close" : "close_part", by);
  if (k) return no(k);
  if (m.kills.closesByYouOnly && by !== "user") return no(refused("kill", `only you can start a close here: ${m.kills.why.join("; ")}`));
  if (m.kills.level === "flatten") partial = undefined;
  if (partial !== undefined) {
    if (m.state !== "live") return no(refused("mission", `mission ${m.id} is ${m.state}, so it can't reduce`));
    // The one limit on a part close is the locked quantity (door rules 13, 27, 29): `closable` is what is held less
    // every sell in flight, a resting stop's lock included, so a sell over a resting stop rests only in what is left.
    if (partial <= 0n || partial > m.closable) return no(refused("policy", `only ${m.closable} is left to close`));
    return { closing: false, send: { close: partial } };
  }
  const closing = isOneOf(MISSION_CLOSABLE, m.state);
  if (m.stop) return { closing, send: m.stop.cancelAsked ? null : { cancel: m.stop.id } };
  return { closing, send: m.closable > 0n ? { close: m.closable } : null };
}

/** Compare two decimal strings exactly, never as floats: scale both to common places. */
const cmpDec = (a: string, b: string): number => {
  const at = Math.max(places(a), places(b));
  const x = scaled(a, at), y = scaled(b, at);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** A stop that rests at the venue, so it holds while Agentix is offline. Several may rest on one coin together. */
export function decideStop(o: OrbScope, m: MissionView, by: Who, requested?: bigint, move?: { triggerPrice: string; restingTrigger: string; currentPrice?: string | null; restingQty?: bigint }): { refusal: Refusal } | { qty: bigint } {
  const no = (r: Refusal) => ({ refusal: r });
  if (m.state === "closed") return no(refused("mission", `mission ${m.id} is closed`));
  if (!isOneOf(MISSION_HOLDING, m.state)) return no(refused("mission", `mission ${m.id} is ${m.state}, so it can't close`));
  if (m.state !== "live") return no(refused("mission", `mission ${m.id} is ${m.state}, so it can't arm a stop`));
  const r = scope(o) ?? killed(m.kills, "arm_stop", by);
  if (r) return no(r);
  // Door rule 28: a move is refused when the new trigger is further from the current price than the
  // resting one (lower for a sell stop under a long), when it is the same, and when it is at or past
  // the current price, where it could not rest. Each refusal names the prices.
  if (move) {
    if (!DECIMAL.test(move.triggerPrice)) return no(refused("policy", `${move.triggerPrice} isn't a price`));
    if (!DECIMAL.test(move.restingTrigger)) return no(refused("policy", `${move.restingTrigger} isn't a price`));
    if (move.currentPrice != null && !DECIMAL.test(move.currentPrice)) return no(refused("policy", `${move.currentPrice} isn't a price`));
    if (cmpDec(move.triggerPrice, move.restingTrigger) < 0) return no(refused("policy", `the new trigger ${move.triggerPrice} is further from the price than the resting ${move.restingTrigger}`));
    if (cmpDec(move.triggerPrice, move.restingTrigger) === 0) return no(refused("policy", `the stop is already at ${move.restingTrigger}`));
    if (move.currentPrice != null && cmpDec(move.triggerPrice, move.currentPrice) >= 0) return no(refused("policy", `trigger ${move.triggerPrice} is at or above the current price ${move.currentPrice}`));
  }
  // A move locks what the resting stop locked: its own quantity counts toward the room, so a move is
  // never refused for closable being spent on the stop it replaces.
  const effective = m.closable + (move?.restingQty ?? 0n);
  const qty = requested ?? effective;
  if (qty <= 0n) return no(refused("policy", "nothing is left to lock on this coin"));
  if (qty > effective) return no(refused("policy", `only ${effective} is left to lock on this coin`));
  return { qty };
}

/**
 * Where a mission goes from its facts, never from anyone's word: live on its first fill, closed
 * once flat with nothing in flight, or closed at once if its entry was tried and nothing filled.
 */
export function settle(m: { state: MissionState }, position: bigint, busy: boolean, afterCloseFill = false): MissionState {
  if (m.state === "exploring" && position > 0n) return "live";
  if (m.state === "live" && position === 0n && !busy) return "closed";
  if (m.state === "closing" && position === 0n && !busy) return "closed";
  if (m.state === "closing" && position > 0n && !busy && !afterCloseFill) return "live";
  return m.state;
}

// ── a book in memory, for a run with no database ─────────────────────────────

export type BookMission = { id: number; assets: AssetList; state: MissionState; position: bigint; inFlight: number };
export type Book = { orb: Omit<OrbView, "committed" | "openMissions">; missions: Map<number, BookMission>; next: number };

export type Event =
  | { kind: "started"; assets: AssetList }
  /** An order went out; `closing` when it is the mission's whole close. */
  | { kind: "sent"; mission: number; closing?: boolean }
  | { kind: "filled"; mission: number; opens: boolean; qty: bigint };

/** The orb as the door would see it, from the book. */
export function orbOf(book: Book): OrbView {
  const open = [...book.missions.values()].filter((m) => m.state !== "closed");
  return {
    ...book.orb,
    openMissions: open.filter((m) => isOneOf(MISSION_HOLDING, m.state)).length,
  };
}

/** A mission as the door would see it, from the book. A run in memory has no stops or kills. */
export const missionOf = (m: BookMission): MissionView => ({
  id: m.id,
  assets: m.assets,
  state: m.state,
  position: m.position,
  closable: m.inFlight ? 0n : m.position,
  stop: null,
  kills: NO_KILLS,
});

/** Applies one event to the book: entries in, the new state out. Returns the mission it touched. */
export function apply(book: Book, e: Event): BookMission {
  if (e.kind === "started") {
    const m: BookMission = { id: ++book.next, assets: e.assets, state: "exploring", position: 0n, inFlight: 0 };
    book.missions.set(m.id, m);
    return m;
  }
  const m = book.missions.get(e.mission);
  if (!m) throw new Error(`no mission ${e.mission} in the book`);
  if (e.kind === "sent") {
    m.inFlight++;
    if (e.closing && isOneOf(MISSION_CLOSABLE, m.state)) m.state = "closing";
  } else {
    m.inFlight--;
    m.position += e.opens ? e.qty : -e.qty;
  }
  m.state = settle(m, m.position, m.inFlight > 0);
  return m;
}
