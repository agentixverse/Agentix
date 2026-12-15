import {
  DECIMAL_RE,
  isOneOf,
  MISSION_CLOSABLE,
  MISSION_ENTERABLE,
  MISSION_HOLDING,
  places,
  Refused,
  scaled,
  type MissionState,
} from "@agentix/kernel";
import { assetsText, sameAssets, type AssetList } from "@agentix/modes";
import type { By, KILL_LEVELS } from "../activity/journal";

// Re-export Refused from @agentix/kernel (unified refusal type).
export { Refused };

type Who = By["kind"];
export type Level = (typeof KILL_LEVELS)[number];
export type Act = "start" | "close" | "close_part" | "arm_stop";

export function refusal(level: Level | null, act: Act, by: By["kind"]): string | null {
  if (level === null) return null;
  if (act === "start") return `no new risk under ${level}`;
  if (by === "scout" && level !== "reduce") return level === "flatten" ? "a manager has no tools while its mission is closing" : "nothing is sent under freeze";
  if (level === "freeze") return "nothing is sent under freeze";
  if (act === "arm_stop" && level === "flatten") return "no stop under flatten: it is closing anyway";
  return null;
}

export type Step = "scope" | "mission" | "kind" | "kill" | "policy";
export type EngineRefusal = { step: Step; reason: string };

type Limit = { asset: "fiat:usd"; amount: string };
export type Rules = {
  orb: { assets?: AssetList[]; max_per_trade?: Limit; max_position?: Limit; max_trades_per_day?: number; max_out_per_day?: Limit };
  sector: { max_open_missions?: number; max_trades_per_run?: number; max_trades_per_day?: number; max_out_per_day?: Limit; modes?: string[]; reserve_floor_usd?: Limit };
  tradespace?: { max_at_risk_usd?: Limit };
};

export type UsdMeasure = { trade: bigint; committed: () => bigint; free: () => bigint; tradespace: () => bigint; midpoint?: string };
export type Kills = { level: Level | null; why: readonly string[]; closesByYouOnly?: boolean };
export const NO_KILLS: Kills = { level: null, why: [] };

export type OrbView = {
  id: number;
  sectorId: number;
  state: string;
  sectorActive: boolean;
  trades: boolean;
  openMissions: number;
  rules: Rules | { unreadable: string };
  kills: Kills;
  usd?: UsdMeasure;
  orbTradesToday?: number;
  sectorTradesToday?: number;
  orbOutTodayUsd?: bigint;
  sectorOutTodayUsd?: bigint;
};

export type MissionView = {
  id: number;
  assets: AssetList;
  state: MissionState;
  position: bigint;
  closable: bigint;
  stop: { id: string; cancelAsked: boolean; triggerPrice?: string } | null;
  kills: Kills;
  tradesInMission?: number;
  unknownOpen?: boolean;
};

const refused = (step: Step, reason: string): EngineRefusal => ({ step, reason });

type OrbScope = Pick<OrbView, "id" | "sectorId" | "state" | "sectorActive">;

function scope(o: OrbScope): EngineRefusal | null {
  if (o.state !== "connected") return refused("scope", `orb ${o.id} is ${o.state}, so it can't act`);
  if (!o.sectorActive) return refused("scope", `sector ${o.sectorId} is archived`);
  return null;
}

function kind(o: OrbView): EngineRefusal | null {
  if (!o.trades) return refused("kind", `no thread on orb ${o.id} declares trade`);
  return null;
}

function killed(k: Kills, act: Act, by: Who): EngineRefusal | null {
  const why = refusal(k.level, act, by);
  return why ? refused("kill", `${why}: ${k.why.join("; ")}`) : null;
}

/** A USD amount held in 1e-8 units (fiat:usd, 8 decimals), as people read it: $1,234.56. */
function usd(units: bigint | string): string {
  const n = Number(BigInt(units)) / 1e8;
  return `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function policy(o: OrbView, assets: AssetList, mode: string, newMission: boolean, tradesInMission = 0): EngineRefusal | null {
  if ("unreadable" in o.rules) return refused("policy", `the policy can't be read: ${o.rules.unreadable}`);
  const { orb, sector } = o.rules;
  const unmeasurable = (name: string) => (o.usd ? null : refused("policy", `the ${name} limit is in USD and nothing could price this trade`));
  if (o.rules.tradespace?.max_at_risk_usd) {
    const r = unmeasurable("tradespace");
    if (r) return r;
    const after = o.usd!.tradespace() + o.usd!.trade;
    if (after > BigInt(o.rules.tradespace.max_at_risk_usd.amount)) {
      return refused("policy", `the tradespace would have ${usd(after)} at risk, over its limit of ${usd(o.rules.tradespace.max_at_risk_usd.amount)}`);
    }
  }
  if (orb.assets && !orb.assets.some((a) => sameAssets(a, assets))) return refused("policy", `${assetsText(assets)} isn't allowed on this orb`);
  if (sector.modes && !sector.modes.includes(mode)) return refused("policy", `your policy doesn't allow ${mode}`);
  if (sector.reserve_floor_usd) {
    const r = unmeasurable("reserve floor");
    if (r) return r;
    const after = o.usd!.free() - o.usd!.trade;
    if (after < BigInt(sector.reserve_floor_usd.amount)) {
      return refused("policy", `entering would leave ${usd(after)} free, below the reserve floor of ${usd(sector.reserve_floor_usd.amount)}; this one costs ${usd(o.usd!.trade)}, priced 1% above`);
    }
  }
  if (orb.max_per_trade) {
    const r = unmeasurable("per-trade");
    if (r) return r;
    if (o.usd!.trade > BigInt(orb.max_per_trade.amount)) return refused("policy", `${usd(o.usd!.trade)} is over the limit of ${usd(orb.max_per_trade.amount)} per trade`);
  }
  if (orb.max_position) {
    const r = unmeasurable("position");
    if (r) return r;
    const after = o.usd!.committed() + o.usd!.trade;
    if (after > BigInt(orb.max_position.amount)) return refused("policy", `${usd(after)} would pass the position limit of ${usd(orb.max_position.amount)}`);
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
    if (after > BigInt(orb.max_out_per_day.amount)) return refused("policy", `${usd(after)} would pass the orb limit of ${usd(orb.max_out_per_day.amount)} out per day`);
  }
  if (sector.max_out_per_day) {
    const r = unmeasurable("daily out");
    if (r) return r;
    const after = (o.sectorOutTodayUsd ?? 0n) + o.usd!.trade;
    if (after > BigInt(sector.max_out_per_day.amount)) return refused("policy", `${usd(after)} would pass the sector limit of ${usd(sector.max_out_per_day.amount)} out per day`);
  }
  return null;
}

export const decideStart = (o: OrbView, c: { assets: AssetList; mode: string }): EngineRefusal | null =>
  scope(o) ?? kind(o) ?? killed(o.kills, "start", "user") ?? policy(o, c.assets, c.mode, true);

export function decideExploration(o: OrbView): EngineRefusal | null {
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
    return refused("policy", `the orb is at its limit of ${usd(orb.max_out_per_day.amount)} out per day`);
  }
  if (sector.max_out_per_day && (o.sectorOutTodayUsd ?? 0n) >= BigInt(sector.max_out_per_day.amount)) {
    return refused("policy", `the sector is at its limit of ${usd(sector.max_out_per_day.amount)} out per day`);
  }
  return null;
}

export function decideEntry(o: OrbView, m: MissionView, mode: string, by: Who): EngineRefusal | null {
  if (m.state === "closed") return refused("mission", `mission ${m.id} is closed`);
  if (!isOneOf(MISSION_ENTERABLE, m.state)) return refused("mission", `mission ${m.id} is ${m.state}, so it can't enter`);
  if (m.unknownOpen) return refused("mission", `an open on ${assetsText(m.assets)} is unknown, so no new entry on that coin goes`);
  return scope(o) ?? killed(m.kills, "start", by) ?? policy(o, m.assets, mode, false, m.tradesInMission ?? 0);
}

export type CloseDecision = { refusal: EngineRefusal } | { closing: boolean; send: { cancel: string } | { close: bigint } | null };

export function decideClose(orb: { id: number; state: string }, m: MissionView, by: Who, partial?: bigint): CloseDecision {
  const no = (r: EngineRefusal): CloseDecision => ({ refusal: r });
  if (m.state === "closed") return no(refused("mission", `mission ${m.id} is closed`));
  if (!isOneOf(MISSION_HOLDING, m.state)) return no(refused("mission", `mission ${m.id} is ${m.state}, so it can't close`));
  if (orb.state === "archived") return no(refused("scope", `orb ${orb.id} is archived`));
  const k = killed(m.kills, partial === undefined ? "close" : "close_part", by);
  if (k) return no(k);
  if (m.kills.closesByYouOnly && by !== "user") return no(refused("kill", `only you can start a close here: ${m.kills.why.join("; ")}`));
  if (m.kills.level === "flatten") partial = undefined;
  if (partial !== undefined) {
    if (m.state !== "live") return no(refused("mission", `mission ${m.id} is ${m.state}, so it can't reduce`));
    if (partial <= 0n || partial > m.closable) return no(refused("policy", `only ${m.closable} is left to close`));
    return { closing: false, send: { close: partial } };
  }
  const closing = isOneOf(MISSION_CLOSABLE, m.state);
  if (m.stop) return { closing, send: m.stop.cancelAsked ? null : { cancel: m.stop.id } };
  return { closing, send: m.closable > 0n ? { close: m.closable } : null };
}

const cmpDec = (a: string, b: string): number => {
  const at = Math.max(places(a), places(b));
  const x = scaled(a, at);
  const y = scaled(b, at);
  return x < y ? -1 : x > y ? 1 : 0;
};

export function decideStop(
  o: OrbScope,
  m: MissionView,
  by: Who,
  requested?: bigint,
  move?: { triggerPrice: string; restingTrigger: string; currentPrice?: string | null; restingQty?: bigint },
): { refusal: EngineRefusal } | { qty: bigint } {
  const no = (r: EngineRefusal) => ({ refusal: r });
  if (m.state === "closed") return no(refused("mission", `mission ${m.id} is closed`));
  if (!isOneOf(MISSION_HOLDING, m.state)) return no(refused("mission", `mission ${m.id} is ${m.state}, so it can't close`));
  if (m.state !== "live") return no(refused("mission", `mission ${m.id} is ${m.state}, so it can't arm a stop`));
  const r = scope(o) ?? killed(m.kills, "arm_stop", by);
  if (r) return no(r);
  if (move) {
    if (!DECIMAL_RE.test(move.triggerPrice)) return no(refused("policy", `${move.triggerPrice} isn't a price`));
    if (!DECIMAL_RE.test(move.restingTrigger)) return no(refused("policy", `${move.restingTrigger} isn't a price`));
    if (move.currentPrice != null && !DECIMAL_RE.test(move.currentPrice)) return no(refused("policy", `${move.currentPrice} isn't a price`));
    if (cmpDec(move.triggerPrice, move.restingTrigger) < 0) {
      return no(refused("policy", `the new trigger ${move.triggerPrice} is further from the price than the resting ${move.restingTrigger}`));
    }
    if (cmpDec(move.triggerPrice, move.restingTrigger) === 0) return no(refused("policy", `the stop is already at ${move.restingTrigger}`));
    if (move.currentPrice != null && cmpDec(move.triggerPrice, move.currentPrice) >= 0) {
      return no(refused("policy", `trigger ${move.triggerPrice} is at or above the current price ${move.currentPrice}`));
    }
  }
  const effective = m.closable + (move?.restingQty ?? 0n);
  const qty = requested ?? effective;
  if (qty <= 0n) return no(refused("policy", "nothing is left to lock on this coin"));
  if (qty > effective) return no(refused("policy", `only ${effective} is left to lock on this coin`));
  return { qty };
}

export function settle(m: { state: MissionState }, position: bigint, busy: boolean, afterCloseFill = false): MissionState {
  if (m.state === "exploring" && position > 0n) return "live";
  if (m.state === "live" && position === 0n && !busy) return "closed";
  if (m.state === "closing" && position === 0n && !busy) return "closed";
  if (m.state === "closing" && position > 0n && !busy && !afterCloseFill) return "live";
  return m.state;
}

// ── In-memory Book for Studio replay ─────────────────────────────────────────

export type BookMission = { id: number; assets: AssetList; state: MissionState; position: bigint; inFlight: number };
export type Book = { orb: Omit<OrbView, "committed" | "openMissions">; missions: Map<number, BookMission>; next: number };

export type BookEvent =
  | { kind: "started"; assets: AssetList }
  | { kind: "sent"; mission: number; closing?: boolean }
  | { kind: "filled"; mission: number; opens: boolean; qty: bigint };

export function orbOf(book: Book): OrbView {
  const open = [...book.missions.values()].filter((m) => m.state !== "closed");
  return {
    ...book.orb,
    openMissions: open.filter((m) => isOneOf(MISSION_HOLDING, m.state)).length,
  };
}

export const missionOf = (m: BookMission): MissionView => ({
  id: m.id,
  assets: m.assets,
  state: m.state,
  position: m.position,
  closable: m.inFlight ? 0n : m.position,
  stop: null,
  kills: NO_KILLS,
});

export function apply(book: Book, e: BookEvent): BookMission {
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
