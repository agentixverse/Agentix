// The replay (build plan 6.10a, Q2): one composer instance and the venue, over the batch's
// recorded events, in a Bun Worker. The batch is posted in and the report posted out; a cancel
// is `worker.terminate()`. Fills and stops use the old engine's book and money terms (decision
// 20), except a stop reaches `firedInBar` in the shape the venue passes (`paper-core.js:376`),
// so a stop fires at its trigger inside the bar, never at the next open.
import type { SystemContext } from "../composer/system";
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
import { GatherPlan, runGatherPlan, runPureTool, type UsesMap } from "./pure-tools";
import { resolveRoomPattern } from "./lanes";
import { routeToolAsk, RecordedToolReply, resolveThreadTool, TOOL_ASK_CAUSE, toolReplyEvent } from "../composer/recorded-tool";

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

const StreamUseSchema = z.looseObject({
  orb: z.string().optional(),
  thread: z.string().optional(),
  in_test: z.string().optional(),
  mode: z.string().optional(),
  assets: z.unknown().optional(),
});
const StreamFileSchema = z.looseObject({
  uses: z.record(z.string(), StreamUseSchema).optional(),
  inputs: z.record(z.string(), z.looseObject({ default: z.unknown().optional() })).optional(),
  rooms: z.record(z.string(), z.looseObject({
    from: z.string().optional(),
    room: z.string(),
    last: z.number().optional(),
    wake: z.unknown().optional(),
  })).optional(),
});

function usesMapOf(file: string): UsesMap {
  const parsed = StreamFileSchema.safeParse(JSON.parse(file));
  if (!parsed.success || !parsed.data.uses) return {};
  const out: UsesMap = {};
  for (const [k, v] of Object.entries(parsed.data.uses)) {
    out[k] = {
      ...(v.orb !== undefined ? { orb: v.orb } : {}),
      ...(v.thread !== undefined ? { thread: v.thread } : {}),
      ...(v.in_test !== undefined ? { in_test: v.in_test } : {}),
    };
  }
  return out;
}

const WakeEvery = z.looseObject({ every: z.string() });

/** Clock rooms the file explicitly subscribes to (via `rooms.<name>.room: "clock.<iv>"` or `wake: { every: "<iv>" }`). */
export function subscribedClockRooms(file: string): Set<string> {
  const out = new Set<string>();
  const parsed = StreamFileSchema.safeParse(JSON.parse(file));
  if (!parsed.success || !parsed.data.rooms) return out;
  for (const r of Object.values(parsed.data.rooms)) {
    if (r.room.startsWith("clock.")) out.add(r.room);
    const wake = WakeEvery.safeParse(r.wake);
    if (wake.success) out.add(`clock.${wake.data.every}`);
  }
  return out;
}

type EventStream = {
  kind: "data" | "clock" | "connection";
  room: string;
  peekTime(): number;
  take(id: string): ReplayEvent;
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
  extraBars?: Record<string, { ms: number; bars: readonly Bar[] }>;
  data: Record<string, readonly Item[]>;
  thread: string;
  assets: AssetList;
  missions: readonly { at: number; mission: number }[];
  journalRows?: readonly ReplayEvent[];
}): Generator<ReplayEvent> {
  const parsed = StreamFileSchema.parse(JSON.parse(input.file));
  const subj = assetsSubject(input.assets);
  const usesForRooms: Record<string, { orb?: string; thread?: string }> = {};
  for (const [k, v] of Object.entries(parsed.uses ?? {})) {
    usesForRooms[k] = {
      ...(v.orb !== undefined ? { orb: v.orb } : {}),
      ...(v.thread !== undefined ? { thread: v.thread } : {}),
    };
  }
  const lastOf = new Map<string, number>();
  const resolvedRooms = new Map<string, string>();
  for (const [key, r] of Object.entries(parsed.rooms ?? {})) {
    const expanded = r.from ? resolveRoomPattern(r.room, r.from, usesForRooms) : r.room;
    const resolved = expanded.replaceAll("{assets}", subj);
    resolvedRooms.set(key, resolved);
    lastOf.set(resolved, Math.max(lastOf.get(resolved) ?? 0, r.last ?? 1));
  }
  const streams: EventStream[] = [];
  const emittedRooms = new Set<string>();

  const addBarRoomStream = (room: string, history: { ms: number; bars: readonly Bar[] }) => {
    if (history.bars.length === 0 || emittedRooms.has(room)) return;
    emittedRooms.add(room);
    const last = lastOf.get(room) ?? 1;
    const bars = history.bars;
    const stepMs = history.ms;
    let idx = 0;
    const window: { time: number; open: number; high: number; low: number; close: number; volume: number | null }[] = [];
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

  addBarRoomStream(`market.${input.thread}.${subj}.bar.${input.interval}`, { ms: input.ms, bars: input.bars });
  for (const [iv, history] of Object.entries(input.others)) {
    addBarRoomStream(`market.${input.thread}.${subj}.bar.${iv}`, history);
  }
  for (const [room, history] of Object.entries(input.extraBars ?? {})) {
    addBarRoomStream(room, history);
  }

  for (const [role, items] of Object.entries(input.data)) {
    const room = resolvedRooms.get(role) ?? resolvedRooms.get(`data_${role}`);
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

  if (input.journalRows && input.journalRows.length > 0) {
    const rows = input.journalRows;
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

type ReplayEvent = BatchEvent
  | { kind: "recorded_tool"; id: string; time: number; visible_at: number; row: RecordedToolRow };

type RecordedToolRow = { cause: string; mission_id: number; at: number; visible_at: number; seq: number; content: string };
const RecordedToolContent = z.strictObject({ connection: z.string(), tool: z.string(), input: z.json(), answer: RecordedToolReply });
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
  extraBars?: Record<string, { ms: number; bars: readonly Bar[] }>;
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
  recordedTools?: readonly RecordedToolRow[];
  /** Journaled scout answers in the range, by cause. */
  scoutAnswered: Record<string, { cause: string; at: number; visible_at?: number; seq?: number; tool: string | null; input: unknown; mission?: number }[]>;
  /** Build plan 8.2b: disarm every scout go-ask as pass; named-value asks leave fidelity gaps. */
  scout_pass?: boolean;
  /** Build plan 10.1d (F21 / D2): exact unsupplied connections for composer load/run context (empty live). */
  unsupplied?: string[];
  /** What the strategy reads as `sys.*` (composer/system.ts). */
  sys?: SystemContext;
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
type Pending = { askId: string; to: string; order: Order; handle?: string; isClose?: boolean; tradeId?: string };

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
  let openSide = testFills.openSide;
  let openEntryPrice = 0n;
  let enteredAt = 0;
  let lastEventAt = 0;
  // The batch's recorded mission ids are what the composer reports and asks about, while the book numbers its own from 1 in start order. Keep the two in step so fills, door reports and branch-close lookups carry the recorded ids (decision 20); a book mission takes the recorded id of the next mission event taken before it.
  const pendingRecorded: number[] = [];
  const missionAlias = new Map<number, number>(); // book id -> recorded id
  const missionBook = new Map<number, number>(); // recorded id -> book id
  const recordedOf = (bookId: number) => missionAlias.get(bookId) ?? bookId;
  const noteMission = (recorded: number) => { pendingRecorded.push(recorded); };
  const book: Book = { orb: { id: 0, sectorId: 0, state: "connected", sectorActive: true, trades: true, rules: batch.rules, kills: NO_KILLS }, missions: new Map(), next: 0 };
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
  type ArmedStop = { kind: "stop" | "target" | "limit"; ticket: Ticket; ask: { id: string; to: string; mission: number }; nextBar: number; resting?: boolean; oco?: boolean; handle?: string };
  const stops: ArmedStop[] = [];
  type ReplayHandle = {
    handle: string;
    askId: string;
    to: string;
    mission: number;
    tradeId: string;
    triggerPrice: number | null;
    price: number | null;
    state: "filled" | "resting" | "cancelled" | "rejected";
    filledQty: number;
  };
  const replayHandles = new Map<string, ReplayHandle>();
  let handleSeq = 0;
  let orderUpdateSeq = 0;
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
    if (testFills.bidirectional) {
      let pnl: { amount: string; asset: string; decimals: number } | undefined;
      if (opens) {
        if (held && (held.get(quote.asset)?.amount ?? 0n) < s.fee) {
          return { refused: `not enough ${quote.asset}: this needs ${s.fee}, and ${held.get(quote.asset)?.amount ?? 0n} is free` };
        }
        if (held) held.set(quote.asset, { amount: (held.get(quote.asset)?.amount ?? 0n) - s.fee, decimals: quote.decimals });
        openSide = side;
        openEntryPrice = price;
      } else {
        const diff = openSide === testFills.openSide ? price - openEntryPrice : openEntryPrice - price;
        const rawPnl = (diff * units * 10n ** BigInt(quote.decimals)) / (10n ** BigInt(qty0.decimals) * 10n ** 18n);
        const net = rawPnl - s.fee;
        if (held) held.set(quote.asset, { amount: (held.get(quote.asset)?.amount ?? 0n) + net, decimals: quote.decimals });
        pnl = { amount: String(net), asset: quote.asset, decimals: quote.decimals };
        realized.add(Money.from(pnl));
      }
      const fee = { amount: String(s.fee), asset: quote.asset, decimals: quote.decimals };
      if (s.fee !== 0n) fees.add(Money.from(fee));
      fills.push({ mission: recordedOf(mission), at, assets: batch.assets, side, qty: { ...qty0, amount: String(units) }, price: decimal(price), fee, ...(pnl ? { pnl } : {}), basis, simulated: true });
      apply(book, { kind: "filled", mission, opens, qty: units });
      checkThresholds(at + ms);
      return {};
    }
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
      const step = error instanceof Refused ? error.step : (m?.[1] ?? "kind");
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

type DoorReply = {
  ask: string;
  status: string;
  filled?: string;
  price?: number;
  trade?: string;
  reason?: string;
  value?: unknown;
  error?: { kind: string; message: string };
};

  const emitOrderUpdate = (h: ReplayHandle, state: ReplayHandle["state"], price: number | null, qty: number, at: number) => {
    h.state = state;
    if (price !== null) h.price = price;
    h.filledQty = qty;
    take({
      kind: "order_update",
      id: `ord_upd:${h.handle}:${++orderUpdateSeq}`,
      mission: h.mission,
      handle: h.handle,
      time: at,
      order: {
        handle: h.handle,
        trade_id: h.tradeId,
        state,
        price: h.price,
        qty,
        trigger_price: h.triggerPrice,
        slippage: null,
        fee_usd: null,
        at,
      },
    });
  };

  const ReplayV2Body = z.looseObject({
    tool: z.string(),
    scope: z.string().optional(),
    input: z.unknown().optional(),
    money: z.boolean().optional(),
  });
  const ReplayPrice = z.union([z.number(), z.string()]);
  const ReplayBracket = z.object({ trigger_price: ReplayPrice, price: ReplayPrice.optional() });
  const ReplayTradeInput = z.looseObject({
    side: z.string().optional(),
    type: z.string().default("market"),
    qty: ReplayPrice.optional(),
    quote_qty: ReplayPrice.optional(),
    price: ReplayPrice.optional(),
    trigger_price: ReplayPrice.optional(),
    stop_loss: ReplayBracket.optional(),
    take_profit: ReplayBracket.optional(),
    reduce_only: z.boolean().optional(),
    leverage: z.number().positive().optional(),
    replace: z.boolean().optional(),
  });
  const ReplayAmendInput = z.looseObject({
    handle: z.string().min(1),
    trigger_price: ReplayPrice.optional(),
    price: ReplayPrice.optional(),
    qty: ReplayPrice.optional(),
  });
  const ReplayCancelInput = z.looseObject({ handle: z.string().min(1) });
  const ReplayCloseInput = z.looseObject({
    trade_id: z.string().optional(),
    fraction: z.number().optional(),
    qty: ReplayPrice.optional(),
    type: z.string().optional(),
    price: ReplayPrice.optional(),
  });
  const numOrNull = (v: number | string | undefined): number | null => {
    if (v === undefined) return null;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  };

  /** One door ask (`<orb>.trade`, `<orb>.amend`, `<orb>.cancel`, `<orb>.close`). */
  const doorAsk = async (ask: Ask): Promise<DoorReply> => {
    const v2 = ReplayV2Body.safeParse(ask.body ?? {});
    if (!v2.success) {
      const reason = "the venue got an ask it can't read";
      refused.push({ at: lastEventAt, step: "kind", reason });
      return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
    }
    const dot = v2.data.tool.lastIndexOf(".");
    const op = dot >= 0 ? v2.data.tool.slice(dot + 1) : v2.data.tool;

    const askTradeJson = (fragment: { side?: string; qty?: number | string; type?: string; price?: number | string; trigger_price?: number | string; stop_loss?: { trigger_price?: number | string; price?: number | string }; take_profit?: { trigger_price?: number | string; price?: number | string } }): Record<string, unknown> => {
      const base = (batch.trade as Record<string, Record<string, unknown>>)[mode.name]!;
      const frag: Record<string, unknown> = { ...base, ...(fragment.side !== undefined ? { side: fragment.side } : {}), ...(fragment.type !== undefined ? { type: fragment.type } : {}) };
      if (fragment.qty !== undefined && fragment.qty !== "held") frag.qty = { amount: String(unitsOf(fragment.qty, qty0.decimals, qty0.asset)), asset: qty0.asset, decimals: qty0.decimals };
      if (fragment.price !== undefined) frag.price = decimalText(fragment.price);
      if (fragment.trigger_price !== undefined) frag.trigger_price = decimalText(fragment.trigger_price);
      if (fragment.stop_loss !== undefined) frag.stop_loss = { ...fragment.stop_loss, trigger_price: decimalText(fragment.stop_loss.trigger_price ?? "0"), ...(fragment.stop_loss.price !== undefined ? { price: decimalText(fragment.stop_loss.price) } : {}) };
      if (fragment.take_profit !== undefined) frag.take_profit = { ...fragment.take_profit, trigger_price: decimalText(fragment.take_profit.trigger_price ?? "0"), ...(fragment.take_profit.price !== undefined ? { price: decimalText(fragment.take_profit.price) } : {}) };
      return frag;
    };

    if (op === "cancel") {
      const parsed = ReplayCancelInput.safeParse(v2.data.input ?? {});
      if (!parsed.success) {
        const reason = "invalid cancel input";
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      const h = replayHandles.get(parsed.data.handle);
      if (!h) {
        const reason = `unknown order handle ${parsed.data.handle}`;
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      // The handle must belong to the asking mission (live parity: the bridge checks mission and orb; replay
      // has one orb, so the mission check is the whole of it). Settled handles asked by their own mission
      // still answer from the record below.
      if (h.mission !== ask.mission) {
        const reason = `order handle ${h.handle} does not belong to this mission`;
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      if (h.state === "cancelled" || h.state === "filled") {
        return { ask: ask.id, status: "done", value: { handle: h.handle, state: h.state, filled_qty: h.filledQty, at: lastEventAt } };
      }
      for (let i = stops.length - 1; i >= 0; i--) {
        if (stops[i]!.handle === h.handle) stops.splice(i, 1);
      }
      h.state = "cancelled";
      return { ask: ask.id, status: "done", value: { handle: h.handle, state: "cancelled", filled_qty: h.filledQty, at: lastEventAt } };
    }

    if (op === "amend") {
      const parsed = ReplayAmendInput.safeParse(v2.data.input ?? {});
      if (!parsed.success || parsed.data.trigger_price === undefined) {
        const reason = "amend requires handle and trigger_price";
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      const h = replayHandles.get(parsed.data.handle);
      if (!h) {
        const reason = `unknown order handle ${parsed.data.handle}`;
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      if (h.mission !== ask.mission) {
        const reason = `order handle ${h.handle} does not belong to this mission`;
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      if (h.state === "filled") {
        return { ask: ask.id, status: "done", value: { handle: h.handle, state: "filled", trigger_price: h.triggerPrice, price: h.price, at: lastEventAt } };
      }
      const existingIdx = stops.findIndex((s) => s.handle === h.handle);
      const existingStop = existingIdx >= 0 ? stops[existingIdx]! : undefined;
      const owner = existingStop
        ? book.missions.get(existingStop.ask.mission) ?? null
        : (missionBook.has(ask.mission) ? (book.missions.get(missionBook.get(ask.mission)!) ?? null) : openMission());
      if (!owner || owner.state !== "live") {
        const reason = `mission ${ask.mission} has no live trade to amend`;
        refused.push({ at: lastEventAt, step: "mission", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      const nextTrig = decimalText(parsed.data.trigger_price);
      if (existingStop) {
        const d = decideStop(book.orb, missionOf(owner), "composer", undefined, {
          triggerPrice: nextTrig,
          restingTrigger: triggerOf(existingStop.ticket),
          currentPrice: String(currentBar()[4]),
          restingQty: baseAmountOf(mode.moves(existingStop.ticket)),
        });
        if ("refusal" in d) {
          refused.push({ at: lastEventAt, ...d.refusal });
          return { ask: ask.id, status: "refused", reason: d.refusal.reason, error: { kind: "refused", message: d.refusal.reason } };
        }
      }
      const qtyUnits = parsed.data.qty !== undefined && parsed.data.qty !== "held"
        ? unitsOf(parsed.data.qty, qty0.decimals, qty0.asset)
        : existingStop
          ? baseAmountOf(mode.moves(existingStop.ticket))
          : owner.position;
      let fitted: Ticket;
      try {
        const asked = readTrade({
          [mode.name]: askTradeJson({
            side: testFills.closeSide,
            type: parsed.data.price !== undefined ? "stop_loss_limit" : testFills.stopType,
            trigger_price: nextTrig,
            ...(parsed.data.price !== undefined ? { price: parsed.data.price } : {}),
            qty: filledOf(qtyUnits),
          }),
        });
        const atOnce = ticketFiresAtOnce(asked.ticket, testFills.closeSide, String(currentBar()[4]));
        if (atOnce) {
          refused.push({ at: lastEventAt, step: "policy", reason: atOnce });
          return { ask: ask.id, status: "refused", reason: atOnce, error: { kind: "refused", message: atOnce } };
        }
        // As live: armStop → admitStop/admitStopMove → closingTrade (door.ts:471, :508): a size asked, else "held".
        fitted = mode.fit(asked.ticket, instrument, null, "stop", parsed.data.qty !== undefined && parsed.data.qty !== "held" ? true : "held");
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const step = error instanceof Refused ? error.step : "instrument";
        refused.push({ at: lastEventAt, step, reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      if (existingIdx >= 0) stops.splice(existingIdx, 1);
      stops.push({ kind: "stop", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), handle: h.handle });
      h.triggerPrice = numOrNull(parsed.data.trigger_price);
      if (parsed.data.price !== undefined) h.price = numOrNull(parsed.data.price);
      h.state = "resting";
      return {
        ask: ask.id,
        status: "resting",
        value: { handle: h.handle, state: "resting", trigger_price: h.triggerPrice, price: h.price, at: lastEventAt },
      };
    }

    if (op === "close") {
      const parsed = ReplayCloseInput.safeParse(v2.data.input ?? {});
      if (!parsed.success) {
        const reason = "invalid close input";
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      const input = parsed.data;
      if (input.fraction !== undefined && !(input.fraction > 0 && input.fraction <= 1)) {
        const reason = "close fraction must satisfy 0 < fraction <= 1.0";
        refused.push({ at: lastEventAt, step: "policy", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      const named = ask.mission !== undefined ? (missionBook.has(ask.mission) ? (book.missions.get(missionBook.get(ask.mission)!) ?? null) : null) : openMission();
      const m = named && named.state !== "closed" ? named : null;
      if (!m) {
        const reason = "nothing is open to close";
        refused.push({ at: lastEventAt, step: "scope", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      let qtyParam: number | string | undefined = input.qty;
      if (qtyParam === undefined && input.fraction !== undefined && input.fraction < 1) {
        const scaledFrac = BigInt(Math.round(input.fraction * 1_000_000));
        const partUnits = (m.position * scaledFrac) / 1_000_000n;
        qtyParam = filledOf(partUnits);
      }
      const rep = closeMission(ask, m, { qty: qtyParam, type: input.type ?? "market", price: input.price });
      if (rep.status === "refused" || rep.status === "failed") {
        return { ...rep, error: { kind: rep.status === "refused" ? "refused" : "venue", message: rep.reason ?? "close failed" } };
      }
      const tradeId = input.trade_id ?? String(recordedOf(m.id));
      const lastPending = pending[pending.length - 1];
      if (lastPending && lastPending.askId === ask.id) {
        lastPending.isClose = true;
        lastPending.tradeId = tradeId;
      }
      return {
        ...rep,
        value: {
          trade_id: tradeId,
          state: "filled",
          price: rep.price ?? currentBar()[4],
          qty: rep.filled !== undefined ? Number(rep.filled) : Number(filledOf(m.position)),
          pnl_usd: null,
          slippage: null,
          at: lastEventAt,
        },
      };
    }

    if (op === "trade") {
      const rawObj = z.record(z.string(), z.unknown()).safeParse(v2.data.input ?? {});
      const unwrapped = rawObj.success && typeof rawObj.data[mode.name] === "object" && rawObj.data[mode.name] !== null
        ? rawObj.data[mode.name]
        : (v2.data.input ?? {});
      const parsed = ReplayTradeInput.safeParse(unwrapped);
      if (!parsed.success) {
        const reason = `invalid trade input: ${parsed.error.issues[0]?.message ?? "wrong shape"}`;
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      const orderInput = parsed.data;
      const orderType = orderInput.type;
      const isStopType = orderType === testFills.stopType || orderType === "stop_loss_limit";
      const isTargetType = orderType === "take_profit" || orderType === "take_profit_limit";
      const isLimitClose = orderType === "limit" && (testFills.bidirectional ? orderInput.reduce_only === true : orderInput.side === testFills.closeSide);
      const body = { order: orderInput, replace: orderInput.replace };
      const mintHandle = (tradeId: string, state: ReplayHandle["state"], filledQty: number, fillPrice: number | null): ReplayHandle => {
        const handle = `ord_r${++handleSeq}`;
        const h: ReplayHandle = {
          handle,
          askId: ask.id,
          to: ask.to,
          mission: ask.mission,
          tradeId,
          triggerPrice: numOrNull(orderInput.trigger_price),
          price: fillPrice ?? numOrNull(orderInput.price),
          state,
          filledQty,
        };
        replayHandles.set(handle, h);
        return h;
      };
      const handlePayload = (h: ReplayHandle) => ({
        handle: h.handle,
        trade_id: h.tradeId,
        state: h.state,
        price: h.price,
        qty: h.filledQty,
        trigger_price: h.triggerPrice,
        slippage: null,
        fee_usd: null,
        at: lastEventAt,
      });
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
        // owner's closable, net of what every other resting sell already locks (door rules 13, 27, 29), as live's
        // closableOf nets every sell in flight: a stop of 0.5 and a limit of 0.6 can't both rest over 0.999.
        const closable = owner.state === "live" ? owner.position : 0n;
        // `"held"` over a resting stop, as the door does it: a stop or stop_loss_limit is a move (door rule 27,
        // decideStop's rule 28 checks) of the one resting stop, its lock counted again, and it is taken off only once
        // the new one fits; any other resting sell is sized to what the stop leaves, and the stop stays.
        let replaced: (typeof stops)[number] | undefined;
        if (body.order.qty === "held" || body.replace === true) {
          // The door's resting stop (activeStop): a stop_loss, stop_loss_limit, or oco's stop arm of the mission, oldest first.
          const resting = stops.filter((s) => s.ask.mission === owner.id && s.kind === "stop");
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
        // One lock for every resting sell, as live's closableOf (positions.ts:191) nets every sell in flight (door rules
        // 13, 27, 29): what the other resting asks lock, an oco's two arms once, less the stop a move replaces.
        const reserved = lockedBy(owner.id) - (replaced ? baseAmountOf(mode.moves(replaced.ticket)) : 0n);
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
          // Live's words: decideStop for a stop (engine.ts:273), decideClose for a sized close (engine.ts:233).
          const reason = isStopType ? `only ${closable - reserved} is left to lock on this coin` : `only ${closable - reserved} is left to close`;
          refused.push({ at: lastEventAt, step: "policy", reason });
          return { ask: ask.id, status: "refused", reason };
        }
        let fitted: Ticket;
        try {
          // an oco has no single trigger to fit (its triggers rest nested: the arming below fits each arm)
          // As live: admitStop (door.ts:508) and admitClose → closingTrade (door.ts:423, placement trading.ts:971).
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
        const h = mintHandle(String(recordedOf(owner.id)), "resting", 0, null);
        if (isLimitClose) {
          stops.push({ kind: "limit", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), resting: true, handle: h.handle });
        } else if (isTargetType) {
          stops.push({ kind: "target", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), handle: h.handle });
        } else if (orderType === "oco") {
          const oco = fitted as unknown as { stop_loss?: { trigger_price?: string; price?: string }; take_profit?: { trigger_price?: string; price?: string } };
          // Both arms must fit before either rests. A fitting refusal leaves neither arm in the book.
          const arms: { kind: "stop" | "target"; ticket: Ticket }[] = [];
          try {
            const legFit = (kind: "stop" | "target", price: string | undefined, att: { trigger_price?: string } | undefined): Ticket => mode.fit({ ...(fitted as unknown as Record<string, unknown>), type: kind === "stop" ? (price !== undefined ? "stop_loss_limit" : "stop_loss") : (price !== undefined ? "take_profit_limit" : "take_profit"), trigger_price: decimalText(att?.trigger_price ?? "0"), ...(price !== undefined ? { price } : {}) } as never, instrument, null, "stop", held ? "held" : true);
            if (oco.stop_loss) arms.push({ kind: "stop", ticket: legFit("stop", oco.stop_loss.price, oco.stop_loss) });
            if (oco.take_profit) arms.push({ kind: "target", ticket: legFit("target", oco.take_profit.price, oco.take_profit) });
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            const step = error instanceof Refused ? error.step : "instrument";
            refused.push({ at: lastEventAt, step, reason });
            return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
          }
          for (const a of arms) stops.push({ kind: a.kind, ticket: a.ticket, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), oco: true, handle: h.handle });
        } else {
          stops.push({ kind: "stop", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), handle: h.handle });
        }
        return { ask: ask.id, status: "resting", filled: "0", value: handlePayload(h) };
      }
      const live = openMission();
      // To close is the ask side that meets the bid, in the mode's words (door-bridge.ts:200: never a side's name).
      const isCloseAsk = testFills.bidirectional ? body.order.reduce_only === true : body.order.side === testFills.closeSide;
      if (isCloseAsk) {
        const owner = ask.mission !== undefined
          ? (missionBook.has(ask.mission) ? (book.missions.get(missionBook.get(ask.mission)!) ?? null) : null)
          : openMission();
        const m = owner && owner.state === "live" && owner.position > 0n ? owner : null;
        if (!m) {
          const reason = `mission ${ask.mission ?? ""} has no trade to close`;
          refused.push({ at: lastEventAt, step: "mission", reason });
          return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
        }
        // A "held" resting sell over a resting stop is sized to what the stop leaves (closeMission, as admitClose).
        const rep = closeMission(ask, m, body.order);
        if (rep.status === "refused" || rep.status === "failed") {
          return { ...rep, error: { kind: rep.status === "refused" ? "refused" : "venue", message: rep.reason ?? "close failed" } };
        }
        const h = mintHandle(String(recordedOf(m.id)), rep.status === "done" ? "filled" : "resting", rep.filled !== undefined ? Number(rep.filled) : 0, rep.price ?? null);
        const lastPending = pending[pending.length - 1];
        if (lastPending && lastPending.askId === ask.id) lastPending.handle = h.handle;
        return { ...rep, value: handlePayload(h) };
      }
      if (live) {
        refused.push({ at: lastEventAt, step: "scope", reason: "a trade is already open" });
        return { ask: ask.id, status: "refused", reason: "a trade is already open", error: { kind: "refused", message: "a trade is already open" } };
      }
      let asked;
      try { asked = readTrade({ [mode.name]: askTradeJson(body.order) }); }
      catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const step = error instanceof Refused ? error.step : "instrument";
        refused.push({ at: lastEventAt, step, reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      if (mode.moves(asked.ticket).kind === "spend") {
        const reason = "the replay can't size a spend-sized order";
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      const attachedStop = body.order.stop_loss?.trigger_price;
      let fittedStop: Ticket | null = null;
      try {
        fittedStop = attachedStop !== undefined ? mode.fit(mode.close(asked.ticket, { ...baseOf(mode.moves(asked.ticket)), amount: String(baseAmountOf(mode.moves(asked.ticket))) }, { type: testFills.stopType, trigger_price: decimalText(attachedStop) }), instrument, null, "stop", true) : null;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const step = error instanceof Refused ? error.step : "instrument";
        refused.push({ at: lastEventAt, step, reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      if (!(await admit(lastEventAt, asked, true))) {
        const reason = refused[refused.length - 1]?.reason ?? "the door said no";
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      const m = apply(book, { kind: "started", assets: batch.assets });
      const noted = ask.mission;
      missionAlias.set(m.id, noted);
      missionBook.set(noted, m.id);
      spent = 0n;
      apply(book, { kind: "sent", mission: m.id });
      const o: Order = { mission: m.id, opens: true, side: toward(asked.ticket), left: baseAmountOf(mode.moves(asked.ticket)), notBefore: lastEventAt + costs.delay_ms, firstFill: true, filled: 0n, priceSum: 0n };
      const h = mintHandle(String(noted), "resting", 0, null);
      if (attachedStop !== undefined) stops.push({ kind: "stop", ticket: fittedStop!, ask: { id: `stop_${ask.id}`, to: ask.to, mission: m.id }, nextBar: containingBar(), handle: h.handle });
      order = o;
      pending.push({ askId: ask.id, to: ask.to, order: o, handle: h.handle });
      return { ask: ask.id, status: "resting", filled: "0", value: handlePayload(h) };
    }
    const reason = `unsupported door tool ${v2.data.tool}`;
    refused.push({ at: lastEventAt, step: "kind", reason });
    return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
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
    // OCO arms both touched inside one bar settle from smaller bars (9.4b), coarse
    // before fine. Walk the smaller intervals until one splits the tie; with none to read, the exit that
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
    // Independent exits are charged separately. Only the two arms of one OCO compete.
    const pair = entry.oco
      ? stops.find((s) => s.oco && s.kind !== entry.kind && s.ask.id === entry.ask.id && s.ask.mission === entry.ask.mission && s.nextBar <= index)
      : undefined;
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
            const h = winning.handle ? replayHandles.get(winning.handle) : undefined;
            if (h) emitOrderUpdate(h, "rejected", null, 0, batch.bars[index]![0] + ms);
            else takeConnection(winnerAsk.to, { ask: winnerAsk.id, status: "failed", reason: done.refused, trade: String(recordedOf(owner.id)) }, winnerAsk.id);
          } else {
            if (sellable(owner.position) === 0n) leaveDust(owner.id);
            const h = winning.handle ? replayHandles.get(winning.handle) : undefined;
            if (h) emitOrderUpdate(h, "filled", Number(decimal(priced)), Number(filledOf(units)), batch.bars[index]![0] + ms);
            if (!retireIfClosed(owner.id) && !h) {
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
        const h = entry.handle ? replayHandles.get(entry.handle) : undefined;
        if (h) emitOrderUpdate(h, "rejected", null, 0, bar[0] + ms);
        else takeConnection(stopAsk.to, { ask: stopAsk.id, status: "failed", reason: done.refused, trade: String(recordedOf(owner.id)) }, stopAsk.id);
      } else {
        if (sellable(owner.position) === 0n) leaveDust(owner.id);
        const h = entry.handle ? replayHandles.get(entry.handle) : undefined;
        if (h) emitOrderUpdate(h, "filled", Number(decimal(priced)), Number(filledOf(units)), bar[0] + ms);
        if (!retireIfClosed(owner.id) && !h) {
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
    // A flat mission releases all its resting exits. While the mission still holds a position,
    // only the winner's own OCO sibling leaves.
    if (owner.position === 0n) {
      for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.ask.mission === owner.id) stops.splice(i, 1);
      retireIfClosed(owner.id);
    } else if (entry.oco) {
      const sibling = stops.findIndex((s) => s.oco && s.kind !== entry.kind && s.ask.id === entry.ask.id && s.ask.mission === entry.ask.mission);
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

  const fileUses = batch.file ? usesMapOf(batch.file) : {};

  const recordedToolRows = new Map<string, RecordedToolRow | null>();
  for (const row of batch.recordedTools ?? []) {
    // Duplicate identities are ambiguous, even if their contents happen to agree.
    recordedToolRows.set(row.cause, recordedToolRows.has(row.cause) ? null : row);
  }
  const recordedMissions = new Set<number>();
  const pendingTools = new Map<RecordedToolRow, { ask: Ask; reply: RecordedToolReply }>();
  const missingTool = (tool: string) => new Error(`no compatible recorded answer for ${tool} in this window; declare in_test: "skip" for optional effects`);

  /** Money goes through the replay door. Effectful thread calls wait for their recorded replies. */
  /** A block that failed with no `try` aborts its mission. Holding money, it is flattened as live does it (the kill
   *  `mission_aborted`): its resting stops cancelled, its position closed at market, the raise on the report. */
  const abortedSeen = new Set<number>();
  const flattenAborted = (ans: { trace?: { lines?: { mission: number; block: string; to: string }[] } }) => {
    for (const line of ans.trace?.lines ?? []) {
      if (line.to !== "failed" || abortedSeen.has(line.mission)) continue;
      abortedSeen.add(line.mission);
      const found = [...book.missions.entries()].find(([id, m]) => recordedOf(id) === line.mission && m.state !== "closed");
      if (!found || found[1].state !== "live") continue;
      const [bookId, m] = found;
      kills.push({ at: lastEventAt, id: `mission_aborted:mission-${line.mission}`, level: "flatten", change: "raised" });
      for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.ask.mission === line.mission) stops.splice(i, 1);
      closeMission({ mission: bookId, id: `abort:${line.mission}`, to: "abort", body: { order: { side: testFills.closeSide, type: "market" } } } as unknown as Ask, m, undefined);
    }
  };

  const handleCommit = async (ans: { answer?: string; outbox?: Ask[] }) => {
    for (const ask of ans.outbox ?? []) {
      const v2 = ReplayV2Body.safeParse(ask.body ?? {});
      // Routed by operation and the guest flag, exactly as live (recorded-tool `routeToolAsk`): door operations
      // go to the replay door even with the flag false; an affirmative flag on any other operation is a conflict
      // and is refused here with no effect, never a recorded reply and never the door.
      const route = routeToolAsk(v2.success ? v2.data.tool : null, v2.success ? v2.data.money : undefined);
      if (route === "conflict") {
        take({ kind: "connection", id: ask.id, connection: ask.to, error: { kind: "refused", message: `the ask names a conflicting money flag for ${v2.success ? v2.data.tool : "unknown"}`, ask: ask.id } });
        continue;
      }
      // A strategy's note in a test is part of the calculation, not the record: it is dropped, and nothing waits on it.
      if (ask.to === "journal" && (ask.body as { type?: unknown } | undefined)?.type === "note") continue;
      if (ask.to === "scout" || ask.to === "journal" || ask.to === "user" || (v2.success && v2.data.tool.startsWith("sys."))) {
        const yes = batch.scout_pass === true && v2.success && v2.data.tool === "sys.scout.ask" ? scoutYes((v2.data.input as { output_schema?: unknown } | undefined)?.output_schema) : null;
        if (yes) {
          // The answer itself, typed by the ask's output_schema (agent-channel): the composer binds it as the value.
          takeConnection(ask.to, { ask: ask.id, value: yes.value }, ask.id);
        } else if (batch.scout_pass === true && v2.success && v2.data.tool === "sys.scout.ask") {
          // A yes the schema can't decide on its own (a size with no default) is not invented: the ask fails, so a
          // `try` call binds ok: false and the strategy's own fallback runs.
          take({ kind: "connection", id: ask.id, connection: ask.to, error: { kind: "unanswered", message: "the Scout gives no answer in this test: the ask's output_schema decides no value", ask: ask.id } });
        } else {
          unmatched.push({ at: lastEventAt, connection: ask.to, tool: v2.success ? v2.data.tool : ask.id });
          if (v2.success) {
            takeConnection(ask.to, { ask: ask.id, value: { answered: false, value: null } }, ask.id);
          }
        }
        continue;
      }
      // Non-door operations wait for their recorded replies (or run pure), never the door.
      if (v2.success && route === "bus") {
        const tool = resolveThreadTool(v2.data.tool, fileUses);
        if (fileUses[ask.to]?.in_test === "block") throw new Error(`${v2.data.tool} is blocked by in_test`);
        const input = v2.data.input ?? {};
        if (pureTools.has(tool)) {
          const result = runPureTool(tool, input);
          if (!result) throw new Error(`no pure runner for ${tool}`);
          const reply: RecordedToolReply = "error" in result
            ? { version: 2, status: "failed", error: result.error }
            : { version: 2, status: "done", value: z.json().parse(result.output ?? null) };
          take(toolReplyEvent(ask.id, ask.to, lastEventAt, reply));
          continue;
        }
        const row = recordedToolRows.get(TOOL_ASK_CAUSE + ask.id);
        if (!row || !recordedMissions.has(ask.mission) || row.mission_id !== ask.mission ||
            row.visible_at < lastEventAt || pendingTools.has(row)) throw missingTool(v2.data.tool);
        const parsed = RecordedToolContent.safeParse(JSON.parse(row.content));
        if (!parsed.success || parsed.data.connection !== ask.to || parsed.data.tool !== tool ||
            canonicalHash(parsed.data.input) !== canonicalHash(input)) throw missingTool(v2.data.tool);
        pendingTools.set(row, { ask, reply: parsed.data.answer });
        continue;
      }
      const report = await doorAsk(ask);
      // Market orders queued in `pending` reply when `deliverPending` fills them (with real net qty & fill price).
      if (pending.some((p) => p.askId === ask.id)) continue;
      // A refusal or failure reaches the strategy as an error, exactly as live's runtime sends it: the call fails, so
      // without `try` the mission is aborted (and, holding money, flattened), and with `try` it binds `ok: false`.
      if (report.error || report.status === "refused" || report.status === "failed") {
        take({
          kind: "connection", id: ask.id, connection: ask.to,
          error: { kind: report.error?.kind ?? (report.status === "refused" ? "refused" : "venue"), message: report.error?.message ?? report.reason ?? "order failed", ask: ask.id },
        });
        continue;
      }
      takeConnection(ask.to, report.value !== undefined ? { ask: ask.id, value: report.value } : report, ask.id);
    }
  };

  const pureTools = pureToolsOf(batch.surface);
  const AnswerEnvelope = z.looseObject({
    answer: z.string().optional(),
    event: z.string().optional(),
    plan: z.record(z.string(), z.unknown()).optional(),
    calls: z.array(z.object({ connection: z.string(), tool: z.string(), input: z.unknown() })).optional(),
    outbox: z.array(z.looseObject({ id: z.string(), mission: z.number(), block: z.string(), block_id: z.string().optional(), to: z.string(), body: z.unknown() })).optional(),
  });

  const drain = async () => {
    let ans = AnswerEnvelope.parse(link.next());
    for (let guard = 0; guard < 100_000; guard++) {
      if (ans.answer === "idle") return;
      if (ans.answer === "gather") {
        if (ans.plan && Object.keys(ans.plan).length > 0) {
          const parsedPlan = GatherPlan.safeParse(ans.plan);
          const planAnswers = parsedPlan.success
            ? await runGatherPlan(parsedPlan.data, undefined, fileUses)
            : Object.fromEntries(
                Object.keys(ans.plan).map((k) => [
                  k,
                  { error: { kind: "invalid_plan", message: parsedPlan.error.issues[0]?.message ?? "invalid gather plan" } },
                ]),
              );
          ans = AnswerEnvelope.parse(JSON.parse(link.answer({ answers: planAnswers })));
          continue;
        }
        const calls = ans.calls ?? [];
        const answers: { connection: string; answered_at: number; output?: unknown; error?: { kind: string; message: string } }[] = [];
        for (const call of calls) {
          const event = String(ans.event ?? "");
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
        ans = AnswerEnvelope.parse(JSON.parse(link.answer({ answers })));
        continue;
      }
      if (ans.answer === "commit") {
        await handleCommit(ans);
        flattenAborted(ans as Parameters<typeof flattenAborted>[0]);
        ans = AnswerEnvelope.parse(link.next());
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
  /** Deliver the terminal report a pending door ask was waiting on (net received qty for opening fills). */
  const deliverPending = (o: Order) => {
    const i = pending.findIndex((p) => p.order === o);
    if (i < 0) return;
    const p = pending.splice(i, 1)[0]!;
    const avgPrice = o.filled > 0n ? Number(decimal(o.priceSum / o.filled)) : null;
    const netUnits = o.opens ? (book.missions.get(o.mission)?.position ?? o.filled) : o.filled;
    const netQty = Number(filledOf(netUnits));
    if (p.isClose) {
      takeConnection(
        p.to,
        {
          ask: p.askId,
          value: {
            trade_id: p.tradeId ?? String(recordedOf(o.mission)),
            state: "filled",
            price: avgPrice ?? currentBar()[4],
            qty: netQty,
            pnl_usd: null,
            slippage: null,
            at: lastEventAt,
          },
        },
        p.askId,
      );
      return;
    }
    const h = p.handle ? replayHandles.get(p.handle) : undefined;
    if (h) {
      h.state = "filled";
      if (avgPrice !== null) h.price = avgPrice;
      h.filledQty = netQty;
      takeConnection(
        p.to,
        {
          ask: p.askId,
          value: {
            handle: h.handle,
            trade_id: h.tradeId,
            state: "filled",
            price: h.price,
            qty: netQty,
            trigger_price: h.triggerPrice,
            slippage: null,
            fee_usd: null,
            at: lastEventAt,
          },
        },
        p.askId,
      );
      return;
    }
    takeConnection(p.to, { ask: p.askId, status: "done", filled: filledOf(netUnits), ...(avgPrice !== null ? { price: avgPrice } : {}), trade: String(recordedOf(o.mission)) }, p.askId);
  };

  const failPending = (o: Order, reason: string) => {
    const i = pending.findIndex((p) => p.order === o);
    if (i < 0) return;
    const p = pending.splice(i, 1)[0]!;
    const h = p.handle ? replayHandles.get(p.handle) : undefined;
    if (h) h.state = "rejected";
    takeConnection(p.to, { ask: p.askId, error: { kind: "venue", message: reason, ask: p.askId } }, p.askId);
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
  const barCapFor = (bar: readonly [number, number, number, number, number, number | null]): bigint =>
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
  const loadCtx = JSON.stringify({ in_test: true, unsupplied: batch.unsupplied ?? [], inputs: batch.values, ...(batch.sys ? { sys: batch.sys } : {}) });
  const loaded = JSON.parse(link.load(file, "null", batch.surface!, loadCtx)) as { refused?: string[] };
  if (loaded.refused?.length) throw new Error(`composer load refused: ${loaded.refused.join("; ")}`);
  // Scout history has its own connection. A cause can occur multiple times, so merge by visibility
  // and journal sequence after flattening the buckets (A, B, A must not become A, A, B).
  const scoutRows = Object.values(batch.scoutAnswered).flatMap((rows) => rows.map((row) => ({
    kind: "connection" as const,
    id: row.cause,
    connection: "scout",
    body: { ...(row.mission !== undefined ? { mission: row.mission } : {}), tool: row.tool, input: row.input },
    time: row.at,
    visible_at: row.visible_at ?? row.at,
    seq: row.seq ?? 0,
  })));
  const toolRows = (batch.recordedTools ?? []).map((row) => ({
    kind: "recorded_tool" as const, id: row.cause, time: row.at, visible_at: row.visible_at, seq: row.seq, row,
  }));
  const journalRows = [...scoutRows, ...toolRows].sort((a, b) => a.visible_at - b.visible_at || a.seq - b.seq);
  const events: Iterable<ReplayEvent> = batch.events !== undefined
    ? [...batch.events, ...journalRows].sort((a, b) => (a.visible_at ?? a.time) - (b.visible_at ?? b.time))
    : streamBatchEvents({
        file,
        interval: batch.interval ?? "1m",
        from: batch.from ?? (batch.bars[0]?.[0] ?? 0),
        to: batch.to ?? ((batch.bars[batch.bars.length - 1]?.[0] ?? 0) + ms),
        ms,
        bars: batch.bars,
        others: batch.others,
        extraBars: batch.extraBars,
        data: batch.data,
        thread: batch.thread,
        assets: batch.assets,
        missions: batch.missions ?? [],
        journalRows,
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
      const mission = (event.body as { mission?: unknown; closed?: boolean } | undefined);
      if (event.connection === "mission" && typeof mission?.mission === "number" && !mission.closed) {
        noteMission(mission.mission);
        recordedMissions.add(mission.mission);
      }
      if (event.connection === "scout") {
        take({ kind: "connection", id: event.id, connection: "scout", time: t, body: event.body });
      } else {
        takeConnection(event.connection, event.body, event.id);
      }
    } else if (event.kind === "recorded_tool") {
      const pendingTool = pendingTools.get(event.row);
      recordedToolRows.delete(event.row.cause);
      if (pendingTool) {
        pendingTools.delete(event.row);
        take(toolReplyEvent(pendingTool.ask.id, pendingTool.ask.to, t, pendingTool.reply));
      }
    } else if (event.kind === "data") take({ kind: "data", id: event.id, room: event.room, time: event.time, visible_at: event.visible_at, body: event.body });
    else take({ kind: "clock", id: event.id, room: event.room, time: event.time });
    lastEventAt = t;
    await drain();
    walk(t);
    await drain();
  }
  walk(Number.POSITIVE_INFINITY);
  await drain();
  for (const { ask } of pendingTools.values()) throw missingTool(ReplayV2Body.parse(ask.body).tool);
  const end = openMission();
  // A venue with no trade sizes (`volume: null`, room.bar) caps nothing: the report says so instead of filling nothing.
  if (batch.bars.some((b) => (b as unknown[])[5] === null || (b as unknown[])[5] === undefined)) {
    fidelity_gaps.push("The venue reports no trade volume, so fills weren't capped by a share of each bar's volume.");
  }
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

/**
 * The Scout's "yes" in a test (system.mdx, In a test), shaped to what the ask's `output_schema` asks for: a boolean is
 * true, a field with a `default` takes it, an object is its required fields. Anything the schema doesn't decide on its
 * own, such as a size with no default, is not guessed: null, and the ask goes unanswered.
 */
export function scoutYes(schema: unknown): { value: unknown } | null {
  if (schema === undefined || schema === null) return { value: true };
  if (typeof schema !== "object") return null;
  const s = schema as { type?: unknown; default?: unknown; const?: unknown; properties?: Record<string, unknown>; required?: unknown };
  if (s.default !== undefined) return { value: s.default };
  if (s.const !== undefined) return { value: s.const };
  if (s.type === "boolean") return { value: true };
  if (s.type === "object") {
    const out: Record<string, unknown> = {};
    const required = Array.isArray(s.required) ? (s.required as string[]) : [];
    for (const key of required) {
      const field = scoutYes(s.properties?.[key]);
      if (!field) return null;
      out[key] = field.value;
    }
    return { value: out };
  }
  return null;
}
