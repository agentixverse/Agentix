/**
 * Full-scope Pareto Agentix replay engine:
 * Runs `composer.wasm` + `decide`/`apply` + `fill-math.ts` + pure tools (`indicators.*`),
 * producing deterministic fills (with node trace metadata) + equity/drawdown curve.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { Amounts, canonicalHash, clockMs, decimalText, Money, Refused, scaled, type MoneyWire } from "@agentix/kernel";
import {
  assetsSubject,
  baseAmountOf,
  baseOf,
  checkTestable,
  Exit,
  readTrade,
  exitSideOf,
  ticketFiresAtOnce,
  type AssetList,
  type Ticket,
  type TradeJson,
} from "@agentix/modes";
import type { Instrument, Quote } from "@agentix/spec";
import { apply, decideClose, decideStart, decideStop, missionOf, NO_KILLS, type Book, type Rules } from "../../trading/engine";
import { assetRules, atRisk, doorQuestion, withBuffer } from "../../trading/instruments";
import type { Bar } from "../bars";
import { RecordedToolReply, resolveThreadTool, routeToolAsk, TOOL_ASK_CAUSE, toolReplyEvent } from "../composer/recorded-tool";
import type { SystemContext } from "../composer/system";
import { composerThreshold, factVars, refuseOverThreshold, type Threshold } from "../composer/wasm";
import { resolveRoomPattern } from "../lanes";
import { GatherPlan, runGatherPlan, runPureTool, type PureInvokeFn, type UsesMap } from "../pure-tools";
import { decimal, e18, firedInBar, firstTouched, losesMore, moneyOf, notional, slipped, unitsForBudget, volumeCap } from "./fill-math";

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
  } catch {
    // handled by composer.load
  }
  return out;
}

type Unit = bigint;
const WASM_URL = new URL("../../../../composer/dist/composer.wasm", import.meta.url);

export type ReplayLink = {
  load(file: string, saved: string, surface: string, context?: string): string;
  take(event: unknown): string;
  next(): { answer: string; [k: string]: unknown };
  answer(answers: unknown): string;
};

export async function makeInProcessInstance(): Promise<ReplayLink> {
  const bytes = readFileSync(WASM_URL);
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
      return readPacked((ex[fn] as (...args: unknown[]) => bigint)(p, l));
    } finally {
      ex.composer_free(p, l);
    }
  };
  const call3 = (fn: string, a: string, b: string, c: string): string => {
    const [p, l] = writeStr(a);
    const [q, m] = writeStr(b);
    const [r, n] = writeStr(c);
    try {
      return readPacked((ex[fn] as (...args: unknown[]) => bigint)(p, l, q, m, r, n));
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

const triggerOfTicket = (t: Ticket): string => ("trigger_price" in t && typeof t.trigger_price === "string" ? t.trigger_price : "");

function unitsOf(q: number | string, decimals: number, asset: string): bigint {
  const text = decimalText(q);
  const [, frac = ""] = text.split(".");
  if (frac.length > decimals) throw new Refused("instrument", `${text} has more places than the ${decimals} decimals of ${asset}`);
  return scaled(text, decimals);
}

function venueStop(ticket: Ticket, closeSide: string): { order_type: string; side: string; trigger_price?: string } {
  const t = ticket as unknown as { trigger_price?: string; side?: string };
  return { order_type: "stop", side: t.side ?? closeSide, trigger_price: t.trigger_price };
}

/** Collect node id -> title map from strategy file tree for per-fill trace metadata. */
function indexNodeTitles(file: string): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const doc = JSON.parse(file) as { tree?: unknown };
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      const n = node as { id?: unknown; title?: unknown; children?: unknown; then?: unknown; else?: unknown };
      if (typeof n.id === "string") {
        map.set(n.id, typeof n.title === "string" ? n.title : n.id);
      }
      if (n.children) walk(n.children);
      if (n.then) walk(n.then);
      if (n.else) walk(n.else);
    };
    walk(doc.tree);
  } catch {
    // ignore
  }
  return map;
}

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
  rooms: z
    .record(
      z.string(),
      z.looseObject({ from: z.string().optional(), room: z.string(), last: z.number().optional(), wake: z.unknown().optional() }),
    )
    .optional(),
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
        const cmp = s.room && cur.room ? s.room.localeCompare(cur.room) : s.kind.localeCompare(cur.kind);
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

export type BatchEvent =
  | { kind: "data"; id: string; room: string; time: number; visible_at: number; body: unknown[] }
  | { kind: "clock"; id: string; room: string; time: number; visible_at: number }
  | { kind: "connection"; id: string; connection: string; time: number; visible_at: number; body: unknown };

type ReplayEvent = BatchEvent | { kind: "recorded_tool"; id: string; time: number; visible_at: number; row: RecordedToolRow };
type RecordedToolRow = { cause: string; mission_id: number; at: number; visible_at: number; seq: number; content: string };
const RecordedToolContent = z.strictObject({ connection: z.string(), tool: z.string(), input: z.json(), answer: RecordedToolReply });

export type Batch = {
  assets: AssetList;
  thread: string;
  trade: TradeJson;
  bars: readonly Bar[];
  ms: number;
  first: number;
  others: Record<string, { ms: number; bars: readonly Bar[] }>;
  extraBars?: Record<string, { ms: number; bars: readonly Bar[] }>;
  data: Record<string, readonly Item[]>;
  fingerprint: string;
  rules: Rules;
  allowed: { modes: readonly string[]; stop: boolean; oco: boolean; orderTypes?: Record<string, readonly string[]>; kinds: readonly string[] };
  instrument: Instrument;
  starting: MoneyWire[] | null;
  thresholds: Threshold[];
  usd: { asset: string; ms: number; bars: readonly Bar[] } | null;
  hasUsdLimit: boolean;
  recorded: [number, boolean][];
  disarmed: { block: string; in_test: "pass" | "block"; why: string }[];
  gaps: string[];
  costs: Costs[];
  feeIn: "received" | "quote";
  values: Record<string, number>;
  sweep: Record<string, number>[];
  cost_sources: Partial<Record<CostName, string>>;
  file: string | null;
  surface: string | null;
  events?: BatchEvent[];
  interval?: string;
  from?: number;
  to?: number;
  missions?: readonly { at: number; mission: number }[];
  dataTopics?: Record<string, string>;
  toolAnswered: Record<string, { cause: string; at: number; connection: string; tool: string; answer: unknown }>;
  recordedTools?: readonly RecordedToolRow[];
  scoutAnswered: Record<string, { cause: string; at: number; visible_at?: number; seq?: number; tool: string | null; input: unknown; mission?: number }[]>;
  scout_pass?: boolean;
  unsupplied?: string[];
  sys?: SystemContext;
};

export type Ask = { id: string; mission: number; block: string; block_id?: string; to: string; body: unknown };

export type EquityPoint = {
  time: number;
  equity: number;
  drawdownPct: number;
  price: number;
};

export type ReplayFill = {
  mission: number;
  at: number;
  assets: AssetList;
  side: string;
  qty: MoneyWire;
  price: string;
  fee: MoneyWire;
  pnl?: MoneyWire;
  basis: string;
  simulated: true;
  block_id: string | null;
  block_title: string | null;
  signal_time: number | null;
  signal_price: number | null;
  reason: string;
};

export type ReplayReport = {
  costs: Costs;
  fills: ReplayFill[];
  equityCurve: EquityPoint[];
  refused: { at: number; step: string; reason: string }[];
  unmatched: { at: number; connection: string; tool: string }[];
  kills: { at: number; id: string; level: "reduce" | "flatten"; change: "raised" | "lifted" }[];
  realized: Record<string, string>;
  fees: Record<string, string>;
  still_open: number;
  held_at_end: string;
  dust_left: number;
  fidelity_gaps: string[];
  hash: string;
};

type TraceMeta = {
  block_id: string | null;
  block_title: string | null;
  signal_time: number | null;
  signal_price: number | null;
  reason: string;
};

type Order = {
  mission: number;
  opens: boolean;
  side: string;
  left: Unit;
  budget?: bigint;
  notBefore: number;
  firstFill: boolean;
  filled: Unit;
  priceSum: bigint;
  trace: TraceMeta;
};
type Pending = { askId: string; to: string; order: Order; handle?: string; isClose?: boolean; tradeId?: string };

async function replayCosts(batch: Batch, costs: Costs, link: ReplayLink, pureInvoke?: PureInvokeFn): Promise<ReplayReport> {
  const { instrument, ms } = batch;
  const trade = readTrade(batch.trade);
  const { mode } = trade;
  checkTestable(mode);
  const testFills = mode.test!.fills;
  let ticket: Ticket = trade.ticket;
  const quote = { asset: instrument.quote, decimals: batch.starting?.find((m) => m.asset === instrument.quote)?.decimals ?? instrument.quote_decimals ?? 6 };
  const mv0 = mode.moves(ticket);
  const qty0 = { ...baseOf(mv0), amount: mv0.kind === "size" ? mv0.qty.amount : "0" };
  const toward = (t: Ticket) => (mode.meets(t) === "ask" ? testFills.openSide : testFills.closeSide);
  const held: Map<string, { amount: Unit; decimals: number }> | null = batch.starting
    ? new Map(batch.starting.map((m) => [m.asset, { amount: BigInt(m.amount), decimals: m.decimals }]))
    : null;
  const realized = new Amounts();
  const fees = new Amounts();
  const fills: ReplayFill[] = [];
  const equityCurve: EquityPoint[] = [];
  let peakEquity = 0;
  const refused: { at: number; step: string; reason: string }[] = [];
  const unmatched: { at: number; connection: string; tool: string }[] = [];
  const kills: { at: number; id: string; level: "reduce" | "flatten"; change: "raised" | "lifted" }[] = [];
  const fidelity_gaps: string[] = [];
  const nodeTitles = batch.file ? indexNodeTitles(batch.file) : new Map<string, string>();
  let spent = 0n;
  let openSide = testFills.openSide;
  let openEntryPrice = 0n;
  let lastEventAt = 0;

  const quoteScale = 10 ** quote.decimals;
  const baseScale = 10 ** qty0.decimals;
  const initialQuoteUnits = batch.starting?.find((m) => m.asset === quote.asset)?.amount ?? "0";
  const initialEquity = Number(initialQuoteUnits) / quoteScale;
  peakEquity = initialEquity;

  const sampleEquity = (bar: Bar) => {
    const closePrice = bar[4];
    let equity: number;
    if (held) {
      const cashUnits = held.get(quote.asset)?.amount ?? 0n;
      const baseUnits = held.get(qty0.asset)?.amount ?? 0n;
      equity = Number(cashUnits) / quoteScale + (Number(baseUnits) / baseScale) * closePrice;
    } else {
      const realizedQuote = Number(realized.toRecord()[quote.asset] ?? "0") / quoteScale;
      const m = openMission();
      const openBase = m ? Number(m.position) / baseScale : 0;
      const costQuote = Number(-spent) / quoteScale;
      equity = initialEquity + realizedQuote + (openBase > 0 ? openBase * closePrice - costQuote : 0);
    }
    if (equity > peakEquity) peakEquity = equity;
    const drawdownPct = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    equityCurve.push({
      time: bar[0] + ms,
      equity: Math.round(equity * 100) / 100,
      drawdownPct: Math.round(drawdownPct * 10_000) / 10_000,
      price: closePrice,
    });
  };

  const pendingRecorded: number[] = [];
  const missionAlias = new Map<number, number>();
  const missionBook = new Map<number, number>();
  const recordedOf = (bookId: number) => missionAlias.get(bookId) ?? bookId;
  const noteMission = (recorded: number) => {
    pendingRecorded.push(recorded);
  };
  const book: Book = { orb: { id: 0, sectorId: 0, state: "connected", sectorActive: true, trades: true, rules: batch.rules, kills: NO_KILLS }, missions: new Map(), next: 0 };
  const openMission = () => {
    for (const [id, m] of book.missions) {
      if (m.state !== "closed") return m;
      book.missions.delete(id);
    }
    return null;
  };
  const closing = (heldUnits: Unit, trigger?: string) =>
    mode.close(ticket, { amount: String(heldUnits), asset: qty0.asset, decimals: qty0.decimals }, trigger === undefined ? undefined : { type: testFills.stopType, trigger_price: trigger });
  const sellable = (position: Unit) => baseAmountOf(mode.moves(mode.fit(closing(position), instrument, null, "close")));
  const filledOf = (units: Unit): string => {
    const text = units.toString().padStart(qty0.decimals + 1, "0");
    const whole = text.slice(0, text.length - qty0.decimals);
    const frac = text.slice(text.length - qty0.decimals).replace(/0+$/, "");
    return frac ? `${whole}.${frac}` : whole;
  };

  let order: Order | null = null;
  type ArmedStop = {
    kind: "stop" | "target" | "limit";
    ticket: Ticket;
    ask: { id: string; to: string; mission: number };
    nextBar: number;
    resting?: boolean;
    oco?: boolean;
    handle?: string;
    trace: TraceMeta;
  };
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
  const hasMissionEvent = batch.events !== undefined ? batch.events.some((e) => e.kind === "connection" && e.connection === "mission") : (batch.missions?.length ?? 0) > 0;
  const parsedFile = z
    .object({
      explore: z.unknown().optional(),
      tree: z.object({ id: z.string().optional() }).optional(),
    })
    .safeParse(JSON.parse(batch.file ?? "{}")).data;
  const fileExplore = parsedFile?.explore;
  const rootBlockId = parsedFile?.tree?.id ?? null;
  const exploreEveryMs =
    typeof fileExplore === "object" && fileExplore !== null && "every" in fileExplore
      ? clockMs(String((fileExplore as { every: unknown }).every))
      : null;
  const retiredMissions = new Set<number>();
  let autoMissionId = 1;
  const initialMissionStartAt =
    batch.from ??
    batch.bars[0]?.[0] ??
    (batch.events?.[0] ? (batch.events[0].visible_at ?? batch.events[0].time) : 0);
  let lastMissionStartedAt = initialMissionStartAt;
  let missionOpen = !hasMissionEvent;
  let nextExploreDueAt: number | null = null;

  const openAutoMission = (at: number) => {
    autoMissionId += 1;
    if (at > lastEventAt) lastEventAt = at;
    lastMissionStartedAt = at;
    missionOpen = true;
    nextExploreDueAt = null;
    noteMission(autoMissionId);
    take({ kind: "connection", id: `m${autoMissionId}`, connection: "mission", body: { mission: autoMissionId } });
  };

  const maybeOpenScheduledMission = (t: number): boolean => {
    if (hasMissionEvent || missionOpen || nextExploreDueAt === null || !Number.isFinite(t)) return false;
    if (t < nextExploreDueAt) return false;
    openAutoMission(t);
    return true;
  };

  const retireRecordedMission = (rec: number, closedAt = lastEventAt, noTrade = false): void => {
    if (retiredMissions.has(rec)) return;
    retiredMissions.add(rec);
    take({ kind: "connection", id: `mission:closed:${rec}`, connection: "mission", body: { mission: rec, closed: true } });
    if (!hasMissionEvent) {
      if (fileExplore === "once") {
        missionOpen = false;
        nextExploreDueAt = null;
      } else if (exploreEveryMs !== null) {
        const effectiveAt = Number.isFinite(closedAt) ? closedAt : lastEventAt;
        const dueAt = lastMissionStartedAt + exploreEveryMs;
        if (effectiveAt >= dueAt) {
          openAutoMission(effectiveAt);
        } else {
          missionOpen = false;
          nextExploreDueAt = dueAt;
        }
      } else {
        const effectiveAt = Number.isFinite(closedAt) ? closedAt : lastEventAt;
        if (noTrade && effectiveAt <= lastMissionStartedAt) {
          missionOpen = false;
          nextExploreDueAt = effectiveAt + ms;
        } else {
          openAutoMission(effectiveAt);
        }
      }
    }
  };

  const retireIfClosed = (bookMissionId: number, closedAt = lastEventAt): boolean => {
    const m = book.missions.get(bookMissionId);
    if (m && m.state !== "closed") return false;
    retireRecordedMission(recordedOf(bookMissionId), closedAt, false);
    return true;
  };

  const traceOfAsk = (ask: Ask, fallbackReason: string): TraceMeta => {
    const blockId = ask.block_id ?? ask.block ?? null;
    const blockTitle = blockId ? (nodeTitles.get(blockId) ?? ask.block ?? blockId) : null;
    const bar = currentBar();
    return {
      block_id: blockId,
      block_title: blockTitle,
      signal_time: lastEventAt || (bar ? bar[0] + ms : null),
      signal_price: bar ? bar[4] : null,
      reason: blockTitle ? `${fallbackReason}: ${blockTitle}` : fallbackReason,
    };
  };

  const fill = (mission: number, opens: boolean, side: string, units: Unit, price: Unit, at: number, basis: string, trace: TraceMeta): { refused?: string } => {
    const s = moneyOf(mode.name)({
      units,
      decimals: qty0.decimals,
      price,
      quoteDecimals: quote.decimals,
      side,
      words: testFills,
      feeBps: costs.fee_bps,
      feeIn: opens ? batch.feeIn : "quote",
    });
    if (testFills.bidirectional) {
      let pnl: MoneyWire | undefined;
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
      fills.push({
        mission: recordedOf(mission),
        at,
        assets: batch.assets,
        side,
        qty: { ...qty0, amount: String(units) },
        price: decimal(price),
        fee,
        ...(pnl ? { pnl } : {}),
        basis,
        simulated: true,
        ...trace,
      });
      apply(book, { kind: "filled", mission, opens, qty: units });
      checkThresholds(at + ms);
      return {};
    }
    if (held) {
      const payer = s.needsAsset === "quote" ? quote.asset : qty0.asset;
      if ((held.get(payer)?.amount ?? 0n) < s.needs) {
        return { refused: `not enough ${payer}: this needs ${s.needs}, and ${held.get(payer)?.amount ?? 0n} is free` };
      }
      held.set(qty0.asset, { amount: (held.get(qty0.asset)?.amount ?? 0n) + s.base, decimals: qty0.decimals });
      held.set(quote.asset, { amount: (held.get(quote.asset)?.amount ?? 0n) + s.quote, decimals: quote.decimals });
    }
    const feeAsset = s.feeAsset === "quote" ? quote : { asset: qty0.asset, decimals: qty0.decimals };
    const fee = { amount: String(s.fee), asset: feeAsset.asset, decimals: feeAsset.decimals };
    let pnl: MoneyWire | undefined;
    if (opens) {
      spent += s.quote;
    } else {
      const position = openMission()?.position ?? units;
      const share = (spent * units) / (position > 0n ? position : units);
      pnl = { amount: String(s.quote + share), asset: quote.asset, decimals: quote.decimals };
      spent -= share;
      realized.add(Money.from(pnl));
    }
    if (s.fee !== 0n) fees.add(Money.from(fee));
    fills.push({
      mission: recordedOf(mission),
      at,
      assets: batch.assets,
      side,
      qty: { ...qty0, amount: String(units) },
      price: decimal(price),
      fee,
      ...(pnl ? { pnl } : {}),
      basis,
      simulated: true,
      ...trace,
    });
    apply(book, { kind: "filled", mission, opens, qty: opens ? s.base : units });
    checkThresholds(at + ms);
    return {};
  };

  const leaveDust = (mission: number) => {
    const m = book.missions.get(mission);
    if (!m || m.position === 0n) return;
    dust++;
    apply(book, { kind: "sent", mission, closing: true });
    apply(book, { kind: "filled", mission, opens: false, qty: m.position });
  };

  let usdAt = 0;
  const standing = new Map<string, { level: "reduce" | "flatten"; why: string }>();
  let factsRead = "";
  const setKills = () => {
    const h = [...standing.values()];
    book.orb.kills = h.length ? { level: h.some((x) => x.level === "flatten") ? ("flatten" as const) : ("reduce" as const), why: h.map((x) => x.why) } : NO_KILLS;
  };
  const facts = () => ({ open_missions: openMission() ? 1 : 0, fills: fills.length, realized: realized.toRecord() });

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
      closeMission({ mission: openMission()!.id, id: "kill", block: "kill", to: "kill", body: { order: { side: testFills.closeSide, type: "market" } } }, openMission()!, undefined);
    }
  };

  type Measure = (i: Instrument, held: MoneyWire, venue: Quote | null) => { trade: Unit; committed: () => Unit; free: () => Unit; tradespace: () => Unit } | undefined;
  const measure =
    (closesAt: number): Measure =>
    (i_, heldQ, venueQ) => {
      if (!batch.hasUsdLimit || !batch.usd) return undefined;
      const usdBars = batch.usd.bars;
      while (usdAt + 1 < usdBars.length && usdBars[usdAt + 1]![0] + batch.usd.ms <= closesAt) usdAt++;
      const price = usdBars[usdAt];
      if (!price || price[0] + batch.usd.ms > closesAt) return undefined;
      const worth = (m: { amount: Unit; decimals: number }) => notional(m.amount, m.decimals, e18(price[4]), 8, true);
      const risk = atRisk(i_, heldQ, venueQ);
      const committedSum = () => [...book.missions.values()].reduce((n, m) => n + worth({ amount: m.position, decimals: qty0.decimals }), 0n);
      const cash0 =
        held === null
          ? 0n
          : [...held].reduce(
              (n, [asset, m]) =>
                n +
                (asset === "fiat:usd" || asset === quote.asset
                  ? m.decimals <= 8
                    ? m.amount * 10n ** BigInt(8 - m.decimals)
                    : m.amount / 10n ** BigInt(m.decimals - 8)
                  : worth({ amount: m.amount, decimals: m.decimals })),
              0n,
            );
      return { trade: withBuffer(worth({ amount: risk.amount, decimals: risk.decimals })), committed: committedSum, free: () => cash0 - committedSum(), tradespace: () => committedSum() };
    };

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
          await refuseOverThreshold(batch.thresholds, facts(), async (th, vars) => composerThreshold(th.code, vars));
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

  const admitStop = async (t: number) => {
    try {
      assetRules(instrument, { thread: batch.thread, assets: batch.assets, kinds: batch.allowed.kinds, modes: batch.allowed.modes, mode: mode.name, simulating: true });
      return true;
    } catch (error) {
      refused.push({ at: t, step: "kind", reason: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };

  const currentBar = (): Bar => {
    let best: Bar | undefined;
    for (const b of batch.bars) if (b[0] + ms <= lastEventAt || best === undefined) best = b;
    return best ?? batch.bars[0]!;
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
      order: { handle: h.handle, trade_id: h.tradeId, state, price: h.price, qty, trigger_price: h.triggerPrice, slippage: null, fee_usd: null, at },
    });
  };

  const ReplayV2Body = z.looseObject({ tool: z.string(), scope: z.string().optional(), input: z.unknown().optional(), money: z.boolean().optional() });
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
  const ReplayAmendInput = z.looseObject({ handle: z.string().min(1), trigger_price: ReplayPrice.optional(), price: ReplayPrice.optional(), qty: ReplayPrice.optional() });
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

  const doorAsk = async (ask: Ask): Promise<DoorReply> => {
    const v2 = ReplayV2Body.safeParse(ask.body ?? {});
    if (!v2.success) {
      const reason = "the venue got an ask it can't read";
      refused.push({ at: lastEventAt, step: "kind", reason });
      return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
    }
    const dot = v2.data.tool.lastIndexOf(".");
    const op = dot >= 0 ? v2.data.tool.slice(dot + 1) : v2.data.tool;

    const askTradeJson = (fragment: {
      side?: string;
      qty?: number | string;
      quote_qty?: number | string;
      type?: string;
      price?: number | string;
      trigger_price?: number | string;
      stop_loss?: { trigger_price?: number | string; price?: number | string };
      take_profit?: { trigger_price?: number | string; price?: number | string };
    }): Record<string, unknown> => {
      const base = (batch.trade as Record<string, Record<string, unknown>>)[mode.name]!;
      const frag: Record<string, unknown> = { ...base, ...(fragment.side !== undefined ? { side: fragment.side } : {}), ...(fragment.type !== undefined ? { type: fragment.type } : {}) };
      if (fragment.quote_qty !== undefined) {
        if (fragment.qty !== undefined) throw new Refused("instrument", "Choose a base quantity or a quote budget, not both");
        delete frag.qty;
        frag.quote_qty = { ...quote, amount: String(unitsOf(fragment.quote_qty, quote.decimals, quote.asset)) };
      }
      if (fragment.qty !== undefined && fragment.qty !== "held") frag.qty = { amount: String(unitsOf(fragment.qty, qty0.decimals, qty0.asset)), asset: qty0.asset, decimals: qty0.decimals };
      if (fragment.price !== undefined) frag.price = decimalText(fragment.price);
      if (fragment.trigger_price !== undefined) frag.trigger_price = decimalText(fragment.trigger_price);
      if (fragment.stop_loss !== undefined) {
        frag.stop_loss = {
          ...fragment.stop_loss,
          trigger_price: decimalText(fragment.stop_loss.trigger_price ?? "0"),
          ...(fragment.stop_loss.price !== undefined ? { price: decimalText(fragment.stop_loss.price) } : {}),
        };
      }
      if (fragment.take_profit !== undefined) {
        frag.take_profit = {
          ...fragment.take_profit,
          trigger_price: decimalText(fragment.take_profit.trigger_price ?? "0"),
          ...(fragment.take_profit.price !== undefined ? { price: decimalText(fragment.take_profit.price) } : {}),
        };
      }
      return frag;
    };

    if (op === "cancel") {
      const parsed = ReplayCancelInput.safeParse(v2.data.input ?? {});
      if (!parsed.success) {
        refused.push({ at: lastEventAt, step: "kind", reason: "invalid cancel input" });
        return { ask: ask.id, status: "refused", reason: "invalid cancel input", error: { kind: "refused", message: "invalid cancel input" } };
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
      if (h.state === "cancelled" || h.state === "filled") {
        return { ask: ask.id, status: "done", value: { handle: h.handle, state: h.state, filled_qty: h.filledQty, at: lastEventAt } };
      }
      for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.handle === h.handle) stops.splice(i, 1);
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
      if (!h || h.mission !== ask.mission) {
        const reason = h ? `order handle ${h.handle} does not belong to this mission` : `unknown order handle ${parsed.data.handle}`;
        refused.push({ at: lastEventAt, step: "kind", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      if (h.state === "filled") {
        return { ask: ask.id, status: "done", value: { handle: h.handle, state: "filled", trigger_price: h.triggerPrice, price: h.price, at: lastEventAt } };
      }
      const existingIdx = stops.findIndex((s) => s.handle === h.handle);
      const existingStop = existingIdx >= 0 ? stops[existingIdx]! : undefined;
      const owner = existingStop
        ? (book.missions.get(existingStop.ask.mission) ?? null)
        : missionBook.has(ask.mission)
          ? (book.missions.get(missionBook.get(ask.mission)!) ?? null)
          : openMission();
      if (!owner || owner.state !== "live") {
        const reason = `mission ${ask.mission} has no live trade to amend`;
        refused.push({ at: lastEventAt, step: "mission", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      const nextTrig = decimalText(parsed.data.trigger_price);
      if (existingStop) {
        const d = decideStop(book.orb, missionOf(owner), "composer", undefined, {
          triggerPrice: nextTrig,
          restingTrigger: triggerOfTicket(existingStop.ticket),
          currentPrice: String(currentBar()[4]),
          restingQty: baseAmountOf(mode.moves(existingStop.ticket)),
        });
        if ("refusal" in d) {
          refused.push({ at: lastEventAt, ...d.refusal });
          return { ask: ask.id, status: "refused", reason: d.refusal.reason, error: { kind: "refused", message: d.refusal.reason } };
        }
      }
      const qtyUnits =
        parsed.data.qty !== undefined && parsed.data.qty !== "held"
          ? unitsOf(parsed.data.qty, qty0.decimals, qty0.asset)
          : existingStop
            ? baseAmountOf(mode.moves(existingStop.ticket))
            : owner.position;
      let fitted: Ticket;
      try {
        const asked = readTrade({
          [mode.name]: askTradeJson({
            side: exitSideOf(openSide),
            type: parsed.data.price !== undefined ? "stop_loss_limit" : testFills.stopType,
            trigger_price: nextTrig,
            ...(parsed.data.price !== undefined ? { price: parsed.data.price } : {}),
            qty: filledOf(qtyUnits),
          }),
        });
        const atOnce = ticketFiresAtOnce(asked.ticket, exitSideOf(openSide), String(currentBar()[4]));
        if (atOnce) {
          refused.push({ at: lastEventAt, step: "policy", reason: atOnce });
          return { ask: ask.id, status: "refused", reason: atOnce, error: { kind: "refused", message: atOnce } };
        }
        fitted = mode.fit(asked.ticket, instrument, null, "stop", parsed.data.qty !== undefined && parsed.data.qty !== "held" ? true : "held");
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const step = error instanceof Refused ? error.step : "instrument";
        refused.push({ at: lastEventAt, step, reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      if (existingIdx >= 0) stops.splice(existingIdx, 1);
      stops.push({ kind: "stop", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), handle: h.handle, trace: traceOfAsk(ask, "amended_stop") });
      h.triggerPrice = numOrNull(parsed.data.trigger_price);
      if (parsed.data.price !== undefined) h.price = numOrNull(parsed.data.price);
      h.state = "resting";
      return { ask: ask.id, status: "resting", value: { handle: h.handle, state: "resting", trigger_price: h.triggerPrice, price: h.price, at: lastEventAt } };
    }

    if (op === "close") {
      const parsed = ReplayCloseInput.safeParse(v2.data.input ?? {});
      if (!parsed.success) {
        refused.push({ at: lastEventAt, step: "kind", reason: "invalid close input" });
        return { ask: ask.id, status: "refused", reason: "invalid close input", error: { kind: "refused", message: "invalid close input" } };
      }
      const input = parsed.data;
      if (input.fraction !== undefined && !(input.fraction > 0 && input.fraction <= 1)) {
        refused.push({ at: lastEventAt, step: "policy", reason: "close fraction must satisfy 0 < fraction <= 1.0" });
        return { ask: ask.id, status: "refused", reason: "close fraction must satisfy 0 < fraction <= 1.0", error: { kind: "refused", message: "close fraction must satisfy 0 < fraction <= 1.0" } };
      }
      const named = ask.mission !== undefined ? (missionBook.has(ask.mission) ? (book.missions.get(missionBook.get(ask.mission)!) ?? null) : null) : openMission();
      const m = named && named.state !== "closed" ? named : null;
      if (!m) {
        refused.push({ at: lastEventAt, step: "scope", reason: "nothing is open to close" });
        return { ask: ask.id, status: "refused", reason: "nothing is open to close", error: { kind: "refused", message: "nothing is open to close" } };
      }
      let qtyParam: number | string | undefined = input.qty;
      if (qtyParam === undefined && input.fraction !== undefined && input.fraction < 1) {
        const scaledFrac = BigInt(Math.round(input.fraction * 1_000_000));
        qtyParam = filledOf((m.position * scaledFrac) / 1_000_000n);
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
      const unwrapped = rawObj.success && typeof rawObj.data[mode.name] === "object" && rawObj.data[mode.name] !== null ? rawObj.data[mode.name] : (v2.data.input ?? {});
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
        let asked;
        try {
          asked = readTrade({ [mode.name]: askTradeJson(body.order) });
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          refused.push({ at: lastEventAt, step: error instanceof Refused ? error.step : "instrument", reason });
          return { ask: ask.id, status: "refused", reason };
        }
        const declaredTypes = batch.allowed.orderTypes?.[mode.name];
        const declared = declaredTypes
          ? declaredTypes.includes(orderType)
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
        if (!(await admitStop(lastEventAt))) return { ask: ask.id, status: "refused", reason: refused[refused.length - 1]?.reason ?? "the door said no" };
        const owner = ask.mission !== undefined ? (missionBook.has(ask.mission) ? (book.missions.get(missionBook.get(ask.mission)!) ?? null) : null) : openMission();
        if (!owner) {
          const reason = `mission ${ask.mission ?? ""} has no trade to stop`;
          refused.push({ at: lastEventAt, step: "mission", reason });
          return { ask: ask.id, status: "refused", reason };
        }
        const closable = owner.state === "live" ? owner.position : 0n;
        let replaced: ArmedStop | undefined;
        if (body.order.qty === "held" || body.replace === true) {
          const resting = stops.filter((s) => s.ask.mission === owner.id && s.kind === "stop");
          if (resting.length && isStopType) {
            replaced = resting[0]!;
            const d = decideStop(book.orb, missionOf(owner), "composer", undefined, {
              triggerPrice: decimalText(body.order.trigger_price ?? "0"),
              restingTrigger: triggerOfTicket(replaced.ticket),
              currentPrice: String(currentBar()[4]),
              restingQty: baseAmountOf(mode.moves(replaced.ticket)),
            });
            if ("refusal" in d) {
              refused.push({ at: lastEventAt, ...d.refusal });
              return { ask: ask.id, status: "refused", reason: d.refusal.reason };
            }
          }
        }
        const atOnce = ticketFiresAtOnce(asked.ticket, exitSideOf(openSide), String(currentBar()[4]));
        if (atOnce) {
          refused.push({ at: lastEventAt, step: "policy", reason: atOnce });
          return { ask: ask.id, status: "refused", reason: atOnce };
        }
        const reserved = lockedBy(owner.id) - (replaced ? baseAmountOf(mode.moves(replaced.ticket)) : 0n);
        const heldFlag = body.order.qty === "held";
        const heldRoom = closable - lockedBy(owner.id) + (replaced ? baseAmountOf(mode.moves(replaced.ticket)) : 0n);
        if (heldFlag) asked = readTrade({ [mode.name]: { ...askTradeJson(body.order), qty: { ...qty0, amount: String(heldRoom > 0n ? heldRoom : 0n) } } });
        const requested = baseAmountOf(mode.moves(asked.ticket));
        if (requested <= 0n) {
          refused.push({ at: lastEventAt, step: "policy", reason: "nothing is left to lock on this coin" });
          return { ask: ask.id, status: "refused", reason: "nothing is left to lock on this coin" };
        }
        if (!heldFlag && requested > closable - reserved) {
          const reason = isStopType ? `only ${closable - reserved} is left to lock on this coin` : `only ${closable - reserved} is left to close`;
          refused.push({ at: lastEventAt, step: "policy", reason });
          return { ask: ask.id, status: "refused", reason };
        }
        let fitted: Ticket;
        try {
          fitted = orderType === "oco" ? asked.ticket : mode.fit(asked.ticket, instrument, null, isLimitClose ? "close" : "stop", heldFlag ? "held" : true);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          refused.push({ at: lastEventAt, step: error instanceof Refused ? error.step : "instrument", reason });
          return { ask: ask.id, status: "refused", reason };
        }
        if (replaced) {
          if (replaced.oco) {
            for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.ask.id === replaced.ask.id && stops[i]!.oco) stops.splice(i, 1);
          } else {
            stops.splice(stops.indexOf(replaced), 1);
          }
        }
        const h = mintHandle(String(recordedOf(owner.id)), "resting", 0, null);
        const stopTrace = traceOfAsk(ask, orderType);
        if (isLimitClose) {
          stops.push({ kind: "limit", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), resting: true, handle: h.handle, trace: stopTrace });
        } else if (isTargetType) {
          stops.push({ kind: "target", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), handle: h.handle, trace: stopTrace });
        } else if (orderType === "oco") {
          const oco = fitted as unknown as { stop_loss?: { trigger_price?: string; price?: string }; take_profit?: { trigger_price?: string; price?: string } };
          const arms: { kind: "stop" | "target"; ticket: Ticket }[] = [];
          try {
            const legFit = (kind: "stop" | "target", price: string | undefined, att: { trigger_price?: string } | undefined): Ticket =>
              mode.fit(
                {
                  ...(fitted as unknown as Record<string, unknown>),
                  type: kind === "stop" ? (price !== undefined ? "stop_loss_limit" : "stop_loss") : price !== undefined ? "take_profit_limit" : "take_profit",
                  trigger_price: decimalText(att?.trigger_price ?? "0"),
                  ...(price !== undefined ? { price } : {}),
                } as never,
                instrument,
                null,
                "stop",
                heldFlag ? "held" : true,
              );
            if (oco.stop_loss) arms.push({ kind: "stop", ticket: legFit("stop", oco.stop_loss.price, oco.stop_loss) });
            if (oco.take_profit) arms.push({ kind: "target", ticket: legFit("target", oco.take_profit.price, oco.take_profit) });
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            refused.push({ at: lastEventAt, step: error instanceof Refused ? error.step : "instrument", reason });
            return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
          }
          for (const a of arms) stops.push({ kind: a.kind, ticket: a.ticket, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), oco: true, handle: h.handle, trace: stopTrace });
        } else {
          stops.push({ kind: "stop", ticket: fitted, ask: { id: ask.id, to: ask.to, mission: owner.id }, nextBar: containingBar(), handle: h.handle, trace: stopTrace });
        }
        return { ask: ask.id, status: "resting", filled: "0", value: handlePayload(h) };
      }

      const live = openMission();
      const isCloseAsk = testFills.bidirectional ? body.order.reduce_only === true : body.order.side === testFills.closeSide;
      if (isCloseAsk) {
        const owner = ask.mission !== undefined ? (missionBook.has(ask.mission) ? (book.missions.get(missionBook.get(ask.mission)!) ?? null) : null) : openMission();
        const m = owner && owner.state === "live" && owner.position > 0n ? owner : null;
        if (!m) {
          const reason = `mission ${ask.mission ?? ""} has no trade to close`;
          refused.push({ at: lastEventAt, step: "mission", reason });
          return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
        }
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
      try {
        asked = readTrade({ [mode.name]: askTradeJson(body.order) });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        refused.push({ at: lastEventAt, step: error instanceof Refused ? error.step : "instrument", reason });
        return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
      }
      const size = mode.moves(asked.ticket);
      const attachedStop = body.order.stop_loss?.trigger_price;
      let fittedStop: Ticket | null = null;
      try {
        fittedStop =
          attachedStop !== undefined
            ? mode.fit(
                mode.close(asked.ticket, { ...baseOf(mode.moves(asked.ticket)), amount: String(baseAmountOf(mode.moves(asked.ticket))) }, {
                  type: testFills.stopType,
                  trigger_price: decimalText(attachedStop),
                }),
                instrument,
                null,
                "stop",
                true,
              )
            : null;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        refused.push({ at: lastEventAt, step: error instanceof Refused ? error.step : "instrument", reason });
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
      const entryTrace = traceOfAsk(ask, "entry");
      const o: Order = {
        mission: m.id,
        opens: true,
        side: toward(asked.ticket),
        left: size.kind === "size" ? BigInt(size.qty.amount) : 0n,
        budget: size.kind === "spend" ? BigInt(size.spend.amount) : undefined,
        notBefore: lastEventAt + costs.delay_ms,
        firstFill: true,
        filled: 0n,
        priceSum: 0n,
        trace: entryTrace,
      };
      const h = mintHandle(String(noted), "resting", 0, null);
      if (attachedStop !== undefined) {
        stops.push({
          kind: "stop",
          ticket: fittedStop!,
          ask: { id: `stop_${ask.id}`, to: ask.to, mission: m.id },
          nextBar: containingBar(),
          handle: h.handle,
          trace: { ...entryTrace, reason: `stop_loss (${decimalText(attachedStop)})` },
        });
      }
      order = o;
      pending.push({ askId: ask.id, to: ask.to, order: o, handle: h.handle });
      return { ask: ask.id, status: "resting", filled: "0", value: handlePayload(h) };
    }

    const reason = `unsupported door tool ${v2.data.tool}`;
    refused.push({ at: lastEventAt, step: "kind", reason });
    return { ask: ask.id, status: "refused", reason, error: { kind: "refused", message: reason } };
  };

  let snapIdx = -1;
  let snap = new Map<ArmedStop, boolean>();

  const fireStopUnderBar = (entry: ArmedStop, index: number): boolean => {
    const owner0 = book.missions.get(entry.ask.mission);
    if (!owner0 || owner0.state !== "live" || order) return false;
    if (index !== snapIdx) {
      snapIdx = index;
      snap = new Map(stops.map((s) => [s, s.resting === true]));
    }
    const ticketPrice = (t: Ticket): string | undefined => z.looseObject({ price: z.string().optional() }).safeParse(t).data?.price;
    const stopTrigOf = (e: ArmedStop) => (e.kind === "limit" ? (ticketPrice(e.ticket) ?? "0") : (venueStop(e.ticket, testFills.closeSide).trigger_price ?? "0"));
    const armFire = (e: ArmedStop, bar = batch.bars[index]!): bigint | null => {
      const price = ticketPrice(e.ticket);
      if (e.kind === "limit") return firedInBar({ order_type: "limit", side: toward(e.ticket), price }, bar, costs.slippage_bps, testFills);
      const trig = e18(stopTrigOf(e));
      const isClose = toward(e.ticket) === testFills.closeSide;
      const touched = e.kind === "target" ? (isClose ? e18(bar[2]) >= trig : e18(bar[3]) <= trig) : firedInBar(venueStop(e.ticket, testFills.closeSide), bar, 0, testFills) !== null;
      if (price === undefined) {
        if (!touched) return null;
        if (e.kind === "target") {
          const open = e18(bar[1]);
          return isClose ? (open >= trig ? open : trig) : open <= trig ? open : trig;
        }
        return firedInBar(venueStop(e.ticket, testFills.closeSide), bar, 0, testFills)!;
      }
      if (!touched && !e.resting) return null;
      e.resting = true;
      return firedInBar({ order_type: "limit", side: toward(e.ticket), price }, bar, costs.slippage_bps, testFills);
    };

    const pair = entry.oco ? stops.find((s) => s.oco && s.kind !== entry.kind && s.ask.id === entry.ask.id && s.ask.mission === entry.ask.mission && s.nextBar <= index) : undefined;
    const stopEntry = entry.kind === "stop" ? entry : pair?.kind === "stop" ? pair : undefined;
    const targetEntry = stopEntry === entry ? pair : entry;
    if (pair && stopEntry && targetEntry && armFire(stopEntry) !== null && armFire(targetEntry) !== null) {
      const trigger = stopTrigOf(stopEntry);
      const targetLevel = stopTrigOf(targetEntry);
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
      const takeStop = first === null ? losesMore(trigger, targetLevel, toward(stopEntry.ticket), testFills) === "a" : (first === "low") === stopIsLow;
      if (first === null) {
        fidelity_gaps.push("A stop and a take profit were both inside one bar, and the engine had no smaller bars of the coin to read: it filled whichever exit loses more.");
      }
      const winning = takeStop ? stopEntry : targetEntry;
      const winnerUnits = baseAmountOf(mode.moves(winning.ticket));
      const units = winnerUnits < sellable(owner0.position) ? winnerUnits : sellable(owner0.position);
      const winnerFire = armFire(winning)!;
      const priced = ticketPrice(winning.ticket) !== undefined ? winnerFire : slipped(winnerFire, costs.slippage_bps, toward(winning.ticket) === testFills.openSide);
      if (units > 0n) {
        apply(book, { kind: "sent", mission: owner0.id, closing: true });
        const done = fill(owner0.id, false, toward(winning.ticket), units, priced, closesAt, takeStop ? "stop" : winning.kind === "limit" ? "limit" : "target", winning.trace);
        if (done.refused) {
          refused.push({ at: closesAt, step: "venue", reason: done.refused });
          apply(book, { kind: "filled", mission: owner0.id, opens: false, qty: 0n });
          const h = winning.handle ? replayHandles.get(winning.handle) : undefined;
          if (h) emitOrderUpdate(h, "rejected", null, 0, closesAt);
        } else {
          if (sellable(owner0.position) === 0n) leaveDust(owner0.id);
          const h = winning.handle ? replayHandles.get(winning.handle) : undefined;
          if (h) emitOrderUpdate(h, "filled", Number(decimal(priced)), Number(filledOf(units)), closesAt);
          retireIfClosed(owner0.id, closesAt);
        }
      }
      stops.splice(stops.indexOf(pair), 1);
      stops.splice(stops.indexOf(entry), 1);
      if (owner0.position === 0n) {
        for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.ask.mission === owner0.id) stops.splice(i, 1);
        retireIfClosed(owner0.id, closesAt);
      }
      return true;
    }

    const { ticket: stop, ask: stopAsk } = entry;
    const owner = book.missions.get(stopAsk.mission);
    if (!owner || owner.state !== "live" || order) return false;
    entry.nextBar = index + 1;
    const bar = batch.bars[index]!;
    const fired = armFire(entry);
    if (fired === null) return true;
    const stopUnits = baseAmountOf(mode.moves(stop));
    const units = stopUnits < sellable(owner.position) ? stopUnits : sellable(owner.position);
    if (units > 0n) {
      apply(book, { kind: "sent", mission: owner.id, closing: true });
      const priced = ticketPrice(stop) !== undefined ? fired : slipped(fired, costs.slippage_bps, toward(stop) === testFills.openSide);
      const basis = entry.kind === "target" ? "target" : entry.kind === "limit" ? "limit" : "stop";
      const done = fill(owner.id, false, toward(stop), units, priced, bar[0] + ms, basis, {
        ...entry.trace,
        signal_time: bar[0] + ms,
        signal_price: Number(decimal(fired)),
      });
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
        if (!retireIfClosed(owner.id, bar[0] + ms) && !h) {
          takeConnection(stopAsk.to, { ask: stopAsk.id, status: "done", filled: filledOf(units), price: Number(decimal(priced)), trade: String(recordedOf(owner.id)) }, stopAsk.id);
        }
      }
    }
    if (sellable(owner.position) === 0n) leaveDust(owner.id);
    stops.splice(stops.indexOf(entry), 1);
    if (owner.position === 0n) {
      for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.ask.mission === owner.id) stops.splice(i, 1);
      retireIfClosed(owner.id, bar[0] + ms);
    } else if (entry.oco) {
      const sibling = stops.findIndex((s) => s.oco && s.kind !== entry.kind && s.ask.id === entry.ask.id && s.ask.mission === entry.ask.mission);
      if (sibling >= 0) stops.splice(sibling, 1);
    }
    return true;
  };

  const closeMission = (
    ask: Ask,
    m: NonNullable<ReturnType<typeof openMission>>,
    orderQty?: { qty?: number | string; type?: string; price?: number | string; trigger_price?: number | string },
    replaced?: ArmedStop,
  ): DoorReply => {
    let wanted: bigint;
    try {
      wanted = orderQty?.qty !== undefined && orderQty.qty !== "held" ? unitsOf(orderQty.qty, qty0.decimals, qty0.asset) : m.position;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      refused.push({ at: lastEventAt, step: error instanceof Refused ? error.step : "instrument", reason });
      return { ask: ask.id, status: "refused", reason };
    }
    const heldResting = orderQty?.qty === "held" && orderQty.type !== undefined && orderQty.type !== "market";
    if (heldResting) {
      const room = m.position - lockedBy(m.id) + (replaced ? baseAmountOf(mode.moves(replaced.ticket)) : 0n);
      try {
        const exit = Exit.parse({
          type: orderQty.type,
          ...(orderQty.price !== undefined ? { price: decimalText(orderQty.price) } : {}),
          ...(orderQty.trigger_price !== undefined ? { trigger_price: decimalText(orderQty.trigger_price) } : {}),
        });
        const own = mode.close(ticket, { amount: String(room > 0n ? room : 0n), asset: qty0.asset, decimals: qty0.decimals }, exit);
        wanted = baseAmountOf(mode.moves(mode.fit(own, instrument, null, orderQty.type!.startsWith("stop_loss") ? "stop" : "close", "held")));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        refused.push({ at: lastEventAt, step: error instanceof Refused ? error.step : "instrument", reason });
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
    if (!heldResting) for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.ask.mission === m.id) stops.splice(i, 1);
    if (replaced) {
      if (replaced.oco) {
        for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.ask.id === replaced.ask.id && stops[i]!.oco) stops.splice(i, 1);
      } else {
        stops.splice(stops.indexOf(replaced), 1);
      }
    }
    if (units === 0n) {
      if (closeable === 0n && m.position > 0n) leaveDust(m.id);
      retireIfClosed(m.id);
      return { ask: ask.id, status: "done", filled: "0" };
    }
    apply(book, { kind: "sent", mission: m.id, closing: d.closing });
    const o: Order = {
      mission: m.id,
      opens: false,
      side: toward(closing(units)),
      left: units,
      notBefore: lastEventAt + costs.delay_ms,
      firstFill: false,
      filled: 0n,
      priceSum: 0n,
      trace: traceOfAsk(ask, "exit"),
    };
    order = o;
    pending.push({ askId: ask.id, to: ask.to, order: o });
    return { ask: ask.id, status: "resting", filled: "0" };
  };

  const takeConnection = (connection: string, body: unknown, id: string) => take({ kind: "connection", id, connection, body });
  const fileUses = batch.file ? usesMapOf(batch.file) : {};
  const recordedToolRows = new Map<string, RecordedToolRow | null>();
  for (const r of batch.recordedTools ?? []) recordedToolRows.set(r.cause, recordedToolRows.has(r.cause) ? null : r);
  const recordedMissions = new Set<number>();
  const pendingTools = new Map<RecordedToolRow, { ask: Ask; reply: RecordedToolReply }>();
  const missingTool = (tool: string) => new Error(`no compatible recorded answer for ${tool} in this window; declare in_test: "skip" for optional effects`);

  const abortedSeen = new Set<number>();
  const flattenAborted = (ans: { trace?: { lines?: { mission: number; block: string; to: string }[] } }) => {
    for (const line of ans.trace?.lines ?? []) {
      if (line.to !== "failed" || abortedSeen.has(line.mission)) continue;
      abortedSeen.add(line.mission);
      const found = [...book.missions.entries()].find(([id, m]) => recordedOf(id) === line.mission && m.state !== "closed");
      if (!found || found[1].state !== "live") continue;
      const [bookId, m] = found;
      kills.push({ at: lastEventAt, id: `mission_aborted:mission-${line.mission}`, level: "flatten", change: "raised" });
      for (let i = stops.length - 1; i >= 0; i--) if (recordedOf(stops[i]!.ask.mission) === line.mission) stops.splice(i, 1);
      closeMission({ mission: bookId, id: `abort:${line.mission}`, block: "abort", to: "abort", body: { order: { side: testFills.closeSide, type: "market" } } }, m, undefined);
    }
  };

  const retireCompletedNoTradeMissions = (ans: { trace?: { lines?: { mission: number; block: string; id?: string; to: string }[] } }) => {
    if (hasMissionEvent) return;
    for (const line of ans.trace?.lines ?? []) {
      const isRoot = rootBlockId !== null && (line.block === rootBlockId || line.id === rootBlockId);
      const rootFinished = isRoot && (line.to === "passed" || line.to === "done" || line.to === "failed");
      const failed = line.to === "failed";
      if (!rootFinished && !failed) continue;
      if (retiredMissions.has(line.mission)) continue;
      const hasOpenBookMission = [...book.missions.entries()].some(
        ([id, m]) => recordedOf(id) === line.mission && m.state !== "closed",
      );
      if (hasOpenBookMission) continue;
      if (order && recordedOf(order.mission) === line.mission) continue;
      if (stops.some((s) => recordedOf(s.ask.mission) === line.mission)) continue;
      retireRecordedMission(line.mission, lastEventAt, true);
    }
  };

  const pureTools = pureToolsOf(batch.surface);

  const handleCommit = async (ans: { answer?: string; outbox?: Ask[] }) => {
    for (const ask of ans.outbox ?? []) {
      const v2 = ReplayV2Body.safeParse(ask.body ?? {});
      const route = routeToolAsk(v2.success ? v2.data.tool : null, v2.success ? v2.data.money : undefined);
      if (route === "conflict") {
        take({ kind: "connection", id: ask.id, connection: ask.to, error: { kind: "refused", message: `the ask names a conflicting money flag for ${v2.success ? v2.data.tool : "unknown"}`, ask: ask.id } });
        continue;
      }
      if (ask.to === "journal" && (ask.body as { type?: unknown } | undefined)?.type === "note") continue;
      if (ask.to === "scout" || ask.to === "journal" || ask.to === "user" || (v2.success && v2.data.tool.startsWith("sys."))) {
        const yes = batch.scout_pass === true && v2.success && v2.data.tool === "sys.scout.ask" ? scoutYes((v2.data.input as { output_schema?: unknown } | undefined)?.output_schema) : null;
        if (yes) {
          takeConnection(ask.to, { ask: ask.id, value: yes.value }, ask.id);
        } else if (batch.scout_pass === true && v2.success && v2.data.tool === "sys.scout.ask") {
          take({ kind: "connection", id: ask.id, connection: ask.to, error: { kind: "unanswered", message: "the Scout gives no answer in this test", ask: ask.id } });
        } else {
          unmatched.push({ at: lastEventAt, connection: ask.to, tool: v2.success ? v2.data.tool : ask.id });
          if (v2.success) takeConnection(ask.to, { ask: ask.id, value: { answered: false, value: null } }, ask.id);
        }
        continue;
      }
      if (v2.success && route === "bus") {
        const tool = resolveThreadTool(v2.data.tool, fileUses);
        if (fileUses[ask.to]?.in_test === "block") throw new Error(`${v2.data.tool} is blocked by in_test`);
        const input = v2.data.input ?? {};
        if (pureTools.has(tool)) {
          const dotIdx = tool.indexOf(".");
          const result = pureInvoke
            ? await pureInvoke(tool.slice(0, dotIdx), tool.slice(dotIdx + 1), input)
            : runPureTool(tool, input);
          if (!result) throw new Error(`no pure runner for ${tool}`);
          const reply: RecordedToolReply =
            "error" in result
              ? { version: 2, status: "failed", error: result.error }
              : { version: 2, status: "done", value: z.json().parse(result.output ?? null) };
          take(toolReplyEvent(ask.id, ask.to, lastEventAt, reply));
          continue;
        }
        const r = recordedToolRows.get(TOOL_ASK_CAUSE + ask.id);
        if (!r || !recordedMissions.has(ask.mission) || r.mission_id !== ask.mission || r.visible_at < lastEventAt || pendingTools.has(r)) throw missingTool(v2.data.tool);
        const parsed = RecordedToolContent.safeParse(JSON.parse(r.content));
        if (!parsed.success || parsed.data.connection !== ask.to || parsed.data.tool !== tool || canonicalHash(parsed.data.input) !== canonicalHash(input)) throw missingTool(v2.data.tool);
        pendingTools.set(r, { ask, reply: parsed.data.answer });
        continue;
      }
      const report = await doorAsk(ask);
      if (pending.some((p) => p.askId === ask.id)) continue;
      if (report.error || report.status === "refused" || report.status === "failed") {
        take({
          kind: "connection",
          id: ask.id,
          connection: ask.to,
          error: { kind: report.error?.kind ?? (report.status === "refused" ? "refused" : "venue"), message: report.error?.message ?? report.reason ?? "order failed", ask: ask.id },
        });
        continue;
      }
      takeConnection(ask.to, report.value !== undefined ? { ask: ask.id, value: report.value } : report, ask.id);
    }
  };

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
            ? await runGatherPlan(parsedPlan.data, pureInvoke, fileUses)
            : Object.fromEntries(
                Object.keys(ans.plan).map((k) => [k, { error: { kind: "invalid_plan", message: parsedPlan.error.issues[0]?.message ?? "invalid gather plan" } }]),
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
            const dotIdx = call.tool.indexOf(".");
            const pureRes = pureInvoke
              ? await pureInvoke(call.tool.slice(0, dotIdx), call.tool.slice(dotIdx + 1), call.input)
              : runPureTool(call.tool, call.input);
            if (pureRes) {
              answers.push("error" in pureRes ? { connection: call.connection, answered_at: lastEventAt, error: pureRes.error } : { connection: call.connection, answered_at: lastEventAt, output: pureRes.output });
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
        retireCompletedNoTradeMissions(ans as Parameters<typeof flattenAborted>[0]);
        ans = AnswerEnvelope.parse(link.next());
        continue;
      }
      if (ans.answer === "refused") throw new Error(`composer refused: ${JSON.stringify(ans)}`);
      throw new Error(`unknown answer: ${JSON.stringify(ans)}`);
    }
    throw new Error("replay drain did not go idle");
  };

  let cursor = -1;
  let walkTime = 0;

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
          value: { trade_id: p.tradeId ?? String(recordedOf(o.mission)), state: "filled", price: avgPrice ?? currentBar()[4], qty: netQty, pnl_usd: null, slippage: null, at: lastEventAt },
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
          value: { handle: h.handle, trade_id: h.tradeId, state: "filled", price: h.price, qty: netQty, trigger_price: h.triggerPrice, slippage: null, fee_usd: null, at: lastEventAt },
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

  const containingBar = () => {
    const seen = Math.max(lastEventAt, walkTime);
    for (let i = 0; i < batch.bars.length; i++) if (batch.bars[i]![0] + ms > seen) return i;
    return batch.bars.length;
  };

  let barCapIdx = -1;
  let barCapLeft = 0n;
  const barCapFor = (bar: Bar): bigint => volumeCap(1n << 2048n, qty0.decimals, bar[5], costs.volume_share_bps);

  const fillAt = (idx: number) => {
    const bar = batch.bars[idx]!;
    if (!(order && order.notBefore <= bar[0])) return;
    if (barCapIdx !== idx) {
      barCapIdx = idx;
      barCapLeft = barCapFor(bar);
    }
    const o = order;
    const e18price = slipped(e18(bar[1]), costs.slippage_bps, o.side === testFills.openSide);
    if (o.budget !== undefined) {
      o.left = unitsForBudget(o.budget + spent, e18price, qty0.decimals, quote.decimals, batch.feeIn === "quote" ? costs.fee_bps : 0);
    }
    const units = barCapLeft < o.left ? barCapLeft : o.left;
    if (barCapLeft <= 0n) return;
    const done = units > 0n ? fill(o.mission, o.opens, o.side, units, e18price, bar[0], "open", o.trace)
      : o.filled ? {} : { refused: "The budget cannot buy one base unit at this price" };
    if (done.refused) {
      refused.push({ at: bar[0], step: "venue", reason: done.refused });
      apply(book, { kind: "filled", mission: o.mission, opens: o.opens, qty: 0n });
      if (order === o) order = null;
      failPending(o, done.refused);
    } else {
      for (const s of stops) if (o.opens && s.nextBar < idx) s.nextBar = idx;
      o.firstFill = false;
      o.filled += units;
      o.priceSum += units * e18price;
      o.left -= units;
      barCapLeft -= units;
      if (o.left === 0n) {
        deliverPending(o);
        for (const s of stops) if (o.opens && s.nextBar < idx) s.nextBar = idx;
        if (!o.opens && sellable(book.missions.get(o.mission)?.position ?? 0n) === 0n) leaveDust(o.mission);
        if (!o.opens) retireIfClosed(o.mission, bar[0]);
        if (order === o) order = null;
      }
    }
  };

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
      for (;;) {
        const armed = stops.find((s) => s.nextBar < cursor && batch.bars[s.nextBar]![0] + ms <= t);
        if (!armed) break;
        if (!fireStopUnderBar(armed, armed.nextBar)) break;
      }
      fillAt(cursor);
      chargeStops(t);
      checkThresholds(batch.bars[cursor]![0] + ms);
      sampleEquity(batch.bars[cursor]!);
    }
    chargeStops(t);
    if (cursor >= 0) fillAt(cursor);
  };

  const file = batch.file!;
  const loadCtx = JSON.stringify({ in_test: true, unsupplied: batch.unsupplied ?? [], inputs: batch.values, ...(batch.sys ? { sys: batch.sys } : {}) });
  const loaded = JSON.parse(link.load(file, "null", batch.surface!, loadCtx)) as { refused?: string[] };
  if (loaded.refused?.length) throw new Error(`composer load refused: ${loaded.refused.join("; ")}`);

  const scoutRows = Object.values(batch.scoutAnswered).flatMap((rows) =>
    rows.map((r) => ({
      kind: "connection" as const,
      id: r.cause,
      connection: "scout",
      body: { ...(r.mission !== undefined ? { mission: r.mission } : {}), tool: r.tool, input: r.input },
      time: r.at,
      visible_at: r.visible_at ?? r.at,
      seq: r.seq ?? 0,
    })),
  );
  const toolRows = (batch.recordedTools ?? []).map((r) => ({ kind: "recorded_tool" as const, id: r.cause, time: r.at, visible_at: r.visible_at, seq: r.seq, row: r }));
  const journalRows = [...scoutRows, ...toolRows].sort((a, b) => a.visible_at - b.visible_at || a.seq - b.seq);
  const events: Iterable<ReplayEvent> =
    batch.events !== undefined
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
    if (maybeOpenScheduledMission(t)) await drain();
    if (event.kind === "connection") {
      const mission = event.body as { mission?: unknown; closed?: boolean } | undefined;
      if (event.connection === "mission" && typeof mission?.mission === "number" && !mission.closed) {
        noteMission(mission.mission);
        recordedMissions.add(mission.mission);
      }
      if (event.connection === "scout") take({ kind: "connection", id: event.id, connection: "scout", time: t, body: event.body });
      else takeConnection(event.connection, event.body, event.id);
    } else if (event.kind === "recorded_tool") {
      const pendingTool = pendingTools.get(event.row);
      recordedToolRows.delete(event.row.cause);
      if (pendingTool) {
        pendingTools.delete(event.row);
        take(toolReplyEvent(pendingTool.ask.id, pendingTool.ask.to, t, pendingTool.reply));
      }
    } else if (event.kind === "data") {
      take({ kind: "data", id: event.id, room: event.room, time: event.time, visible_at: event.visible_at, body: event.body });
    } else {
      take({ kind: "clock", id: event.id, room: event.room, time: event.time });
    }
    lastEventAt = t;
    await drain();
    walk(t);
    await drain();
    if (maybeOpenScheduledMission(t)) await drain();
  }
  walk(Number.POSITIVE_INFINITY);
  await drain();
  for (const { ask } of pendingTools.values()) throw missingTool(ReplayV2Body.parse(ask.body).tool);
  const end = openMission();
  if (batch.bars.some((b) => b[5] === null || b[5] === undefined)) {
    fidelity_gaps.push("The venue reports no trade volume, so fills weren't capped by a share of each bar's volume.");
  }
  const body: Omit<ReplayReport, "hash"> = {
    costs,
    fills,
    equityCurve,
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

export async function replayBatch(
  batch: Batch,
  opts?: { link?: ReplayLink; pureInvoke?: PureInvokeFn },
): Promise<ReplayReport[]> {
  if (!batch.file || !batch.surface) throw new Error("the batch has no program to replay");
  const links = opts?.link ? undefined : await Promise.all(batch.costs.map(() => makeInProcessInstance()));
  return Promise.all(batch.costs.map((costs, i) => replayCosts(batch, costs, opts?.link ?? links![i]!, opts?.pureInvoke)));
}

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
