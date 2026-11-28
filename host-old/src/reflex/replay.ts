// The replay (build plan 6.10a, Q2): one composer instance and the venue, over the batch's
// recorded events, in a Bun Worker. The batch is posted in and the report posted out; a cancel
// is `worker.terminate()`. Fills and stops use the old engine's book and money terms (decision
// 20), except a stop reaches `firedInBar` in the shape the venue passes (`paper-core.js:376`),
// so a stop fires at its trigger inside the bar, never at the next open.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { composerThreshold, factVars, refuseOverThreshold } from "../composer/wasm";
import { canonicalHash, Money } from "@agentix/kernel";
import { apply, decideClose, decideStop, NO_KILLS, missionOf, Refused, type Book } from "../trading/engine";
import { ticketFiresAtOnce } from "../modes/triggers";
import { decimal, e18, firedInBar, firstTouched, losesMore, moneyOf, slipped, volumeCap } from "../threads/kit/fill.js";
import { scaled } from "../threads/market";
import { Amounts } from "@agentix/kernel";
import { type TradeJson } from "../modes";
import { decideStart } from "../trading/engine";
import { assetRules, doorQuestion, withBuffer, atRisk } from "../trading/instruments";
import { baseAmountOf, baseOf, checkTestable, Exit, readTrade, type Ticket } from "../modes";
import type { MoneyWire } from "@agentix/kernel";
import type { Instrument } from "../threads/market";
import type { Quote } from "../threads/market";
import { notional } from "../threads/kit/fill.js";
import { runPureTool } from "./pure-tools";

const SurfaceTools = z.looseObject({
  tools: z.record(z.string(), z.looseObject({ pure: z.boolean().optional() })).optional(),
});

function pureToolsOf(surface: string | null): Set<string> {
  const out = new Set<string>();
  if (!surface) return out;
  try {
    const parsed = SurfaceTools.safeParse(JSON.parse(surface));
    if (parsed.success && parsed.data.tools) {
      for (const [name, spec] of Object.entries(parsed.data.tools)) {
        if (spec.pure === true) out.add(name);
      }
    }
  } catch { /* invalid surface JSON handled by composer.load */ }
  return out;
}

type Unit = bigint;
const REPO_ROOT = join(import.meta.dir, "../../..");
const WASM_PATH = join(REPO_ROOT, "packages/composer/dist/composer.wasm");

type Link = {
  load(file: string, saved: string, surface: string, context?: string): string;
  take(event: unknown): string;
  next(): { answer: string; [k: string]: unknown };
  answer(answers: unknown): string;
};

/** The wasm calls, in the shape the spike harness used (composer_load/take/next). */
export async function makeInProcessInstance(): Promise<Link> {
  const bytes = readFileSync(WASM_PATH);
  const inst = (await WebAssembly.instantiate(bytes, {})).instance;
  const ex = inst.exports as Record<string, unknown> & {
    memory: WebAssembly.Memory;
    composer_alloc: (len: number) => number;
    composer_free: (ptr: number, len: number) => void;
  };
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const writeStr = (s: string): [number, number] => {
    const b = enc.encode(s);
    const p = ex.composer_alloc(b.length);
    new Uint8Array(ex.memory.buffer, p, b.length).set(b);
    return [p, b.length];
  };
  const readPacked = (packed: bigint): string => {
    const p = Number((packed >> 32n) & 0xffffffffn);
    const l = Number(packed & 0xffffffffn);
    const out = dec.decode(new Uint8Array(ex.memory.buffer, p, l));
    ex.composer_free(p, l);
    return out;
  };
  const call1 = (fn: string, a: string): string => {
    const [p, l] = writeStr(a);
    try {
      return readPacked((ex[fn] as (...a: unknown[]) => bigint)(p, l));
    } finally {
      ex.composer_free(p, l);
    }
  };
  const call3 = (fn: string, a: string, b: string, c: string): string => {
    const [p, l] = writeStr(a);
    const [q, m] = writeStr(b);
    const [r, n] = writeStr(c);
    try {
      return readPacked((ex[fn] as (...a: unknown[]) => bigint)(p, l, q, m, r, n));
    } finally {
      ex.composer_free(p, l);
      ex.composer_free(q, m);
      ex.composer_free(r, n);
    }
  };
  const call4 = (fn: string, a: string, b: string, c: string, d: string): string => {
    const [p, l] = writeStr(a);
    const [q, m] = writeStr(b);
    const [r, n] = writeStr(c);
    const [s, o] = writeStr(d);
    const target = z.custom<(...args: number[]) => bigint>((f) => typeof f === "function").parse(ex[fn]);
    try {
      return readPacked(target(p, l, q, m, r, n, s, o));
    } finally {
      ex.composer_free(p, l);
      ex.composer_free(q, m);
      ex.composer_free(r, n);
      ex.composer_free(s, o);
    }
  };
  const call0 = (fn: string): string => readPacked((ex[fn] as () => bigint)());
  return {
    load: (file, saved, surface, context) =>
      context !== undefined
        ? call4("composer_load_with_context", file, saved, surface, context)
        : call3("composer_load", file, saved, surface),
    take: (event) => call1("composer_take", JSON.stringify(event)),
    answer: (answers) => call1("composer_answer", JSON.stringify(answers)),
    next: () => JSON.parse(call0("composer_next")) as { answer: string; [k: string]: unknown },
  };
}

// Composer values are JSON numbers: String() of small values is scientific ("1e-8", "1.5e-7"),
// which no money schema accepts (e18 requires plain decimal text). Expand the exponent.
const decimalText = (v: number | string): string => {
  const t = typeof v === "string" ? v : String(v);
  if (!/[eE]/.test(t)) return t;
  const [mant, exp] = t.split(/[eE]/) as [string, string];
  const e = Number(exp);
  const neg = mant.startsWith("-");
  const m = neg ? mant.slice(1) : mant;
  const parts = m.split(".");
  const whole = parts[0] as string;
  const frac = parts[1] ?? "";
  const digits = whole + frac;
  const point = whole.length + e;
  if (point <= 0) return (neg ? "-" : "") + "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return (neg ? "-" : "") + digits + "0".repeat(point - digits.length);
  return (neg ? "-" : "") + digits.slice(0, point) + "." + digits.slice(point);
};
/** A coin quantity off an ask (number or string) in whole units of the qty asset, priced as the door-price. Excess
 * precision is a refusal, never rounded off (door-bridge.ts:68 unitsOf: a value with more places than the qty asset's
 * decimals is refused, never rounded). */
/** A resting order's trigger, as it was fitted: a stop's always has one. */
const triggerOf = (t: Ticket): string => ("trigger_price" in t && typeof t.trigger_price === "string" ? t.trigger_price : "");

function unitsOf(q: number | string, decimals: number, asset: string): bigint {
  // A small size comes out of the composer as a number like 1e-12: written out first, as the live door does
  // (door-bridge.ts unitsOf), or a test refuses what live sends.
  const text = decimalText(q);
  const [whole, frac = ""] = text.split(".");
  if (frac.length > decimals) throw new Refused("instrument", `${text} has more places than the ${decimals} decimals of ${asset}`);
  return scaled(text, decimals);
}
function venueStop(ticket: Ticket, closeSide: string): Record<string, unknown> {
  const t = ticket as unknown as { trigger_price?: string; side?: string };
  return { order_type: "stop", side: t.side ?? closeSide, trigger_price: t.trigger_price };
}

import { assetsSubject, type AssetList } from "../modes/assets";
import type { Rules } from "../trading/engine";
import type { Bar } from "./bars";
import type { Threshold } from "../composer/wasm";

const StreamFileSchema = z.looseObject({
  connections: z.record(z.string(), z.looseObject({
    room: z.string().optional(),
    last: z.number().optional(),
    wake: z.unknown().optional(),
  })).optional(),
});

const WakeEvery = z.looseObject({ every: z.string() });

/** Clock rooms the file explicitly subscribes to (via `room: "clock.<iv>"` or `wake: { every: "<iv>" }`). */
export function subscribedClockRooms(file: string): Set<string> {
  const out = new Set<string>();
  const parsed = StreamFileSchema.safeParse(JSON.parse(file));
  if (!parsed.success || !parsed.data.connections) return out;
  for (const c of Object.values(parsed.data.connections)) {
    if (c.room && c.room.startsWith("clock.")) out.add(c.room);
    const wake = WakeEvery.safeParse(c.wake);
    if (wake.success) out.add(`clock.${wake.data.every}`);
  }
  return out;
}

type EventStream = {
  kind: "data" | "clock" | "connection";
  room: string;
  peekTime(): number;
  take(id: string): BatchEvent;
};

/** Lazy k-way merge of compact bars, data, subscribed clock, and mission streams with per-room sliding windows
 * (build plan 10.1d, F22 / D1 part 1): zero full-history event array allocation, and no unsubscribed clock events. */
export function* streamBatchEvents(input: {
  file: string;
  interval: string;
  from: number;
  to: number;
  ms: number;
  bars: readonly Bar[];
  others: Record<string, { ms: number; bars: readonly Bar[] }>;
  data: Record<string, readonly Item[]>;
  thread: string;
  assets: AssetList;
  missions: readonly { at: number; mission: number }[];
  scoutRows?: readonly (BatchEvent & { kind: "connection" })[];
}): Generator<BatchEvent> {
  const parsed = StreamFileSchema.parse(JSON.parse(input.file));
  const subj = assetsSubject(input.assets);
  const lastOf = new Map<string, number>();
  for (const c of Object.values(parsed.connections ?? {})) {
    if (c.room) lastOf.set(c.room.replaceAll("{assets}", subj), c.last ?? 1);
  }
  const streams: EventStream[] = [];

  const addBarStream = (iv: string, history: { ms: number; bars: readonly Bar[] }) => {
    if (history.bars.length === 0) return;
    const room = `market.${input.thread}.${subj}.bar.${iv}`;
    const last = lastOf.get(room) ?? 1;
    const bars = history.bars;
    const stepMs = history.ms;
    let idx = 0;
    const window: { time: number; open: number; high: number; low: number; close: number; volume: number }[] = [];
    streams.push({
      kind: "data",
      room,
      peekTime: () => (idx < bars.length ? bars[idx]![0] + stepMs : Number.POSITIVE_INFINITY),
      take: (id) => {
        const b = bars[idx++]!;
        window.unshift({ time: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] });
        if (window.length > last) window.pop();
        return { kind: "data", id, room, time: b[0] + stepMs, visible_at: b[0] + stepMs, body: window.slice() };
      },
    });
  };

  addBarStream(input.interval, { ms: input.ms, bars: input.bars });
  for (const [iv, history] of Object.entries(input.others)) addBarStream(iv, history);

  for (const [role, items] of Object.entries(input.data)) {
    const room = parsed.connections?.[role]?.room ?? parsed.connections?.[`data_${role}`]?.room;
    if (!room || items.length === 0) continue;
    const last = lastOf.get(room) ?? 1;
    let idx = 0;
    const window: Record<string, number>[] = [];
    streams.push({
      kind: "data",
      room,
      peekTime: () => (idx < items.length ? items[idx]!.visible_at : Number.POSITIVE_INFINITY),
      take: (id) => {
        const item = items[idx++]!;
        window.unshift({ ...item.fields });
        if (window.length > last) window.pop();
        return { kind: "data", id, room, time: item.visible_at, visible_at: item.visible_at, body: window.slice() };
      },
    });
  }

  const clockRoom = `clock.${input.interval}`;
  if (subscribedClockRooms(input.file).has(clockRoom) && input.ms > 0 && input.from < input.to) {
    let t = input.from;
    streams.push({
      kind: "clock",
      room: clockRoom,
      peekTime: () => (t < input.to ? t : Number.POSITIVE_INFINITY),
      take: (id) => {
        const cur = t;
        t += input.ms;
        return { kind: "clock", id, room: clockRoom, time: cur, visible_at: cur };
      },
    });
  }

  if (input.missions.length > 0) {
    const sortedMissions = [...input.missions].sort((a, b) => a.at - b.at);
    let idx = 0;
    streams.push({
      kind: "connection",
      room: "",
      peekTime: () => (idx < sortedMissions.length ? sortedMissions[idx]!.at : Number.POSITIVE_INFINITY),
      take: (id) => {
        const m = sortedMissions[idx++]!;
        return { kind: "connection", id, connection: "mission", time: m.at, visible_at: m.at, body: { mission: m.mission } };
      },
    });
  }

  if (input.scoutRows && input.scoutRows.length > 0) {
    const rows = input.scoutRows;
    let idx = 0;
    streams.push({
      kind: "connection",
      room: "",
      peekTime: () => (idx < rows.length ? rows[idx]!.visible_at : Number.POSITIVE_INFINITY),
      take: () => rows[idx++]!,
    });
  }

  let seq = 0;
  while (true) {
    let bestIdx = -1;
    let bestTime = Number.POSITIVE_INFINITY;
    for (let i = 0; i < streams.length; i++) {
      const s = streams[i]!;
      const t = s.peekTime();
      if (t === Number.POSITIVE_INFINITY) continue;
      if (t < bestTime) {
        bestTime = t;
        bestIdx = i;
      } else if (t === bestTime && bestIdx >= 0) {
        const cur = streams[bestIdx]!;
        const cmp =
          s.room && cur.room
            ? s.room.localeCompare(cur.room)
            : s.kind.localeCompare(cur.kind);
        if (cmp < 0) bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    yield streams[bestIdx]!.take(`e${seq++}`);
  }
}

export const COSTS = ["fee_bps", "slippage_bps", "delay_ms", "volume_share_bps"] as const;
export type CostName = (typeof COSTS)[number];
export type Costs = Record<CostName, number>;
export type Item = { visible_at: number; fields: Record<string, number> };

/** One recorded thing for the replay, in visible order (plan 6.10a Q1). */
export type BatchEvent =
  | { kind: "data"; id: string; room: string; time: number; visible_at: number; body: unknown[] }
  | { kind: "clock"; id: string; room: string; time: number; visible_at: number }
  | { kind: "connection"; id: string; connection: string; time: number; visible_at: number; body: unknown };
/** What a replay runs over (plan 6.10a Q1): recorded bars plus rules, thresholds, costs and
 * window. It is the Composer file that says what opens now, not the old engine's blocks. */
export type Batch = {
  /** The trade's list, read from it by the host. */
  assets: AssetList;
  thread: string;
  /** What each entry opens: its mode's JSON. Every close and stop is its mode's close of it. */
  trade: TradeJson;
  bars: readonly Bar[];
  ms: number;
  first: number;
  others: Record<string, { ms: number; bars: readonly Bar[] }>; 
  data: Record<string, readonly Item[]>;
  fingerprint: string;
  rules: Rules;
  /** What the venue's thread declares, or the paper venue's rules for a thread that only serves prices. */
  allowed: { modes: readonly string[]; stop: boolean; oco: boolean; orderTypes?: Record<string, readonly string[]>; kinds: readonly string[] };
  instrument: Instrument;
  starting: MoneyWire[] | null;
  thresholds: Threshold[];
  /** Your price source's history of what a USD limit measures. Absent means nothing can price it. */
  usd: { asset: string; ms: number; bars: readonly Bar[] } | null;
  hasUsdLimit: boolean;
  recorded: [number, boolean][];
  /** Blocks that read what a test can't give, and how their need says they behave. */
  disarmed: { block: string; in_test: "pass" | "block"; why: string }[];
  gaps: string[];
  costs: Costs[];
  feeIn: "received" | "quote";
  values: Record<string, number>;
  sweep: Record<string, number>[];
  cost_sources: Partial<Record<CostName, string>>;
  /** The deployment's program for the replay, when the test replays a deployment (else none). */
  file: string | null;
  surface: string | null;
  /** Rooms from history, in visible_at order, plus the clock and mission connection events (Q1).
   * Omitted when compact bar inputs are sent to the worker to build events lazily (build plan 10.1d, F22 / D1). */
  events?: BatchEvent[];
  /** Compact inputs for worker-side lazy event building when `events` is omitted (build plan 10.1d, F22 / D1). */
  interval?: string;
  from?: number;
  to?: number;
  missions?: readonly { at: number; mission: number }[];
  dataTopics?: Record<string, string>;
  /** Journaled tool answers in the range, by cause. */
  toolAnswered: Record<string, { cause: string; at: number; connection: string; tool: string; answer: unknown }>;
  /** Journaled scout answers in the range, by cause. */
  scoutAnswered: Record<string, { cause: string; at: number; seq?: number; tool: string | null; input: unknown; mission?: number }[]>;
  /** Build plan 8.2b: disarm every scout go-ask as pass; named-value asks leave fidelity gaps. */
  scout_pass?: boolean;
  /** Build plan 10.1d (F21 / D2): exact unsupplied connections for composer load/run context (empty live). */
  unsupplied?: string[];
};
export type Ask = { id: string; mission: number; block: string; block_id?: string; to: string; body: unknown };

/** The replay's report: what the engine did with the batch (angles to the old report where comparable). */
export type ReplayReport = {
  costs: Costs;
  fills: Record<string, unknown>[];
  refused: { at: number; step: string; reason: string }[];
  unmatched: { at: number; connection: string; tool: string }[];
  kills: { at: number; id: string; level: "reduce" | "flatten"; change: "raised" | "lifted" }[];
  realized: Record<string, string>;
  fees: Record<string, string>;
  still_open: number;
  held_at_end: string;
  dust_left: number;
  /** 9.4b ties the run could not settle from smaller bars (guessed exits), named. */
  fidelity_gaps: string[];
  hash: string;
};

type Order = { mission: number; opens: boolean; side: string; left: Unit; notBefore: number; firstFill: boolean; filled: Unit; priceSum: bigint };
type Pending = { askId: string; to: string; order: Order };

async function replayCosts(batch: Batch, costs: Costs, link: Link): Promise<ReplayReport> {
  const { instrument, ms } = batch;
  const trade = readTrade(batch.trade);
  const { mode } = trade;
  // proves: a test of a mode with test: null is refused here, by name, before the engine runs it
  checkTestable(mode);
  const testFills = mode.test!.fills;
  let ticket: Ticket = trade.ticket;
  const quote = { asset: instrument.quote, decimals: batch.starting?.find((m) => m.asset === instrument.quote)?.decimals ?? 6 };
  const mv0 = mode.moves(ticket);
  const qty0 = { ...baseOf(mv0), amount: mv0.kind === "size" ? mv0.qty.amount : "0" };
  // The mode names the side that meets the ask and the side that meets the bid, in its own words.
  const toward = (t: Ticket) => (mode.meets(t) === "ask" ? testFills.openSide : testFills.closeSide);
  const held: Map<string, { amount: Unit; decimals: number }> | null = batch.starting ? new Map(batch.starting.map((m) => [m.asset, { amount: BigInt(m.amount), decimals: m.decimals }])) : null;
  const realized = new Amounts();
  const fees = new Amounts();
  const fills: Record<string, unknown>[] = [];
  const refused: { at: number; step: string; reason: string }[] = [];
  const unmatched: { at: number; connection: string; tool: string }[] = [];
  const kills: { at: number; id: string; level: "reduce" | "flatten"; change: "raised" | "lifted" }[] = [];
  const fidelity_gaps: string[] = [];
  let spent = 0n;
  let enteredAt = 0;
  let lastEventAt = 0;
  // The batch's recorded mission ids are what the composer reports and asks about, while the book numbers its own from 1 in start order. Keep the two in step so fills, door reports and branch-close lookups carry the recorded ids (decision 20); a book mission takes the recorded id of the next mission event taken before it.
  const pendingRecorded: number[] = [];
  const missionAlias = new Map<number, number>(); // book id -> recorded id
  const missionBook = new Map<number, number>(); // recorded id -> book id
  const recordedOf = (bookId: number) => missionAlias.get(bookId) ?? bookId;
  const noteMission = (recorded: number) => { pendingRecorded.push(recorded); };
  const book: Book = { orb: { id: 0, sectorId: 0, state: "connected", sectorActive: true, traders: 1, rules: batch.rules, kills: NO_KILLS }, missions: new Map(), next: 0 };
  const openMission = () => {
    for (const [id, m] of book.missions) {
      if (m.state !== "closed") return m;
      book.missions.delete(id);
    }
    return null;
  };
  const closing = (heldUnits: Unit, trigger?: string) => mode.close(ticket, { amount: String(heldUnits), asset: qty0.asset, decimals: qty0.decimals }, trigger === undefined ? undefined : { type: testFills.stopType, trigger_price: trigger });
  const sellable = (position: Unit) => baseAmountOf(mode.moves(mode.fit(closing(position), instrument, null, "close")));
  // Whole units back as the decimal string the door's reportOf makes (door-bridge.ts:76, decimalOf), at the instrument's quantity precision (decimal() is the e18 price formatter).
  const filledOf = (units: Unit): string => {
    const text = units.toString().padStart(qty0.decimals + 1, "0");
    const whole = text.slice(0, text.length - qty0.decimals);
    const frac = text.slice(text.length - qty0.decimals).replace(/0+$/, "");
    return frac ? `${whole}.${frac}` : whole;
  };

  let order: Order | null = null;
  // Resting stops, oldest first. Live admits several resting stops side by side (door.test.ts:899: two 0.7 asks on 1 held
  // refuse the second when the first already reserved the quantity; 0.7+0.299 both rest) — a replacement would silently
  // drop the first, so each is armed here separately and each fires on its own crossing bars, never on another's.
  // `oco`: an arm of an oco, which the door's resting stop (activeStop) never is.
  type ArmedStop = { kind: "stop" | "target" | "limit"; ticket: Ticket; ask: { id: string; to: string; mission: number }; nextBar: number; resting?: boolean; oco?: boolean };
  const stops: ArmedStop[] = [];
  // Reserved by an already-resting stop, for the admission check (door.test.ts:899: two 0.7 asks on 1 held refuse the
  // second when the first reserves the quantity).
  // Exits guard one position, and a stop and a take profit never compete: each kind reserves
  // against its own arms, so a stop and a resting take profit can coexist over the full position
  // (an OCO, or two same-kind exits over it, behave the same as live).
  const reservedBy = (mission: number) => stops.filter((s) => s.ask.mission === mission).reduce((sum, s) => sum + baseAmountOf(mode.moves(s.ticket)), 0n);
  // What every exit resting for the mission locks, each ask once: an oco's two arms are one order, locking its size once,
  // as the door counts every sell in flight against closable.
  const lockedBy = (mission: number) => {
    const once = new Map<string, Unit>();
    for (const s of stops) if (s.ask.mission === mission && !once.has(s.ask.id)) once.set(s.ask.id, baseAmountOf(mode.moves(s.ticket)));
    return [...once.values()].reduce((sum, n) => sum + n, 0n);
  };
  const reservedKind = (mission: number, kind: "stop" | "target" | "limit") => stops.filter((s) => s.ask.mission === mission && s.kind === kind).reduce((sum, s) => sum + baseAmountOf(mode.moves(s.ticket)), 0n);
  let dust = 0;
  const pending: Pending[] = [];

  const take = (event: unknown) => {
    const err = link.take(event);
    if (err) throw new Error(`composer refused an event: ${err}`);
  };
  const hasMissionEvent = batch.events !== undefined
    ? batch.events.some((e) => e.kind === "connection" && e.connection === "mission")
    : (batch.missions?.length ?? 0) > 0;
  const fileExplore = z.object({ explore: z.unknown().optional() }).safeParse(JSON.parse(batch.file ?? "{}")).data?.explore;
  const retiredMissions = new Set<number>();
  let autoMissionId = 1;
  /** Retire a closed mission in the replay composer (matching live host runtime.ts) so downstream exit lanes
   * never wake later and spam "has no trade to close". In a pure backtest (!hasMissionEvent) on a recurring
   * strategy (explore !== "once"), also start the next exploration mission so multi-trade backtests span the range. */
  const retireIfClosed = (bookMissionId: number): boolean => {
    const m = book.missions.get(bookMissionId);
    // openMission() deletes closed missions from book.missions during checkThresholds(), so !m also means closed.
    if (m && m.state !== "closed") return false;
    const rec = recordedOf(bookMissionId);
    if (retiredMissions.has(rec)) return true;
    retiredMissions.add(rec);
    take({ kind: "connection", id: `mission:closed:${rec}`, connection: "mission", body: { mission: rec, closed: true } });
    if (!hasMissionEvent && fileExplore !== "once") {
      autoMissionId += 1;
      noteMission(autoMissionId);
      take({ kind: "connection", id: `m${autoMissionId}`, connection: "mission", body: { mission: autoMissionId } });
    }
    return true;
  };

  const fill = (mission: number, opens: boolean, side: string, units: Unit, price: Unit, at: number, basis: string): { refused?: string } => {
    const s = moneyOf(mode.name)({ units, decimals: qty0.decimals, price, quoteDecimals: quote.decimals, side, words: testFills, feeBps: costs.fee_bps, feeIn: opens ? batch.feeIn : "quote" });
    if (held) {
      const payer = s.needsAsset === "quote" ? quote.asset : qty0.asset;
      if ((held.get(payer)?.amount ?? 0n) < s.needs) return { refused: `not enough ${payer}: this needs ${s.needs}, and ${held.get(payer)?.amount ?? 0n} is free` };
      held.set(qty0.asset, { amount: (held.get(qty0.asset)?.amount ?? 0n) + s.base, decimals: qty0.decimals });
      held.set(quote.asset, { amount: (held.get(quote.asset)?.amount ?? 0n) + s.quote, decimals: quote.decimals });
    }
    const feeAsset = s.feeAsset === "quote" ? quote : { asset: qty0.asset, decimals: qty0.decimals };
    const fee = { amount: String(s.fee), asset: feeAsset.asset, decimals: feeAsset.decimals };
    let pnl: { amount: string; asset: string; decimals: number } | undefined;
    if (opens) {
      spent += s.quote;
      void 0;
    } else {
      const position = openMission()?.position ?? units;
      const share = (spent * units) / (position > 0n ? position : units);
      pnl = { amount: String(s.quote + share), asset: quote.asset, decimals: quote.decimals };
      spent -= share;
      realized.add(Money.from(pnl));
    }
    if (s.fee !== 0n) fees.add(Money.from(fee));
    fills.push({ mission: recordedOf(mission), at, assets: batch.assets, side, qty: { ...qty0, amount: String(units) }, price: decimal(price), fee, ...(pnl ? { pnl } : {}), basis, simulated: true });
    apply(book, { kind: "filled", mission, opens, qty: opens ? s.base : units });
    // A fill changes the facts immediately; a threshold can be violated or lifted the moment it lands.
    checkThresholds(at + ms);
    return {};
  };
  void 0;
  const leaveDust = (mission: number) => {
    const m = book.missions.get(mission);
    if (!m || m.position === 0n) return;
    dust++;
    apply(book, { kind: "sent", mission, closing: true });
    apply(book, { kind: "filled", mission, opens: false, qty: m.position });
  };

  let usdAt = 0;
  // Thresholds, on what this run has done. It starts from nothing, since this is a question about
  // this strategy. The door refuses entries while one stands (engine killed()), and the report
  // records each raise/lift, like the old engine did.
  const standing = new Map<string, { level: "reduce" | "flatten"; why: string }>();
  // Thresholds ride a per-bar facts-change walk; factsRead keeps repeats from re-raising.
  let factsRead = "";
  const setKills = () => {
    const held = [...standing.values()];
    book.orb.kills = held.length ? { level: held.some((x) => x.level === "flatten") ? "flatten" as const : "reduce" as const, why: held.map((x) => x.why) } : NO_KILLS;
  };

  const facts = (): { open_missions: number; fills: number; realized: Record<string, string> } => ({ open_missions: openMission() ? 1 : 0, fills: fills.length, realized: realized.toRecord() });

  /** Run the batch's sector thresholds through the composer's threshold (decision 30), as of
   * the bar that just closed. A crash counts as violated, and names itself. A flatten closes
   * what is open and stands, as the old engine (decision 32's flatten arm). */
  const checkThresholds = (closesAt: number) => {
    const seen = JSON.stringify(facts());

    if (!batch.thresholds.length || seen === factsRead) return;
    factsRead = seen;
    const vars = factVars(facts());
    for (const t of batch.thresholds) {
      const r = composerThreshold(t.code, vars);
      const violated = r.outcome !== "quiet";
      const was = standing.has(t.id);
      if (violated && !was) {
        standing.set(t.id, { level: t.effect, why: r.outcome === "unknown" ? `threshold ${t.id} can't be evaluated: ${r.reason}` : `threshold ${t.id} is violated` });
        kills.push({ at: closesAt, id: t.id, level: t.effect, change: "raised" });
      } else if (!violated && was && t.effect === "reduce") {
        standing.delete(t.id);
        kills.push({ at: closesAt, id: t.id, level: t.effect, change: "lifted" });
      }
    }
    setKills();
    if (book.orb.kills.level === "flatten" && openMission()?.state === "live") {
      closeMission({ mission: openMission()!.id, id: "kill", to: "kill", body: { order: { side: testFills.closeSide, type: "market" } } } as unknown as Ask, openMission()!, undefined);
    }
  };

  // The book's USD measure, carried on the closesAt-tracked history, as priced does.
  type Measure = (i: Instrument, held: MoneyWire, venue: Quote | null) => { trade: Unit; committed: () => Unit; free: () => Unit; tradespace: () => Unit } | undefined;
  const measure = (closesAt: number): Measure => (i_, heldQ, venueQ) => {
    if (!batch.hasUsdLimit || !batch.usd) return undefined;
    const usdBars = batch.usd.bars;
    while (usdAt + 1 < usdBars.length && usdBars[usdAt + 1]![0] + batch.usd.ms <= closesAt) usdAt++;
    const price = usdBars[usdAt];
    if (!price || price[0] + batch.usd.ms > closesAt) return undefined;
    const worth = (m: { amount: Unit; decimals: number }) => notional(m.amount, m.decimals, e18(price[4]), 8, true); // priced's measure, as a USD price
    const risk = atRisk(i_, heldQ, venueQ);
    const committedSum = () => [...book.missions.values()].reduce((n, m) => n + worth({ amount: m.position, decimals: qty0.decimals }), 0n);
    const cash0 = held === null ? 0n : [...held].reduce((n, [asset, m]) => n + (asset === "fiat:usd" || asset === quote.asset ? (m.decimals <= 8 ? m.amount * 10n ** BigInt(8 - m.decimals) : m.amount / 10n ** BigInt(m.decimals - 8)) : worth({ amount: m.amount, decimals: m.decimals })), 0n);
    return { trade: withBuffer(worth({ amount: risk.amount, decimals: risk.decimals })), committed: committedSum, free: () => cash0 - committedSum(), tradespace: () => committedSum() };
  };

  /** The door admits a ticket like priced's ask() does, as of the latest closed bar. With `withStart`, a mission start is decided before and after (entry); a stop rests without starting anything. */
  const admit = async (t: number, forTrade: typeof trade, withStart: boolean) => {
    const bar = currentBar();
    const closesAt = bar[0] + ms;
    const view = () => ({ ...book.orb, openMissions: openMission() ? 1 : 0 });
    const start = { assets: batch.assets, mode: mode.name };
    const refuse = (r: ReturnType<typeof decideStart>) => {
      if (r) throw new Error(`refuse:${r.step}:${r.reason}`);
    };
    try {
      const answer = await doorQuestion({
        trade: forTrade,
        now: closesAt,
        before() {
          openMission();
          if (!withStart) return;
          refuse(decideStart({ ...view(), usd: { trade: 0n, committed: () => 0n, free: () => 2n ** 256n, tradespace: () => 0n } }, start));
        },
        rules: () => assetRules(instrument, { thread: batch.thread, assets: batch.assets, kinds: batch.allowed.kinds, modes: batch.allowed.modes, mode: mode.name, simulating: true }),
        venue: () => ({ bid: bar[4].toFixed(12), ask: bar[4].toFixed(12), as_of: closesAt }),
        measure: measure(closesAt),
        thresholds: async () => {
          await refuseOverThreshold(batch.thresholds, facts(), async (t, vars) => composerThreshold(t.code, vars));
          return "";
        },
        after(_, usd) {
          if (withStart) refuse(decideStart({ ...view(), ...(usd ? { usd } : {}) }, start));
        },
      });
      ticket = answer.ticket;
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const m = /^refuse:(scope|mission|kind|kill|policy):(.*)$/.exec(msg);
      const step = m?.[1] ?? "kind";
      const reason = m ? m[2]! : msg;
      refused.push({ at: t, step, reason });
      return false;
    }
  };

  /** A standalone stop's admission: the door's instrument question (thread, mode, assets) and the stop fit. No entry question, no mission start. */
  const admitStop = async (t: number, ticketForStop: Ticket) => {
    try {
      void ticketForStop;
      await assetRules(instrument, { thread: batch.thread, assets: batch.assets, kinds: batch.allowed.kinds, modes: batch.allowed.modes, mode: mode.name, simulating: true });
      return true;
    } catch (error) {
      refused.push({ at: t, step: "kind", reason: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };

  const currentBar = (): [number, number, number, number, number, number] => {
    let best: readonly [number, number, number, number, number, number] | undefined;
    for (const b of batch.bars) if (b[0] + ms <= lastEventAt || best === undefined) best = b as readonly [number, number, number, number, number, number];
    return (best ?? batch.bars[0]) as [number, number, number, number, number, number];
  };

/** The door's answer in the bridge's own shape (door-bridge.ts:23): a fill's price is a NUMBER, filled a decimal quantity. */
type DoorReply = { ask: string; status: string; filled?: string; price?: number; trade?: string; reason?: string };

  /** One door ask: an order opens (or closes, if it sells what is held); a stop rests; a close closes. The ASK's side/qty/type/price are honored, not the batch ticket's. */
  const doorAsk = async (ask: Ask): Promise<DoorReply> => {
    const body = ask.body as { order?: { side?: string; type?: string; qty?: number | string; price?: number | string; trigger_price?: number | string; stop_loss?: { trigger_price?: number | string; price?: number | string } }; close?: unknown; trades?: string[]; replace?: boolean };
    // The mode's own fields from the batch trade, overwriting only what this ask actually names, including the bracket
    // (door-bridge:156 carries a stop as stop_loss: bracket(...) — so the door's strict entry fit sees an attached trigger
    // and spot.ts:91 refuses off-tick values instead of rounding them).
    const askTradeJson = (fragment: { side?: string; qty?: number | string; type?: string; price?: number | string; trigger_price?: number | string; stop_loss?: { trigger_price?: number | string; price?: number | string }; take_profit?: { trigger_price?: number | string; price?: number | string } }): Record<string, unknown> => {
      const base = (batch.trade as Record<string, Record<string, unknown>>)[mode.name]!;
      const frag: Record<string, unknown> = { ...base, ...(fragment.side !== undefined ? { side: fragment.side } : {}), ...(fragment.type !== undefined ? { type: fragment.type } : {}) };
      // `"held"` is sized below, from what the owner holds, as the door sizes it (spot rule 8).
      if (fragment.qty !== undefined && fragment.qty !== "held") frag.qty = { amount: String(unitsOf(fragment.qty, qty0.decimals, qty0.asset)), asset: qty0.asset, decimals: qty0.decimals };
      if (fragment.price !== undefined) frag.price = decimalText(fragment.price);
      if (fragment.trigger_price !== undefined) frag.trigger_price = decimalText(fragment.trigger_price);
      // leg fields are formula products in the composer (numbers), so every money field is stringified
      // for the mode schema — a numeric price never reaches tick validation as a number.
      if (fragment.stop_loss !== undefined) frag.stop_loss = { ...fragment.stop_loss, trigger_price: decimalText(fragment.stop_loss.trigger_price ?? "0"), ...(fragment.stop_loss.price !== undefined ? { price: decimalText(fragment.stop_loss.price) } : {}) };
      if (fragment.take_profit !== undefined) frag.take_profit = { ...fragment.take_profit, trigger_price: decimalText(fragment.take_profit.trigger_price ?? "0"), ...(fragment.take_profit.price !== undefined ? { price: decimalText(fragment.take_profit.price) } : {}) };
      return frag;
    };
    if (body.order) {
      // Universal mode-agnostic `type: "close"` maps to the mode's market close order in replay.
      if (body.order.type === "close") {
        body.order = { ...body.order, type: "market", side: testFills.closeSide };
      }
      const orderType = body.order.type;
      const isStopType = orderType === testFills.stopType || orderType === "stop_loss_limit";
      const isTargetType = orderType === "take_profit" || orderType === "take_profit_limit";
      const isLimitClose = orderType === "limit" && body.order.side === testFills.closeSide;
      if (isStopType || isTargetType || orderType === "oco" || isLimitClose) {
        // Resting exits (stops, take profits, ocos, and limit-type sells: build plan 9.4e): admitted without
        // the entry question, checked against the thread's declared order types, fitted, and rested in `stops`.
        let asked;
        try { asked = readTrade({ [mode.name]: askTradeJson(body.order) }); }
        catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          const step = error instanceof Refused ? error.step : "instrument";
          refused.push({ at: lastEventAt, step, reason });
          return { ask: ask.id, status: "refused", reason };
        }
        const declaredTypes = batch.allowed.orderTypes?.[mode.name];
        const declared = declaredTypes
          ? declaredTypes.includes(orderType!)
          : orderType === "oco"
            ? batch.allowed.oco
            : orderType === testFills.stopType || orderType === "take_profit"
              ? batch.allowed.stop
              : true;
        if (!declared) {
          const reason = `${batch.thread} doesn't declare ${orderType} orders`;
          refused.push({ at: lastEventAt, step: "kind", reason });
          return { ask: ask.id, status: "refused", reason };
        }
        if (!(await admitStop(lastEventAt, asked.ticket))) return { ask: ask.id, status: "refused", reason: refused[refused.length - 1]?.reason ?? "the door said no" };
        // The exit's owner is the asking mission: the live bridge hands it to armStop/close (door-bridge.ts), so the
        // size is judged against that mission's own open position (never whichever mission is open in the book). Note the
        // lookup never falls back to the raw ask.mission: a recorded mission id can collide with a DIFFERENT book mission's
        // internal id (recorded 1 vs mission 7's book id 1) and sell the wrong position.
        const owner = ask.mission !== undefined
          ? (missionBook.has(ask.mission) ? (book.missions.get(missionBook.get(ask.mission)!) ?? null) : null)
          : openMission();
        if (!owner) {
          const reason = `mission ${ask.mission ?? ""} has no trade to stop`;
          refused.push({ at: lastEventAt, step: "mission", reason });
          return { ask: ask.id, status: "refused", reason };
        }
        // The exit's size is admitted like live's decideStop (engine.ts:224), counted raw before the fit so a zero or
        // oversized stop is refused, never rested as a done/zero-fill: the door refuses those. It is counted against the
        // owner's closable, like live admission allows (missionOf.closable: nothing in flight), net of what a resting stop of
        // ITS OWN KIND has already reserved (door.test.ts:899: a second ask that would exceed the closable is refused).
        // A stop and a resting take profit of the same position are alternatives (an OCO): each kind's pool guards the whole
        // position, so a stop and a take profit may both rest over it, never double-counting one lock.
        const closable = owner.state === "live" ? owner.position : 0n;
        // `"held"` over a resting stop, as the door does it: a stop or stop_loss_limit is a move (door rule 27,
        // decideStop's rule 28 checks) of the one resting stop, its lock counted again, and it is taken off only once
        // the new one fits; a limit, take profit, take_profit_limit, or oco is a sized close, which the door refuses
        // while a stop rests (decideClose, engine.ts), and the stop stays. Numeric exits keep their pools.
        let replaced: (typeof stops)[number] | undefined;
        if (body.order.qty === "held" || body.replace === true) {
          // The door's resting stop (activeStop): a stop_loss, stop_loss_limit, or oco's stop arm of the mission, oldest first.
          const resting = stops.filter((s) => s.ask.mission === owner.id && s.kind === "stop");
          if (resting.length && !isStopType && body.order.qty === "held") {
            const reason = "a stop is resting; close the whole position or cancel it first";
            refused.push({ at: lastEventAt, step: "mission", reason });
            return { ask: ask.id, status: "refused", reason };
          }
          if (resting.length && isStopType) {
            replaced = resting[0]!;
            const restingTrigger = triggerOf(replaced.ticket);
            const d = decideStop(book.orb, missionOf(owner), "composer", undefined, { triggerPrice: decimalText(body.order.trigger_price ?? "0"), restingTrigger, currentPrice: String(currentBar()[4]), restingQty: baseAmountOf(mode.moves(replaced.ticket)) });
            if ("refusal" in d) {
              refused.push({ at: lastEventAt, ...d.refusal });
              return { ask: ask.id, status: "refused", reason: d.refusal.reason };
            }
          }
        }
        // A trigger on the wrong side of the price now would fire at once: refused, by name, before any lock is counted,
        // as live refuses it (modes/spot/order-types, stop-loss and take-profit "Refused when"; the door's armStop checks
        // it before admitStop). Plain limit sells carry no trigger and return null here.
        const atOnce = ticketFiresAtOnce(asked.ticket, testFills.closeSide, String(currentBar()[4]));
        if (atOnce) {
          refused.push({ at: lastEventAt, step: "policy", reason: atOnce });
          return { ask: ask.id, status: "refused", reason: atOnce };
        }
        // An oco arms both kinds at once, so it is judged against both pools, whichever is deeper.
        const reserved = isTargetType ? reservedKind(owner.id, "target")
          : isLimitClose ? reservedKind(owner.id, "limit")
          : orderType === "oco" ? (reservedKind(owner.id, "stop") > reservedKind(owner.id, "target") ? reservedKind(owner.id, "stop") : reservedKind(owner.id, "target"))
          : reservedKind(owner.id, "stop") - (replaced ? baseAmountOf(mode.moves(replaced.ticket)) : 0n);
        // `"held"`: what is left to lock, the door's unsized stop, floored onto the lot by the fit below (admitStopInner).
        const held = body.order.qty === "held";
        // Live counts every sell in flight against the trade's closable, a resting take profit or limit too; a move gets back
        // what the stop it replaces locked.
        const heldRoom = closable - lockedBy(owner.id) + (replaced ? baseAmountOf(mode.moves(replaced.ticket)) : 0n);
        if (held) asked = readTrade({ [mode.name]: { ...askTradeJson(body.order), qty: { ...qty0, amount: String(heldRoom > 0n ? heldRoom : 0n) } } });
        const requested = baseAmountOf(mode.moves(asked.ticket));
        if (requested <= 0n) {
          refused.push({ at: lastEventAt, step: "policy", reason: "nothing is left to lock on this coin" });
          return { ask: ask.id, status: "refused", reason: "nothing is left to lock on this coin" };
        }
        if (!held && requested > closable - reserved) {
          refused.push({ at: lastEventAt, step: "policy", reason: `only ${closable - reserved} is left to lock on this coin` });
          return { ask: ask.id, status: "refused", reason: `only ${closable - reserved} is left to lock on this coin` };
        }
        let fitted: Ticket;
        try {
          // an oco has no single trigger to fit (its triggers rest nested: the arming below fits each arm)
          fitted = orderType === "oco" ? asked.ticket : mode.fit(asked.ticket, instrument, null, isLimitClose ? "close" : "stop", held ? "held" : true);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          const step = error instanceof Refused ? error.step : "instrument";
          refused.push({ at: lastEventAt, step, reason });
          return { ask: ask.id, status: "refused", reason };
        }
        // The new stop fits, so the one it replaces comes off now (door rule 27: the cancel, then the new stop).
        // When replacing an oco, both its stop and target legs are cancelled together.
        if (replaced) {
          if (replaced.oco) {
            for (let i = stops.length - 1; i >= 0; i--) {
              if (stops[i]!.ask.id === replaced.ask.id && stops[i]!.oco) stops.splice(i, 1);
            }
          } else {
            stops.splice(stops.indexOf(replaced), 1);
          }
        }
        // A stop/stop_loss_limit arms a stop, a take_profit/take_profit_limit a target, a limit sell a resting limit,
        // and the bracket (oco) both stop and target — one ask, one lock, two armed entries whose tie the charge settles.
        if (isLimitClose) {
          stops.push({ kind: "limit", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), resting: true });
        } else if (isTargetType) {
          stops.push({ kind: "target", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar() });
        } else if (orderType === "oco") {
          const oco = fitted as unknown as { stop_loss?: { trigger_price?: string; price?: string }; take_profit?: { trigger_price?: string; price?: string } };
          // Both arms are fitted inside the refusal handler first, and only then is either rested:
          // an off-tick arm refuses the whole ask instead of leaving the other arm resting.
          const arms: { kind: "stop" | "target"; ticket: Ticket }[] = [];
          try {
            const legFit = (kind: "stop" | "target", price: string | undefined, att: { trigger_price?: string } | undefined): Ticket => mode.fit({ ...(fitted as unknown as Record<string, unknown>), type: kind === "stop" ? (price !== undefined ? "stop_loss_limit" : "stop_loss") : (price !== undefined ? "take_profit_limit" : "take_profit"), trigger_price: decimalText(att?.trigger_price ?? "0"), ...(price !== undefined ? { price } : {}) } as never, instrument, null, "stop", held ? "held" : true);
            if (oco.stop_loss) arms.push({ kind: "stop", ticket: legFit("stop", oco.stop_loss.price, oco.stop_loss) });
            if (oco.take_profit) arms.push({ kind: "target", ticket: legFit("target", oco.take_profit.price, oco.take_profit) });
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            const step = error instanceof Refused ? error.step : "instrument";
            refused.push({ at: lastEventAt, step, reason });
            return { ask: ask.id, status: "refused", reason };
          }
          for (const a of arms) stops.push({ kind: a.kind, ticket: a.ticket, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), oco: true });
        } else {
          stops.push({ kind: "stop", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar() });
        }
        return { ask: ask.id, status: "resting", filled: "0" };
      }
      const live = openMission();
      // To close is the ask side that meets the bid, in the mode's words (door-bridge.ts:200: never a side's name).
      if (body.order.side === testFills.closeSide) {
        // A market sell exits the ASK's mission (the live door routes it to the asking mission's own close; it never takes
        // whichever mission is open in the book — that would sell mission 7's position on mission 1's ask).
        const owner = ask.mission !== undefined
          ? (missionBook.has(ask.mission) ? (book.missions.get(missionBook.get(ask.mission)!) ?? null) : null)
          : openMission();
        const m = owner && owner.state === "live" && owner.position > 0n ? owner : null;
        if (!m) {
          const reason = `mission ${ask.mission ?? ""} has no trade to close`;
          refused.push({ at: lastEventAt, step: "mission", reason });
          return { ask: ask.id, status: "refused", reason };
        }
        // A "held" sell over a resting stop is admitted as the door admits it, before the replay sells anything at market:
        // resting order types were already handled above; here a market sale is the whole close, which takes the stop off first.
        const resting = body.order.qty === "held" ? stops.filter((s) => s.ask.mission === m.id && s.kind === "stop") : [];
        if (resting.length && body.order.type !== "market") {
          const reason = "a stop is resting; close the whole position or cancel it first";
          refused.push({ at: lastEventAt, step: "mission", reason });
          return { ask: ask.id, status: "refused", reason };
        }
        return closeMission(ask, m, body.order);
      }
      if (live) {
        refused.push({ at: lastEventAt, step: "scope", reason: "a trade is already open" });
        return { ask: ask.id, status: "refused", reason: "a trade is already open" };
      }
      let asked;
      try { asked = readTrade({ [mode.name]: askTradeJson(body.order) }); }
      catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const step = error instanceof Refused ? error.step : "instrument";
        refused.push({ at: lastEventAt, step, reason });
        return { ask: ask.id, status: "refused", reason };
      }
      // A market buy by a set amount of the quote coin can't be replayed: the base amount is unknown until a fill.
      if (mode.moves(asked.ticket).kind === "spend") {
        const reason = "the replay can't size a spend-sized order";
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason };
      }
      // An attached stop rests with the entry (door-bridge:156 places it as `stop_loss: bracket(...)` on the ticket).
      // Live fits it with asked:true (door.ts:369): a bracket the asker wrote must sit on the tick, else the WHOLE entry
      // is refused (step instrument) — the entry never rests. Validated before admit() so a refusal leaves the book clean.
      const attachedStop = body.order.stop_loss?.trigger_price;
      let fittedStop: Ticket | null = null;
      try {
        fittedStop = attachedStop !== undefined ? mode.fit(mode.close(asked.ticket, { ...baseOf(mode.moves(asked.ticket)), amount: String(baseAmountOf(mode.moves(asked.ticket))) }, { type: testFills.stopType, trigger_price: decimalText(attachedStop) }), instrument, null, "stop", true) : null;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const step = error instanceof Refused ? error.step : "instrument";
        refused.push({ at: lastEventAt, step, reason });
        return { ask: ask.id, status: "refused", reason };
      }
      if (!(await admit(lastEventAt, asked, true))) return { ask: ask.id, status: "refused", reason: refused[refused.length - 1]?.reason ?? "the door said no" };
      const m = apply(book, { kind: "started", assets: batch.assets });
      // The book numbers its own missions from 1 in start order; the batch's recorded ids (what the composer reports and asks about) are what the ask itself carries, so alias by it, never by start order.
      const noted = ask.mission;
      missionAlias.set(m.id, noted);
      missionBook.set(noted, m.id);
      spent = 0n;
      apply(book, { kind: "sent", mission: m.id });
      const o: Order = { mission: m.id, opens: true, side: toward(asked.ticket), left: baseAmountOf(mode.moves(asked.ticket)), notBefore: lastEventAt + costs.delay_ms, firstFill: true, filled: 0n, priceSum: 0n };
      if (attachedStop !== undefined) stops.push({ kind: "stop", ticket: fittedStop!, ask: { id: `stop_${ask.id}`, to: ask.to, mission: m.id }, nextBar: containingBar() });
      order = o;
      pending.push({ askId: ask.id, to: ask.to, order: o });
      return { ask: ask.id, status: "resting", filled: "0" };
    }
    if (body.close !== undefined) {
      const named = ask.mission !== undefined ? (missionBook.has(ask.mission) ? (book.missions.get(missionBook.get(ask.mission)!) ?? null) : null) : openMission();
      const m = named && named.state !== "closed" ? named : null;
      if (m && body.trades !== undefined && !body.trades.map((t) => missionBook.get(Number(t)) ?? -1).includes(m.id)) {
        refused.push({ at: lastEventAt, step: "scope", reason: `the branch close names no trade ${m.id}` });
        return { ask: ask.id, status: "refused", reason: `the branch close names no trade ${m.id}` };
      }
      if (m) return closeMission(ask, m, body.order);
      refused.push({ at: lastEventAt, step: "scope", reason: "nothing is open to close" });
      return { ask: ask.id, status: "refused", reason: "nothing is open to close" };
    }
    refused.push({ at: lastEventAt, step: "kind", reason: "the venue got an ask it can't read" });
    return { ask: ask.id, status: "refused", reason: "the venue got an ask it can't read" };
  };

  /** Charge the armed stop against the bar at `index`. The walk evaluates a bar only once it has closed (a stop is never delivered on a bar's full range before its close; a stop armed mid-bar is still charged to its containing bar); returns false when an open order or a not-yet-live mission blocks it, so the same bar retries on the next walk. */
  // The resting snapshot each bar's charges inherit: captured lazily before the first charge at an
  // index, before the pair gate's own armFire flips `resting`. The residual activation a price leg
  // enters the bar with — resting from an EARLIER bar — seeds the ordinal scan (the tie descent
  // must see it as executable from minute 1); the gate's touch inside THIS bar is re-derived by the
  // scan itself, trip by trip, never inherited from a parent latch.
  let snapIdx = -1;
  let snap = new Map<ArmedStop, boolean>();
  const fireStopUnderBar = (entry: ArmedStop, index: number): boolean => {
    // The arm's mission must be live and no order may be in flight: a tie bar that lands while the
    // entry is pending leaves both exits standing for the next bar instead of firing blind.
    const owner0 = book.missions.get(entry.ask.mission);
    if (!owner0 || owner0.state !== "live" || order) return false;
    if (index !== snapIdx) {
      snapIdx = index;
      snap = new Map(stops.map((s) => [s, s.resting === true]));
    }
    // A stop and a take profit both inside one bar settle from smaller bars (9.4b), coarse
    // before fine. Both entries of one mission armed for the same bar, each touched by it,
    // walk the smaller intervals until one splits the tie; with none to read, the exit that
    // loses more wins and the run says so in fidelity_gaps.
    // A tie is judged on the bar being charged, both levels against the same one (index).
    const ticketPrice = (t: Ticket): string | undefined => z.looseObject({ price: z.string().optional() }).safeParse(t).data?.price;
    const triggerOf = (e: ArmedStop) => e.kind === "limit" ? (ticketPrice(e.ticket) ?? "0") : ((venueStop(e.ticket, testFills.closeSide) as Record<string, string>).trigger_price ?? "0");
    // A resting leg's fire in `bar`: plain legs (stop_loss and take_profit) become market orders
    // once fired (take-profit.mdx rule 3), so both apply bar-open gap (open if already past the
    // trigger, else trigger) and adverse slippage at the caller. A leg carrying a limit price rests
    // at its limit once its trigger is touched (or immediately for a plain `limit` sell), and stays
    // resting: it fires only when a bar reaches the limit price too, at the kit's limit fill (slippage
    // applied and capped there — the caller must not slip it again, or a sell would fill below its limit).
    // The fired state latches across bars: the venue holds the resting limit and executes when a later bar
    // reaches the limit, even if the trigger is never touched again (the trigger gated the activation, not every bar's execution).
    const armFire = (e: ArmedStop, bar = batch.bars[index]!): bigint | null => {
      const price = ticketPrice(e.ticket);
      if (e.kind === "limit") {
        return firedInBar({ order_type: "limit", side: toward(e.ticket), price }, bar, costs.slippage_bps, testFills);
      }
      const trig = e18(triggerOf(e));
      const isClose = toward(e.ticket) === testFills.closeSide;
      const touched = e.kind === "target"
        ? (isClose ? e18(bar[2]) >= trig : e18(bar[3]) <= trig)
        : firedInBar(venueStop(e.ticket, testFills.closeSide), bar, 0, testFills) !== null;
      if (price === undefined) {
        if (!touched) return null;
        if (e.kind === "target") {
          const open = e18(bar[1]);
          return isClose ? (open >= trig ? open : trig) : (open <= trig ? open : trig);
        }
        return firedInBar(venueStop(e.ticket, testFills.closeSide), bar, 0, testFills)!;
      }
      if (!touched && !e.resting) return null;
      e.resting = true;
      return firedInBar({ order_type: "limit", side: toward(e.ticket), price }, bar, costs.slippage_bps, testFills);
    };
    const stopFires = (e: ArmedStop) => armFire(e) !== null;
    const targetFires = (e: ArmedStop) => armFire(e) !== null;
    // The winner's own sibling (same ask — the OCO pair shares one ask id) outranks the first
    // opposite-kind arm on the mission: cancelling another order's sibling leaves real protection armed.
    // A cross-ask counterpart must have no same-ask sibling either, or its own pair would be charged
    // away under it (OCO rule 1: an order's sibling is cancelled with it, and only with it).
    // The entry's own sibling is found regardless of its `nextBar`: an OCO arm that already advanced
    // past this bar still forbids cross-ask pairing for this entry (its pair is itself, never another
    // ask's arm). The converter's separate t_stop and t_target asks share no ask id — neither arm has
    // an OCO sibling, so they alone can tie cross-ask.
    const hasOcoSibling = (e: ArmedStop) => stops.some((o) => o !== e && o.ask.id === e.ask.id && o.kind !== e.kind);
    const own = stops.find((s) => s !== entry && s.kind !== entry.kind && s.ask.id === entry.ask.id && s.ask.mission === entry.ask.mission);
    let pair: ArmedStop | undefined = own && own.nextBar <= index ? own : undefined;
    if (!pair && !hasOcoSibling(entry)) {
      pair = stops.find((s) => s !== entry && (entry.kind === "stop") !== (s.kind === "stop") && s.ask.mission === entry.ask.mission && s.nextBar <= index && !hasOcoSibling(s));
    }
    const stopEntry = entry.kind === "stop" ? entry : pair?.kind === "stop" ? pair : undefined;
    const targetEntry = stopEntry === entry ? pair : entry;
    if (pair && stopEntry && targetEntry && stopFires(stopEntry) && targetFires(targetEntry)) {
      const stopTicket = stopEntry.ticket;
      const trigger = triggerOf(stopEntry);
      const targetLevel = triggerOf(targetEntry);
      const stopIsLow = e18(trigger) <= e18(targetLevel);
      const lo = stopIsLow ? trigger : targetLevel;
      const hi = stopIsLow ? targetLevel : trigger;
      const closesAt = batch.bars[index]![0] + ms;
      const smaller = Object.entries(batch.others ?? {}).filter(([, o]) => o.ms < ms).sort((a, b) => b[1].ms - a[1].ms);
      let first: "low" | "high" | null = null;
      for (const [, o] of smaller) {
        first = firstTouched(o.bars.filter((r) => r[0] >= batch.bars[index]![0] && r[0] < closesAt), lo, hi);
        if (first) break;
      }
      let takeStop = first === null ? losesMore(trigger, targetLevel, toward(stopTicket), testFills) === "a" : (first === "low") === stopIsLow;
      let es: number | null = null, et: number | null = null;
      // Set when the price-leg ordinal truly cannot split (same execution minute, or no finer
      // executor found at all): the winner is then the limit leg whose usable fill loses more,
      // and the guess is flagged rather than silent.
      let guessed = false;
      // A price-carrying operand beats a trigger touch it cannot execute: when either leg carries a
      // limit price, rank the legs by the first smaller bar each can actually execute in (the
      // engaged-runtime rule), not by who touches its level first. A tie at the trigger with an
      // unexecutable limit never beats an executable stop. Both entries already passed the pair
      // gate, so each is executable somewhere in this bar; when their earliest executor differs,
      // the earlier executor wins and the other cancels.
      if ((stopEntry.ticket as { price?: string }).price !== undefined || (targetEntry.ticket as { price?: string }).price !== undefined) {
        // Ordinal scan per leg, descending the smaller intervals coarse to fine (the 9.4b tie
        // rule in replay form): walk the trip/latch minute by minute inside one bar. Comparing the
        // first executable bar across ALL granularities at once would lump minutes 1 and 2 of a
        // 15-minute bar into the same coarse timestamp — a leg executed at minute 1 of a straddling
        // 15m bar must still beat one executed at minute 2, which only the 1m grid can tell. So
        // each granularity only decides when it splits the two legs' execution bars distinctly; an
        // unresolvable shared bar narrows the window and descends finer. The latch CROSSES the
        // descent: a leg that trips in a coarse prefix bar and rests there (the common trigger-then-limit
        // shape) stays active for the finer scan that narrows into its window — discarding it
        // would make the leg fail to execute at the very minute where its resting limit is reached.
        // (Sharing armFire here instead would leak the parent-bar gate latch into minute 1; the
        // snapshot seeds each leg, and trips inside the window accumulate per-leg.)
        const execIn = (e: ArmedStop, o: { ms: number; bars: readonly Bar[] }, lo: number, hi: number, armed0: boolean): { t: number | null; armed: boolean } => {
          let armed = armed0 || e.kind === "limit";
          const price = ticketPrice(e.ticket);
          for (const b of o.bars) {
            if ((b[0] as number) < lo || (b[0] as number) >= hi) continue;
            if (e.kind === "limit") {
              if (firedInBar({ order_type: "limit", side: toward(e.ticket), price }, b, costs.slippage_bps, testFills) !== null) return { t: b[0] as number, armed: true };
              continue;
            }
            const triggered = e.kind === "target"
              ? (toward(e.ticket) === testFills.closeSide ? e18(b[2]) >= e18(triggerOf(e)) : e18(b[3]) <= e18(triggerOf(e)))
              : firedInBar(venueStop(e.ticket, testFills.closeSide), b, 0, testFills) !== null;
            if (price === undefined) { if (triggered) return { t: b[0] as number, armed }; continue; }
            if (!triggered && !armed) continue;
            armed = true;
            if (firedInBar({ order_type: "limit", side: toward(e.ticket), price }, b, costs.slippage_bps, testFills) !== null) return { t: b[0] as number, armed };
          }
          return { t: null, armed };
        };
        let lo = batch.bars[index]![0], hi = closesAt;
        let armS = snap.get(stopEntry) === true, armT = snap.get(targetEntry) === true;
        for (const [, o] of smaller) {
          const a = execIn(stopEntry, o, lo, hi, armS);
          const b = execIn(targetEntry, o, lo, hi, armT);
          if (a.t === null && b.t === null) continue;
          es = a.t; et = b.t;
          if (es !== null && et !== null && es !== et) break;
          // Only one leg executed at this granularity (e.g. incomplete coarse bars): keep the
          // parent window whole so finer bars can still find the other leg elsewhere in the bar.
          if (es === null || et === null) continue;
          // Unresolved at this granularity (both executed in the same coarse bar): narrow into
          // the shared bar and descend. The carried prefix is the activation strictly BEFORE the
          // narrowed window (trips inside the window re-derive at the finer granularity) — coarse
          // scans trip on lumped bars whose evidence doesn't localize, so inheriting them as
          // minute-level activation would pre-arm a leg in minute 1 that fires only at minute 3.
          // Trips strictly before the window keep their implication (a coarse trip in a prefix bar
          // localizes a trip before the window at every finer granularity: bars nest).
          const win = es;
          armS = execIn(stopEntry, o, lo, win, armS).armed;
          armT = execIn(targetEntry, o, lo, win, armT).armed;
          hi = win + o.ms; lo = win;
        }
        if (es !== null && et !== null && es !== et) takeStop = es < et;
        else if ((es !== null) !== (et !== null)) {
          // Only one leg executed in the available finer bars: pick the sole executable leg and
          // flag the guess rather than falling back silently to trigger-only firstTouched.
          takeStop = es !== null;
          guessed = true;
        } else if (es === et) {
          // An execution tie on the available grid (same minute, or no finer bar distinguishes):
          // the earlier trigger doesn't decide it — the leg whose usable fill loses more does,
          // and the report names the guess per the venue rule (a fill bettered by the worse
          // limit would have priced higher than the trigger that beat it).
          const stopFire = armFire(stopEntry), targetFire = armFire(targetEntry);
          if (stopFire !== null && targetFire !== null) takeStop = losesMore(decimal(stopFire), decimal(targetFire), toward(stopTicket), testFills) === "a";
          guessed = true;
        }
      }
      // The guessed-exit warning belongs to the execution-tie / no-scan-split case only: when
      // the ordinal split the executions (or the coarser firstTouched did), nothing was guessed.
      if (guessed || (first === null && !(es !== null && et !== null && es !== et))) fidelity_gaps.push("A stop and a take profit were both inside one bar, and the engine had no smaller bars of the coin to read: it filled whichever exit loses more.");
      const owner = owner0;
      if (owner) {
        const winning = takeStop ? stopEntry : targetEntry;
        const winnerAsk = winning.ask;
        // The winning exit sells its own fitted quantity, bounded by what the position holds.
        const winnerUnits = baseAmountOf(mode.moves(winning.ticket));
        const units = winnerUnits < sellable(owner.position) ? winnerUnits : sellable(owner.position);
        // The winner's fire: a price-carrying winner settles at kit's limit fill (already slipped and
        // capped at the limit — never below it for a sell); a plain stop or plain target becomes a
        // market order once fired (take-profit.mdx rule 3) and slips adversely from its fire price.
        const winnerFire = armFire(winning)!;
        const priced = (winning.ticket as { price?: string }).price !== undefined ? winnerFire : slipped(winnerFire, costs.slippage_bps, toward(winning.ticket) === testFills.openSide);
        if (units > 0n) {
          apply(book, { kind: "sent", mission: owner.id, closing: true });
          const done = fill(owner.id, false, toward(winning.ticket), units, priced, batch.bars[index]![0] + ms, takeStop ? "stop" : winning.kind === "limit" ? "limit" : "target");
          if (done.refused) {
            refused.push({ at: batch.bars[index]![0] + ms, step: "venue", reason: done.refused });
            apply(book, { kind: "filled", mission: owner.id, opens: false, qty: 0n });
            takeConnection(winnerAsk.to, { ask: winnerAsk.id, status: "failed", reason: done.refused, trade: String(recordedOf(owner.id)) }, winnerAsk.id);
          } else {
            if (sellable(owner.position) === 0n) leaveDust(owner.id);
            if (!retireIfClosed(owner.id)) {
              takeConnection(winnerAsk.to, { ask: winnerAsk.id, status: "done", filled: filledOf(units), price: Number(decimal(priced)), trade: String(recordedOf(owner.id)) }, winnerAsk.id);
            }
          }
        } else {
          refused.push({ at: batch.bars[index]![0] + ms, step: "policy", reason: "nothing is left to lock on this coin" });
          takeConnection(winnerAsk.to, { ask: winnerAsk.id, status: "failed", reason: "nothing is left to lock on this coin", trade: String(recordedOf(owner.id)) }, winnerAsk.id);
        }
        if (sellable(owner.position) === 0n) leaveDust(owner.id);
        stops.splice(stops.indexOf(pair), 1);
        stops.splice(stops.indexOf(entry), 1);
        // A tie that flattens the mission takes every arm of that mission with it — an independent target armed for the same position must not outlive it and block later missions' stops (same as the solo branch below). While it still holds, only the pair was contested.
        if (owner.position === 0n) {
          for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.ask.mission === owner.id) stops.splice(i, 1);
          retireIfClosed(owner.id);
        }
        return true;
      }
      return false;
    }

    const { ticket: stop, ask: stopAsk } = entry;
    // The stop sells its own mission's position (live arms it against the asking mission, door-bridge.ts:178),
    // never whichever mission happens to be open in the book.
    const owner = book.missions.get(stopAsk.mission);
    if (!owner || owner.state !== "live" || order) return false;
    entry.nextBar = index + 1; // this bar is consumed even when the trigger never enters it
    const bar = batch.bars[index]!;
    // A resting take profit's level touches on the side its exit meets: a long's target is
    // reached by a high price, a short's by a low one; its fill settles at the exact level.
    const fired = armFire(entry);
    if (fired === null) return true;
    // A standalone stop names its own fitted quantity (the door sells the ticket, not the whole position).
    const stopUnits = baseAmountOf(mode.moves(stop));
    const units = stopUnits < sellable(owner.position) ? stopUnits : sellable(owner.position);
    if (units > 0n) {
      apply(book, { kind: "sent", mission: owner.id, closing: true });
      // Plain stops and plain take profits become market orders once fired and slip adversely.
      // A price-carrying winner settles at kit's limit fill (already slipped and capped at the limit
      // — never below it for a sell).
      const priced = ticketPrice(stop) !== undefined ? fired : slipped(fired, costs.slippage_bps, toward(stop) === testFills.openSide);
      const done = fill(owner.id, false, toward(stop), units, priced, bar[0] + ms, entry.kind === "target" ? "target" : entry.kind === "limit" ? "limit" : "stop");
      if (done.refused) {
        apply(book, { kind: "filled", mission: owner.id, opens: false, qty: 0n });
        refused.push({ at: bar[0] + ms, step: "venue", reason: done.refused });
        takeConnection(stopAsk.to, { ask: stopAsk.id, status: "failed", reason: done.refused, trade: String(recordedOf(owner.id)) }, stopAsk.id);
      } else {
        if (sellable(owner.position) === 0n) leaveDust(owner.id);
        if (!retireIfClosed(owner.id)) {
          takeConnection(stopAsk.to, { ask: stopAsk.id, status: "done", filled: filledOf(units), price: Number(decimal(priced)), trade: String(recordedOf(owner.id)) }, stopAsk.id);
        }
      }
    } else {
      refused.push({ at: bar[0] + ms, step: "policy", reason: "nothing is left to lock on this coin" });
      takeConnection(stopAsk.to, { ask: stopAsk.id, status: "failed", reason: "nothing is left to lock on this coin", trade: String(recordedOf(owner.id)) }, stopAsk.id);
    }
    // The dust is only what can't be sold: a sellable remainder stays the mission's position.
    if (sellable(owner.position) === 0n) leaveDust(owner.id);
    stops.splice(stops.indexOf(entry), 1);
    // A solo exit on a mission that's now flat takes every arm of that mission with it — the
    // converter's separate t_stop and t_target asks leave together, and no stale arm is left to
    // block later missions' stops. While the mission still holds a position, only the winner's
    // own OCO sibling leaves (rule 25: cancelling another order's sibling leaves protection armed).
    if (owner.position === 0n) {
      for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.ask.mission === owner.id) stops.splice(i, 1);
      retireIfClosed(owner.id);
    } else {
      const sibling = stops.findIndex((s) => s.kind !== entry.kind && s.ask.id === entry.ask.id && s.ask.mission === entry.ask.mission);
      if (sibling >= 0) stops.splice(sibling, 1);
    }
    return true;
  };
  const closeMission = (ask: Ask, m: NonNullable<ReturnType<typeof openMission>>, orderQty?: { qty?: number | string; type?: string; price?: number | string; trigger_price?: number | string }, replaced?: (typeof stops)[number]): DoorReply => {
    // The quantity conversion is a refusal, not a crash (door-bridge.ts:68 unitsOf throws there; the live door refuses the
    // ask with that instrument reason instead of killing the replay).
    let wanted: bigint;
    try { wanted = orderQty?.qty !== undefined && orderQty.qty !== "held" ? unitsOf(orderQty.qty, qty0.decimals, qty0.asset) : m.position; }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const step = error instanceof Refused ? error.step : "instrument";
      refused.push({ at: lastEventAt, step, reason });
      return { ask: ask.id, status: "refused", reason };
    }
    // A "held" sell that would rest is sized as the door sizes it (admitClose): what is left after every sell in flight,
    // a resting take profit too, fitted with "held" so nothing and too little are refused, never left as dust; the
    // exits it doesn't replace keep resting. A market sale is the whole close.
    const heldResting = orderQty?.qty === "held" && orderQty.type !== undefined && orderQty.type !== "market";
    if (heldResting) {
      // A move gets back what the stop it replaces locked; the order is fitted with its own type and prices.
      const room = m.position - lockedBy(m.id) + (replaced ? baseAmountOf(mode.moves(replaced.ticket)) : 0n);
      try {
        const exit = Exit.parse({ type: orderQty.type, ...(orderQty.price !== undefined ? { price: decimalText(orderQty.price) } : {}), ...(orderQty.trigger_price !== undefined ? { trigger_price: decimalText(orderQty.trigger_price) } : {}) });
        const own = mode.close(ticket, { amount: String(room > 0n ? room : 0n), asset: qty0.asset, decimals: qty0.decimals }, exit);
        wanted = baseAmountOf(mode.moves(mode.fit(own, instrument, null, orderQty.type!.startsWith("stop_loss") ? "stop" : "close", "held")));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const step = error instanceof Refused ? error.step : "instrument";
        refused.push({ at: lastEventAt, step, reason });
        return { ask: ask.id, status: "refused", reason };
      }
    }
    const d = decideClose(book.orb, missionOf(m), "host");
    if ("refusal" in d) {
      refused.push({ at: lastEventAt, ...d.refusal });
      return { ask: ask.id, status: "refused", reason: d.refusal.reason };
    }
    if (!d.send || !("close" in d.send)) return { ask: ask.id, status: "failed", reason: "nothing to sell until what is in flight settles" };
    const closeable = sellable(d.send.close);
    const units = closeable < wanted ? closeable : wanted;
    // The close removes that mission's resting stops (live arms them against the mission, and closing its position
    // leaves nothing to stop); other missions' stops still rest. A sized "held" sell leaves them be.
    if (!heldResting) for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.ask.mission === m.id) stops.splice(i, 1);
    // The new order fits, so the stop it replaces comes off now (door rule 27).
    if (replaced) {
      if (replaced.oco) {
        for (let i = stops.length - 1; i >= 0; i--) {
          if (stops[i]!.ask.id === replaced.ask.id && stops[i]!.oco) stops.splice(i, 1);
        }
      } else {
        stops.splice(stops.indexOf(replaced), 1);
      }
    }
    if (units === 0n) {
      // Only dust what can't be sold: a sold-nothing close leaves a sellable position open, it is not dust.
      if (closeable === 0n && m.position > 0n) leaveDust(m.id);
      retireIfClosed(m.id);
      return { ask: ask.id, status: "done", filled: "0" };
    }
    apply(book, { kind: "sent", mission: m.id, closing: d.closing });
    const o: Order = { mission: m.id, opens: false, side: toward(closing(units)), left: units, notBefore: lastEventAt + costs.delay_ms, firstFill: false, filled: 0n, priceSum: 0n };
    order = o;
    pending.push({ askId: ask.id, to: ask.to, order: o });
    return { ask: ask.id, status: "resting", filled: "0" };
  };

  const takeConnection = (connection: string, body: unknown, id: string) => take({ kind: "connection", id, connection, body });

  /** What the asked block wants from the scout: "go" for a gate, or the field it named, or null. Walkable by block id. */
  // A strategy tree's node, as far as finding a block and what it asks the scout.
  const BlockNode = z.object({ id: z.unknown().optional(), children: z.unknown().optional(), asks_scout: z.unknown().optional() });
  const askSaysScout = (ask: Ask): string | null => {
    if (!ask.block_id || !batch.file) return null;
    const find = (node: unknown): { asks_scout?: unknown } | undefined => {
      if (!node || typeof node !== "object") return undefined;
      const n = BlockNode.safeParse(node).data;
      if (!n) return undefined;
      if (n.id === ask.block_id) return n;
      for (const child of Array.isArray(n.children) ? n.children : []) {
        const found = find(child);
        if (found) return found;
      }
      return undefined;
    };
    const asks = find(z.object({ tree: z.unknown().optional() }).safeParse(JSON.parse(batch.file)).data?.tree)?.asks_scout;
    return typeof asks === "string" ? asks : null;
  };
  /** One-way journal/scout asks record unmatched with their own connection name, never answered;
   * venue asks go to the door. Build plan 8.2b adds: when batch.scout_pass, a go-ask is disarmed
   * as pass; any other asks_scout leaves a fidelity gap. */
  const handleCommit = async (ans: { answer?: string; outbox?: Ask[] }) => {
    for (const ask of (ans.outbox ?? []) as Ask[]) {
      if (ask.to === "scout" || ask.to === "journal") {
        // An ask is a `block.asked` entry the outbox carries; `block.failed` echoes and the scout's
        // answered one-way journal entries (block "-") are echoes, never asks.
        const type = z.object({ type: z.unknown().optional() }).safeParse(ask.body).data?.type;
        const isAsk = type === "block.asked" && ask.block !== "-";
        const asked = isAsk ? askSaysScout(ask) : null;
        if (isAsk && ask.to === "scout" && batch.scout_pass === true && asked === "go") {
          takeConnection("scout", { mission: ask.mission, tool: "fill", input: { selector: "[number=\"" + ask.block + "\"]", name: "go", value: true } }, ask.id);
        } else if (isAsk && ask.to === "scout" && batch.scout_pass === true && asked !== "go") {
          fidelity_gaps.push(`block ${ask.block} asked the scout for "${asked ?? "a named value"}", and the disarmed pass has no answer to record: the ask is left unmatched`);
          unmatched.push({ at: lastEventAt, connection: ask.to, tool: ask.id });
        } else {
          unmatched.push({ at: lastEventAt, connection: ask.to, tool: ask.id });
        }
        continue;
      }
      const report = await doorAsk(ask);
      takeConnection(ask.to, report, ask.id);
    }
  };

  const pureTools = pureToolsOf(batch.surface);

  const drain = async () => {
    for (let guard = 0; guard < 100_000; guard++) {
      const ans = link.next();
      if (ans.answer === "idle") return;
      if (ans.answer === "gather") {
        const calls = (ans.calls as { connection: string; tool: string; input: unknown }[]) ?? [];
        const answers: { connection: string; answered_at: number; output?: unknown; error?: { kind: string; message: string } }[] = [];
        for (const call of calls) {
          const event = String((ans as { event?: unknown }).event ?? "");
          const cause = event ? `${event}:${call.connection}:${call.tool}:${canonicalHash(call.input)}` : `${call.connection}:${call.tool}:${canonicalHash(call.input)}`;
          const hit = batch.toolAnswered[cause];
          if (hit) {
            answers.push({ connection: call.connection, answered_at: lastEventAt, output: hit.answer });
          } else if (pureTools.has(call.tool)) {
            const pureRes = runPureTool(call.tool, call.input);
            if (pureRes) {
              answers.push(
                "error" in pureRes
                  ? { connection: call.connection, answered_at: lastEventAt, error: pureRes.error }
                  : { connection: call.connection, answered_at: lastEventAt, output: pureRes.output },
              );
            } else {
              unmatched.push({ at: lastEventAt, connection: call.connection, tool: call.tool });
              answers.push({ connection: call.connection, answered_at: lastEventAt, error: { kind: "tool", message: `no pure runner for ${call.connection}/${call.tool}` } });
            }
          } else {
            unmatched.push({ at: lastEventAt, connection: call.connection, tool: call.tool });
            answers.push({ connection: call.connection, answered_at: lastEventAt, error: { kind: "tool", message: `no recorded answer for ${call.connection}/${call.tool} in this window` } });
          }
        }
        // The answer returns the completed cycle's commit, outbox and all: run it, don't drop it.
        const answered = JSON.parse(link.answer({ answers })) as { answer?: string; outbox?: Ask[] };
        if (answered.answer === "commit") await handleCommit(answered);
        continue;
      }
      if (ans.answer === "commit") {
        await handleCommit(ans);
        continue;
      }
      if (ans.answer === "refused") throw new Error(`composer refused: ${JSON.stringify(ans)}`);
      throw new Error(`unknown answer: ${JSON.stringify(ans)}`);
    }
    throw new Error("replay drain did not go idle");
  };

  /** Walk the bars whose open has arrived by time t: orders fill at the first open after their delay, stops at their trigger — fills land when priced does (fill at bar open, delivered before the event at t). */
  let cursor = -1;
  /** The latest walk(t) result: a stop armed in the drain after walk(t) belongs to the bar this walk reached. */
  let walkTime = 0;
  /** Deliver the terminal report a pending door ask was waiting on (connection `to` the ask named): done only when the order fully filled, price a NUMBER, filled decimal, trade the mission's id. A partial fill never replies. */
  const deliverPending = (o: Order) => {
    const i = pending.findIndex((p) => p.order === o);
    if (i < 0) return;
    const p = pending.splice(i, 1)[0]!;
    takeConnection(p.to, { ask: p.askId, status: "done", filled: filledOf(o.filled), ...(o.filled > 0n ? { price: Number(decimal(o.priceSum / o.filled)) } : {}), trade: String(recordedOf(o.mission)) }, p.askId);
  };

  const failPending = (o: Order, reason: string) => {
    const i = pending.findIndex((p) => p.order === o);
    if (i < 0) return;
    const p = pending.splice(i, 1)[0]!;
    takeConnection(p.to, { ask: p.askId, status: "failed", reason, trade: String(recordedOf(o.mission)) }, p.askId);
  };
  /** The bar that contains the arming moment: the first bar whose close is after the latest time the replay has seen (either a
   * taken-event time or a walked-to time), so a stop armed in a drain after walk(t) is measured against the bar the walk just
   * reached, never against an already-ended bar. If no bar closes after the arm (a stop asked after the final bar's close
   * became visible) it is attributed past the end, so it can never be charged against the final bar. */
  const containingBar = () => {
    const seen = Math.max(lastEventAt, walkTime);
    for (let i = 0; i < batch.bars.length; i++) if (batch.bars[i]![0] + ms > seen) return i;
    return batch.bars.length;
  };
  /** Fill eligible orders at the given bar's open (priced() fills at the open after the venue's stop was charged for the bar). */
  let barCapIdx = -1;
  // The per-bar cap budget the order has already used. priced() gives one window per bar; a second fillAt on the
  // same bar must not refresh the whole cap against it (the walk's per-bar fill and the trailing fill can both touch it).
  let barCapLeft = 0n;
  // The bar's own cap, measured off an unbounded size (volumeCap only ever caps it by `left`, so an unbounded `left`
  // returns the raw cap, which stays what priced() judges the fill against).
  const barCapFor = (bar: [number, number, number, number, number, number]): bigint =>
    volumeCap(1n << 2048n, qty0.decimals, bar[5], costs.volume_share_bps);
  const fillAt = (idx: number) => {
    const bar = batch.bars[idx]!;
    if (!(order && order.notBefore <= bar[0])) return;
    if (barCapIdx !== idx) {
      barCapIdx = idx;
      barCapLeft = barCapFor(bar);
    }
    const units = barCapLeft < order.left ? barCapLeft : order.left;
    if (!(units > 0n)) return;
    const o = order;
    const e18price = slipped(e18(bar[1]), costs.slippage_bps, o.side === testFills.openSide);
    const done = fill(o.mission, o.opens, o.side, units, e18price, bar[0], "open");
    if (done.refused) {
      refused.push({ at: bar[0], step: "venue", reason: done.refused });
      apply(book, { kind: "filled", mission: o.mission, opens: o.opens, qty: 0n });
      if (order === o) order = null;
      failPending(o, done.refused);
    } else {
      if (o.opens && o.firstFill) enteredAt = bar[0];
      // An attached stop must not sell before the entry starts filling (priced() checks the stop only after the fill):
      // advance a pending stop's arm bar at the FIRST partial fill, not only when the order completes, so a later
      // refused installment can never release the order and backdate the stop to a bar before that first fill.
      for (const s of stops) if (o.opens && s.nextBar < idx) s.nextBar = idx;
      o.firstFill = false;
      o.filled += units;
      o.priceSum += units * e18price;
      o.left -= units;
      barCapLeft -= units;
      if (o.left === 0n) {
        deliverPending(o);
        // An attached stop must not sell before its entry fills (priced() only checks the stop after the fill):
        // advance a pending stop's arm bar to this fill bar.
        for (const s of stops) if (o.opens && s.nextBar < idx) s.nextBar = idx;
        // Only dust what can't be sold: a sellable remainder is not dust, it is still the mission's position.
        if (!o.opens && sellable(book.missions.get(o.mission)?.position ?? 0n) === 0n) leaveDust(o.mission);
        if (!o.opens) retireIfClosed(o.mission);
        // A flatten (or other nested close) may have re-purposed the slot while this fill ran
        // (checkThresholds fires inside fill()); only clear the slot if it is still this order.
        if (order === o) order = null;
      }
    }
  };
  /** Charge armed stops against every bar they are due on, once each bar has closed, oldest first. */
  const chargeStops = (t: number) => {
    for (;;) {
      const armed = stops.find((s) => s.nextBar <= cursor && batch.bars[s.nextBar]![0] + ms <= t);
      if (!armed) return;
      if (!fireStopUnderBar(armed, armed.nextBar)) return;
    }
  };

  const walk = (t: number) => {
    walkTime = t;
    while (cursor + 1 < batch.bars.length && batch.bars[cursor + 1]![0] <= t) {
      cursor++;
      // Bars the arm already passed through are charged first, before this bar's open order: the stop sits at the venue ahead of the per-bar open fill (priced() orders "the venue moves first" per bar).
      for (;;) {
        const armed = stops.find((s) => s.nextBar < cursor && batch.bars[s.nextBar]![0] + ms <= t);
        if (!armed) break;
        if (!fireStopUnderBar(armed, armed.nextBar)) break;
      }
      fillAt(cursor);
      // The bar just walked is charged once it has closed (never on its full range before that).
      chargeStops(t);
      checkThresholds(batch.bars[cursor]![0] + ms);
    }
    // An order armed during this event's own iteration fills at the current bar's open when its arm time has arrived (priced() makes it eligible at the deciding bar, not the next one).
    // The cursor can no longer advance past the final bar, yet a stop armed under it still lives by that bar's close: charge it here too (the final `walk(Infinity)` reaches it only through this trailing pass).
    chargeStops(t);
    if (cursor >= 0) fillAt(cursor);
  };

  // A converted strategy reads its instrument's tick as an open value: a test fits it from its own instrument, as the
  // composer manager does when a deployment runs (manager ruling 2026-11-23, (B)). Unfitted, its stop could never be sent.
  const file = batch.file!;
  const loadCtx = JSON.stringify({ unsupplied: batch.unsupplied ?? [] });
  const loaded = JSON.parse(link.load(file, "null", batch.surface!, loadCtx)) as { refused?: string[] };
  if (loaded.refused?.length) throw new Error(`composer load refused: ${loaded.refused.join("; ")}`);
  // Recorded scout answers belong on the scout connection as their own events (keyed by mission), never as
  // answers to outbox asks — the composer executes them itself as scout ToolEvents (cycle.rs).
  // Several scout calls can share a mission-id cause; the journal keeps them in seq order (studio reads ORDER BY seq).
  // Flattening cause buckets as inserted could replay same-timestamp rows A, B, A as A, A, B, so sort the rows
  // by (time, seq) before merging; the final sort is stable, so the merge then preserves that order.
  const scoutRows = Object.values(batch.scoutAnswered)
    .flatMap((rows) => rows.map((row) => ({ kind: "connection" as const, id: row.cause, connection: "scout", body: { ...(row.mission !== undefined ? { mission: row.mission } : {}), tool: row.tool, input: row.input }, time: row.at, visible_at: row.at, seq: row.seq ?? 0 })))
    .sort((a, b) => a.time - b.time || a.seq - b.seq);
  const events: Iterable<BatchEvent> = batch.events !== undefined
    ? [...batch.events, ...scoutRows].sort((a, b) => (a.visible_at ?? a.time) - (b.visible_at ?? b.time))
    : streamBatchEvents({
        file,
        interval: batch.interval ?? "1m",
        from: batch.from ?? (batch.bars[0]?.[0] ?? 0),
        to: batch.to ?? ((batch.bars[batch.bars.length - 1]?.[0] ?? 0) + ms),
        ms,
        bars: batch.bars,
        others: batch.others,
        data: batch.data,
        thread: batch.thread,
        assets: batch.assets,
        missions: batch.missions ?? [],
        scoutRows,
      });
  if (!hasMissionEvent) {
    noteMission(1);
    takeConnection("mission", { mission: 1 }, "m1");
    await drain();
  }
  for (const event of events) {
    const t = event.visible_at ?? event.time;
    walk(t);
    await drain();
    if (event.kind === "connection") {
      if (event.connection === "mission" && typeof (event.body as { mission?: unknown } | undefined)?.mission === "number") noteMission((event.body as { mission: number }).mission);
      takeConnection(event.connection, event.body, event.id);
    } else if (event.kind === "data") take({ kind: "data", id: event.id, room: event.room, time: event.time, visible_at: event.visible_at, body: event.body });
    else take({ kind: "clock", id: event.id, room: event.room, time: event.time });
    lastEventAt = t;
    await drain();
    walk(t);
    await drain();
  }
  walk(Number.POSITIVE_INFINITY);
  await drain();
  const end = openMission();
  const body: Omit<ReplayReport, "hash"> = {
    costs,
    fills,
    refused,
    unmatched,
    kills,
    realized: realized.toRecord(),
    fees: fees.toRecord(),
    still_open: end ? 1 : 0,
    held_at_end: String(end?.position ?? 0n),
    dust_left: dust,
    fidelity_gaps,
  };
  return { ...body, hash: canonicalHash(JSON.stringify(body)) };
}

/** One full replay per costs combination, like `runBatch`. */
export async function replayBatch(batch: Batch, given?: Link): Promise<ReplayReport[]> {
  if (!batch.file || !batch.surface) throw new Error("the batch has no program to replay");
  const links = given ? undefined : await Promise.all(batch.costs.map(() => makeInProcessInstance()));
  return Promise.all(batch.costs.map((costs, i) => replayCosts(batch, costs, given ?? links![i]!)));
}

/** The replay module (replayBatch) + its Bun Worker entry live apart: this file must not touch self.* at import in a
 *  main thread (Bun defines self.postMessage in scripts too, so a guard would keep the process alive). The entry is
 *  `replay-worker.ts`; keep the wiring there. */

/** Run the batch in a Bun Worker. `stop()` cancels it (`worker.terminate()`). */
export function runReplay(batch: Batch) {
  let stop = () => {};
  const report = new Promise<{ reports: ReplayReport[] }>((resolve, reject) => {
    let settled = false;
    const w = new Worker(new URL("./replay-worker.ts", import.meta.url));
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      w.terminate();
      fn();
    };
    w.onmessage = (e) => {
      const envelope = JSON.parse((e as { data: string }).data) as { workerError?: string; reports?: ReplayReport[] };
      if (envelope.workerError) return finish(() => reject(new Error(envelope.workerError)));
      return finish(() => resolve({ reports: envelope.reports ?? [] }));
    };
    w.onerror = (e) => finish(() => reject(new Error(`the replay worker errored: ${(e as ErrorEvent).message ?? "unknown"}`)));
    try {
      w.postMessage({ batch });
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))));
      return;
    }
    stop = () => finish(() => reject(new Error("the replay was cancelled before it reported")));
  });
  void report.catch(() => {});
  return { report, stop };
}

