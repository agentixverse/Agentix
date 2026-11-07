import { type AssetList, assetsKey, assetsText, sameAssets } from "../modes/assets";
import { isOneOf, type MoneyWire } from "@agentix/kernel";
import { MISSION_CLOSABLE, type MissionState } from "../lifecycle/machines";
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
  if (by === "manager" && level !== "reduce") return level === "flatten" ? "a manager has no tools while its mission is closing" : "nothing is sent under freeze";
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

type Limit = { asset: string; amount: string };
export type Rules = { orb: { assets?: AssetList[]; max_per_trade?: Limit; max_position?: Limit }; sector: { max_open_missions?: number; allow_short?: boolean } };
/**
 * A trade in USD, as the door read it before its transaction: this entry, and everything committed
 * on the orb, whole numbers at 8 places. The prices are read first; the quantities are read inside.
 */
export type UsdMeasure = { trade: bigint; committed: () => bigint };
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
  /** Pairs with a mission still open. */
  busy: ReadonlySet<string>;
  /** Positions in an asset plus what entries still out could add. */
  committed: (asset: string) => bigint;
  /** Missions still open in its sector. */
  openMissions: number;
  rules: Rules | { unreadable: string };
  kills: Kills;
  /** Absent means nothing was read, so a limit in USD can't be measured and refuses. */
  usd?: UsdMeasure;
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
  stop: { id: string; cancelAsked: boolean } | null;
  kills: Kills;
};

const refused = (step: Step, reason: string): Refusal => ({ step, reason });

function scope(o: OrbView): Refusal | null {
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
 */
function policy(o: OrbView, assets: AssetList, qty: MoneyWire, newMission: boolean, side?: "buy" | "sell"): Refusal | null {
  if ("unreadable" in o.rules) return refused("policy", `the policy can't be read: ${o.rules.unreadable}`);
  const { orb, sector } = o.rules;
  if (orb.assets && !orb.assets.some((a) => sameAssets(a, assets))) return refused("policy", `${assetsText(assets)} isn't allowed on this orb`);
  // The second key: long-only until you say otherwise. The venue's is its declaration.
  if (side === "sell" && !sector.allow_short) return refused("policy", "your policy doesn't allow shorts");
  const amount = BigInt(qty.amount);
  const USD = "fiat:usd";
  const unmeasurable = (limit: Limit, name: string) =>
    limit.asset === USD ? (o.usd ? null : refused("policy", `the ${name} limit is in USD and nothing could price this trade`)) : limit.asset !== qty.asset ? refused("policy", `the ${name} limit is in ${limit.asset} and this trade is in ${qty.asset}, so the door can't measure it`) : null;
  if (orb.max_per_trade) {
    const r = unmeasurable(orb.max_per_trade, "per-trade");
    if (r) return r;
    const measured = orb.max_per_trade.asset === USD ? o.usd!.trade : amount;
    if (measured > BigInt(orb.max_per_trade.amount)) return refused("policy", `${measured} ${orb.max_per_trade.asset} is over the limit of ${orb.max_per_trade.amount} per trade`);
  }
  if (orb.max_position) {
    const r = unmeasurable(orb.max_position, "position");
    if (r) return r;
    const inUsd = orb.max_position.asset === USD;
    const after = inUsd ? o.usd!.committed() + o.usd!.trade : o.committed(qty.asset) + amount;
    if (after > BigInt(orb.max_position.amount)) return refused("policy", `${after} ${orb.max_position.asset} would pass the limit of ${orb.max_position.amount}`);
  }
  if (newMission && sector.max_open_missions !== undefined && o.openMissions >= sector.max_open_missions) {
    return refused("policy", `the sector is at its limit of ${sector.max_open_missions} open missions`);
  }
  return null;
}

/** Starting a mission: the pre-check and start_mission's guard, the same question. */
export const decideStart = (o: OrbView, c: { assets: AssetList; qty: MoneyWire; side?: "buy" | "sell" }): Refusal | null =>
  scope(o) ?? kind(o) ?? (o.busy.has(assetsKey(c.assets)) ? refused("mission", `${assetsText(c.assets)} is busy on orb ${o.id}`) : null) ?? killed(o.kills, "start", "user") ?? policy(o, c.assets, c.qty, true, c.side);

/** The entry. Checks everything again: the answer the pre-check gave may be stale. */
export function decideEntry(o: OrbView, m: MissionView, qty: MoneyWire, by: Who, side?: "buy" | "sell"): Refusal | null {
  if (m.state === "closed") return refused("mission", `mission ${m.id} is closed`);
  if (m.state !== "opening") return refused("mission", `mission ${m.id} is ${m.state}, so it can't enter`);
  return scope(o) ?? killed(m.kills, "start", by) ?? policy(o, m.assets, qty, false, side);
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
  if (orb.state === "archived") return no(refused("scope", `orb ${orb.id} is archived`));
  const k = killed(m.kills, partial === undefined ? "close" : "close_part", by);
  if (k) return no(k);
  if (m.kills.closesByYouOnly && by !== "user") return no(refused("kill", `only you can start a close here: ${m.kills.why.join("; ")}`));
  if (m.kills.level === "flatten") partial = undefined;
  if (partial !== undefined) {
    if (m.state !== "live") return no(refused("mission", `mission ${m.id} is ${m.state}, so it can't reduce`));
    if (m.stop) return no(refused("mission", "a stop is resting; close the whole position or cancel it first"));
    if (partial <= 0n || partial > m.closable) return no(refused("policy", `only ${m.closable} is left to close`));
    return { closing: false, send: { close: partial } };
  }
  const closing = isOneOf(MISSION_CLOSABLE, m.state);
  if (m.stop) return { closing, send: m.stop.cancelAsked ? null : { cancel: m.stop.id } };
  return { closing, send: m.closable > 0n ? { close: m.closable } : null };
}

/** A stop that rests at the venue, sized to the whole position. */
export function decideStop(o: OrbView, m: MissionView, by: Who): { refusal: Refusal } | { qty: bigint } {
  const no = (r: Refusal) => ({ refusal: r });
  if (m.state === "closed") return no(refused("mission", `mission ${m.id} is closed`));
  if (m.state !== "live") return no(refused("mission", `mission ${m.id} is ${m.state}, so it can't arm a stop`));
  const r = scope(o) ?? killed(m.kills, "arm_stop", by);
  if (r) return no(r);
  if (m.stop) return no(refused("mission", "a stop is already resting"));
  if (m.closable !== m.position || m.position <= 0n) return no(refused("mission", "a close is in flight"));
  return { qty: m.position };
}

/**
 * Where a mission goes from its facts, never from anyone's word: live on its first fill, closed
 * once flat with nothing in flight, or closed at once if its entry was tried and nothing filled.
 */
export function settle(m: { state: MissionState; entryTried: boolean }, position: bigint, busy: boolean): MissionState {
  let state = m.state;
  if (state === "opening" && position > 0n) state = "live";
  if (state === "opening" && m.entryTried && position === 0n && !busy) state = "closed";
  if (state === "live" && position === 0n) state = "closing";
  if (state === "closing" && position === 0n && !busy) state = "closed";
  return state;
}

// ── a book in memory, for a run with no database ─────────────────────────────

export type BookMission = { id: number; assets: AssetList; state: MissionState; entryTried: boolean; position: bigint; inFlight: number };
export type Book = { orb: Omit<OrbView, "busy" | "committed" | "openMissions">; missions: Map<number, BookMission>; next: number };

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
    busy: new Set(open.map((m) => assetsKey(m.assets))),
    // A run in memory trades one list in one asset, so every position is in the asset asked about.
    committed: () => open.reduce((n, m) => n + m.position, 0n),
    openMissions: open.length,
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
    const m: BookMission = { id: ++book.next, assets: e.assets, state: "opening", entryTried: false, position: 0n, inFlight: 0 };
    book.missions.set(m.id, m);
    return m;
  }
  const m = book.missions.get(e.mission);
  if (!m) throw new Error(`no mission ${e.mission} in the book`);
  if (e.kind === "sent") {
    m.inFlight++;
    m.entryTried = true;
    if (e.closing && isOneOf(MISSION_CLOSABLE, m.state)) m.state = "closing";
  } else {
    m.inFlight--;
    m.position += e.opens ? e.qty : -e.qty;
  }
  m.state = settle(m, m.position, m.inFlight > 0);
  return m;
}
