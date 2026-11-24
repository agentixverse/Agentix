// Fake data for the strategy builder mockup (context/design/strategy-builder.md). No host calls.
// Schema-valid against packages/spec/schemas/strategy.schema.json (3 blocks: logic, listen, order; 3 groups: line, if, all).

export type Mode = "build" | "test" | "live";
export type Tab = "details" | "reads" | "affects" | "activity" | "chat";

export type SpotOrderType = "market" | "limit" | "stop_loss" | "stop_loss_limit" | "take_profit" | "take_profit_limit" | "oco";
export type TimeInForce = "gtc" | "ioc" | "fok";
export type EntrySizeMode = "base" | "quote_qty";
export type AssetPair = "SOL/USDT" | "ETH/USDT" | "BTC/USDT";

export const SPOT_ORDER_TYPES: { id: SpotOrderType; label: string; note: string; simulated: boolean; qualifiesStop: boolean }[] = [
  { id: "market", label: "Market", note: "Fills immediately at market", simulated: true, qualifiesStop: false },
  { id: "limit", label: "Limit", note: "Rests on the book at your price", simulated: true, qualifiesStop: false },
  { id: "stop_loss", label: "Stop loss", note: "Qualifying stop: triggers market sell", simulated: true, qualifiesStop: true },
  { id: "stop_loss_limit", label: "Stop-loss limit", note: "Non-qualifying stop (Master D7): limit may not fill", simulated: false, qualifiesStop: false },
  { id: "take_profit", label: "Take profit", note: "Triggers market sell at target", simulated: false, qualifiesStop: false },
  { id: "take_profit_limit", label: "Take-profit limit", note: "Triggers limit sell at target", simulated: false, qualifiesStop: false },
  { id: "oco", label: "OCO (Stop + TP)", note: "Qualifying stop (9.4f) when stop leg has no limit price", simulated: false, qualifiesStop: true },
];

export type Params = {
  rsi: number; // dip: RSI14 below this
  stopAtr: number; // stop: this many ATRs under the dip's low
  targetAtr: number; // target: this many ATRs over the dip's low
  holdH: number; // stalled: hours at most
  calmPct: number; // buy: ATR/close under this is calm
  stopOrderType: SpotOrderType;
  ocoStopHasLimit: boolean; // true = OCO stop leg has limit price (disqualifies per Master D7)
  entryOrderType: "market" | "limit";
  entrySizeMode: EntrySizeMode;
  postOnly: boolean;
  timeInForce: TimeInForce;
  brackets: boolean;
  eachEnabled: boolean; // multi-asset fan-out (`each: "bars"`)
  selectedAsset: AssetPair;
  openHoldFilled: boolean; // false = strategy is still a draft (`open` value unfilled)
  modeTestable: boolean; // false = mode has `test: null` (D5)
};

export const DEFAULT_PARAMS: Params = {
  rsi: 35,
  stopAtr: 2,
  targetAtr: 6,
  holdH: 48,
  calmPct: 3,
  stopOrderType: "stop_loss",
  ocoStopHasLimit: false,
  entryOrderType: "market",
  entrySizeMode: "base",
  postOnly: false,
  timeInForce: "gtc",
  brackets: false,
  eachEnabled: false,
  selectedAsset: "SOL/USDT",
  openHoldFilled: true,
  modeTestable: true,
};

export type LiveState = "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed" | "cant_say";

export type BlockId =
  | "trend"
  | "dip"
  | "size"
  | "buy"
  | "buy_full"
  | "buy_half"
  | "manage"
  | "stop"
  | "target"
  | "stalled"
  | "news";

export type SourceId = "bars" | "ema50" | "rsi14" | "atr14" | "news_room" | "size_value" | "max_hold" | "venue";

/** Real composer node kinds: 3 blocks (`logic`, `listen`, `order`) and 3 groups (`line`, `if`, `all`). */
export type ComposerType = "logic" | "listen" | "order" | "line" | "if" | "all";
export type Kind = "logic" | "listen" | "order" | "group";

// ── The market: 160 one-hour SOL bars, an uptrend with a dip at bar 96 ─────────────────────────

export type Candle = { t: number; o: number; h: number; l: number; c: number };

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export const DIP_INDEX = 96;
export const ATR = 0.45;
export const TICK_SIZE = 0.01;
export const LOT_STEP = 0.01;

export const CANDLES: Candle[] = (() => {
  const r = rng(42);
  const out: Candle[] = [];
  let p = 19.6;
  const start = Date.UTC(2026, 10, 18, 0);
  for (let i = 0; i < 160; i++) {
    let drift = 0.035;
    if (i >= 86 && i < DIP_INDEX) drift = -0.12; // the pullback
    if (i >= DIP_INDEX && i < 104) drift = 0.09; // the bounce
    if (i >= 60 && i < 66) drift = -0.05;
    if (i >= 118 && i < 122) drift = -0.16;
    if (i >= 130 && i < 140) drift = 0.05; // a dip skipped on news
    const o = p;
    const c = Math.max(15, o + drift + (r() - 0.5) * 0.32);
    const h = Math.max(o, c) + r() * 0.22;
    const l = Math.min(o, c) - r() * 0.22;
    out.push({ t: start + i * 3_600_000, o, h, l, c });
    p = c;
  }
  // The dip bar's low is the one the strategy keeps.
  out[DIP_INDEX]!.l = 22.32;
  out[DIP_INDEX]!.c = 22.48;
  out[DIP_INDEX]!.o = Math.max(out[DIP_INDEX]!.o, 22.6);
  out[DIP_INDEX]!.h = Math.max(out[DIP_INDEX]!.h, out[DIP_INDEX]!.o + 0.05);
  return out;
})();

export const DIP_LOW = 22.32;
export const ENTRY_INDEX = DIP_INDEX + 1;
export const ENTRY_PRICE = 22.55;
export const SKIP_INDEX = 121;

export function ema(values: number[], n: number): number[] {
  const k = 2 / (n + 1);
  const out: number[] = [];
  values.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1]! * (1 - k)));
  return out;
}

export const EMA50 = ema(
  CANDLES.map((c) => c.c),
  50,
);

export const snapToTick = (v: number) => Math.round(v / TICK_SIZE) * TICK_SIZE;
export const stopPrice = (p: Params) => +snapToTick(DIP_LOW - p.stopAtr * ATR).toFixed(2);
export const targetPrice = (p: Params) => +snapToTick(DIP_LOW + p.targetAtr * ATR).toFixed(2);
/** Loss if the stop fills, as a share of the trade. */
export const lossPct = (p: Params) => ((ENTRY_PRICE - stopPrice(p)) / ENTRY_PRICE) * 100;
/** Max loss per trade as a share of the orb: the trade is at most a quarter of the orb. */
export const maxLossOfOrb = (p: Params) => lossPct(p) * 0.4;

/** Real composer / Master D7 / 9.4f stop qualification check. */
export function isQualifyingStop(p: Params): boolean {
  if (p.stopOrderType === "stop_loss") return true;
  if (p.stopOrderType === "oco") return !p.ocoStopHasLimit;
  return false;
}

export type CheckRefusal = {
  block?: BlockId;
  number?: string;
  code: string;
  reason: string;
  severity: "error" | "draft";
};

/** Simulates `POST /templates/check` (composer + spot door rules). */
export function checkStrategy(p: Params): CheckRefusal[] {
  const out: CheckRefusal[] = [];
  if (!isQualifyingStop(p)) {
    out.push({
      block: "stop",
      number: "1.5·1",
      code: "order.no_stop",
      severity: "error",
      reason:
        p.stopOrderType === "oco"
          ? "OCO stop leg carries a limit price (stop_loss_limit): under Master D7 it does not qualify as an entry's stop because a limit stop may fail to fill in a gap."
          : `Order type "${p.stopOrderType}" does not qualify as an entry's stop (overview rule 12 / 9.4f). Use stop_loss or an oco with a plain market stop leg.`,
    });
  }
  if (!p.openHoldFilled) {
    out.push({
      block: "stalled",
      number: "1.5·3",
      code: "value.open_unfilled",
      severity: "draft",
      reason: 'Open value "max_hold" is unfilled: strategy is a draft and cannot deploy until every open value is set.',
    });
  }
  if (p.postOnly && p.entryOrderType !== "limit") {
    out.push({
      block: "buy_full",
      number: "1.4a.1",
      code: "spot.post_only_non_limit",
      severity: "error",
      reason: "post_only is only valid on a limit order, not a market buy.",
    });
  }
  if (p.entrySizeMode === "quote_qty" && p.entryOrderType !== "market") {
    out.push({
      block: "buy_full",
      number: "1.4a.1",
      code: "spot.quote_qty_non_market",
      severity: "error",
      reason: "quote_qty (spend a set amount of USDT) is only valid on a market buy (spot.ts).",
    });
  }
  return out;
}

// ── Test numbers move with the params, so the controls mean something ───────────────────────────

export function testStats(p: Params) {
  const rsiShift = (p.rsi - 35) * 2.2;
  const trades = Math.max(8, Math.round(41 + rsiShift));
  const widen = p.stopAtr - 2;
  const winRate = Math.min(78, Math.max(28, 54 + widen * 20 - (p.rsi - 35) * 0.6 + (p.targetAtr - 6) * -2.5));
  const avgPnl = +(0.9 + widen * 0.35 + (p.targetAtr - 6) * 0.08 - Math.abs(p.holdH - 48) * 0.004).toFixed(2);
  const maxDd = +(-6 - Math.max(0, widen) * 1.6 + Math.max(0, -widen) * 0.8).toFixed(1);
  return {
    bars: 4_380,
    trendPassed: 2_611,
    dipPassed: Math.round(96 + rsiShift * 2),
    trades,
    wins: Math.round((trades * winRate) / 100),
    winRate: Math.round(winRate),
    avgPnl,
    maxDd,
  };
}

// ── Studio truth: fidelity gaps, cost sources, saved tests, sweep, scout compare ────────────────

export function fidelityGapsOf(p: Params): { kind: "gap" | "disarmed" | "warning"; text: string }[] {
  const gaps: { kind: "gap" | "disarmed" | "warning"; text: string }[] = [
    {
      kind: "disarmed",
      text: "news (1.5·4) needs what a test can't give (data room data.cryptonews.news-sol), so it was disarmed, and it passed every time (in_test: pass), which makes this test bolder than live.",
    },
    { kind: "gap", text: "Fills happen at a bar's open, plus slippage. A live fill may be later or partial." },
    { kind: "gap", text: "The venue never rejects, loses a reply or goes down." },
    { kind: "gap", text: "No manager runs, and the scout only as far as its recorded answers go." },
    { kind: "gap", text: "Reads and evaluations take no time; venue rules are today's." },
  ];
  const orderMeta = SPOT_ORDER_TYPES.find((o) => o.id === p.stopOrderType);
  if (orderMeta && !orderMeta.simulated) {
    gaps.unshift({
      kind: "warning",
      text: `Spot replay simulates market, limit, and stop_loss natively; ${p.stopOrderType} resting fills are approximated against bar high/low (9.4e).`,
    });
  }
  return gaps;
}

export const COST_SOURCES: { name: string; value: string; source: string; measured: boolean }[] = [
  { name: "fee_bps", value: "10 bps", source: "venue manifest (binance spot)", measured: true },
  { name: "slippage_bps", value: "4.2 bps", source: "measured from 47 live fills (≥30)", measured: true },
  { name: "delay_ms", value: "180 ms", source: "measured from 47 live fills (≥30)", measured: true },
  { name: "volume_share_bps", value: "10,000 bps", source: "a fixed default (<30 large fills)", measured: false },
];

export type SavedTest = {
  id: string;
  version: number;
  range: string;
  interval: string;
  trades: number;
  winRate: number;
  avgPnl: number;
  maxDd: number;
  createdAt: string;
};

export const SAVED_TESTS: SavedTest[] = [
  { id: "test-109", version: 7, range: "May 24 – Nov 24", interval: "1h", trades: 41, winRate: 54, avgPnl: 0.9, maxDd: -6.0, createdAt: "Nov 24 13:10" },
  { id: "test-104", version: 6, range: "May 24 – Nov 24", interval: "1h", trades: 52, winRate: 49, avgPnl: 0.62, maxDd: -7.4, createdAt: "Nov 21 18:40" },
  { id: "test-98", version: 5, range: "Feb 24 – Nov 24", interval: "1h", trades: 78, winRate: 51, avgPnl: 0.74, maxDd: -8.1, createdAt: "Nov 15 09:20" },
];

export const SWEEP_RESULTS: { rank: number; stopAtr: number; rsi: number; targetAtr: number; winRate: number; avgPnl: number; maxDd: number; trades: number }[] = [
  { rank: 1, stopAtr: 2.5, rsi: 35, targetAtr: 6, winRate: 64, avgPnl: 1.08, maxDd: -6.8, trades: 41 },
  { rank: 2, stopAtr: 2.5, rsi: 30, targetAtr: 6, winRate: 67, avgPnl: 1.12, maxDd: -5.9, trades: 30 },
  { rank: 3, stopAtr: 2.2, rsi: 35, targetAtr: 6, winRate: 58, avgPnl: 0.97, maxDd: -6.3, trades: 41 },
  { rank: 4, stopAtr: 2.0, rsi: 35, targetAtr: 6, winRate: 54, avgPnl: 0.9, maxDd: -6.0, trades: 41 },
  { rank: 5, stopAtr: 1.8, rsi: 40, targetAtr: 5, winRate: 50, avgPnl: 0.68, maxDd: -5.7, trades: 52 },
];

export const SCOUT_COMPARE = {
  bars: 4_380,
  deploymentId: 14,
  withScout: { trades: 41, winRate: 54, avgPnl: 0.9, maxDd: -6.0, avgSize: "2.3 SOL" },
  withoutScout: { trades: 49, winRate: 46, avgPnl: 0.54, maxDd: -8.4, avgSize: "3.0 SOL (fixed)" },
  verdict: "The scout skipped 8 mixed-news dips and trimmed size on volatile bars, adding +8 pts win rate and cutting drawdown by 2.4 pts.",
};

// ── Live safety: policy ceilings & reconciliation issues ────────────────────────────────────────

export const POLICY_LIMITS = {
  tradespaceMaxAtRiskUsd: 2_500,
  currentAtRiskUsd: 420,
  sectorReserveFloorUsd: 1_000,
  orbFreeUsd: 1_240,
  sectorMaxOutPerDayUsd: 1_500,
  sectorOutTodayUsd: 210,
};

export type LiveIssue = {
  id: number;
  kind: "foreign_position" | "balance_drift" | "gone_stop";
  title: string;
  summary: string;
  at: string;
  resolved?: string;
};

export const INITIAL_ISSUES: LiveIssue[] = [
  {
    id: 301,
    kind: "foreign_position",
    title: "Foreign position on Binance spot",
    summary: "Venue holds 1.20 SOL not opened by any Agentix mission. Adopt it into a mission or leave it outside care.",
    at: "14:12",
  },
  {
    id: 302,
    kind: "gone_stop",
    title: "Resting stop cancelled on venue (gone)",
    summary: "Mission #41's stop at $21.42 returned cancelled without filling. Composer received `gone` and re-placed sized \"held\" (2.5 SOL) at $21.42.",
    at: "09:44",
    resolved: "Auto-re-placed sized \"held\"",
  },
  {
    id: 303,
    kind: "balance_drift",
    title: "USDT free balance drift (+12.40 USDT)",
    summary: "Binance statement reports 1,252.40 USDT free vs 1,240.00 USDT booked (likely external rebate).",
    at: "08:05",
  },
];

// ── The blocks ─────────────────────────────────────────────────────────────────────────────────

export type BlockMeta = {
  id: BlockId;
  number: string; // canonical tree number (tree.rs: 1.2, 1.4a, 1.5·1)
  kind: Kind;
  type: ComposerType; // real composer block/group type
  title: string;
  step?: number;
  tags?: string[];
  bound?: string;
  askSummary?: string;
  reads: SourceId[];
  affects: string[];
  live: LiveState;
  build: { value: "true" | "false" | "can't say" | string; why: string };
  test: { runs: number; passed: number; fills?: number };
};

export const BLOCKS: Record<BlockId, BlockMeta> = {
  trend: {
    id: "trend",
    number: "1.1",
    kind: "logic",
    type: "logic",
    title: "Trend",
    step: 1,
    reads: ["bars", "ema50"],
    affects: ["Nothing runs past here while SOL is under its 50-hour average"],
    live: "passed",
    build: { value: "true", why: "SOL closed at $23.12, above its 50-hour average of $22.41" },
    test: { runs: 4380, passed: 2611 },
  },
  dip: {
    id: "dip",
    number: "1.2",
    kind: "logic",
    type: "logic",
    title: "Dip",
    step: 2,
    reads: ["rsi14", "atr14", "bars"],
    affects: ["keep: stores dip low, ATR and timestamp for stop and target"],
    live: "listening",
    build: { value: "false", why: "RSI is 41 now. It needs to fall under the threshold" },
    test: { runs: 2611, passed: 96 },
  },
  size: {
    id: "size",
    number: "1.3",
    kind: "logic",
    type: "logic",
    title: "Size",
    step: 3,
    askSummary: "scout · 20s · catch: end_group",
    reads: ["size_value"],
    affects: ["Asks the scout to pick size within 0.5–5 SOL"],
    live: "waiting",
    build: { value: "can't say", why: "The scout picks it when a dip passes" },
    test: { runs: 96, passed: 96 },
  },
  buy: {
    id: "buy",
    number: "1.4",
    kind: "group",
    type: "if",
    title: "Buy",
    step: 4,
    reads: ["atr14", "bars"],
    affects: ["Runs first matching branch (calm or wild)"],
    live: "idle",
    build: { value: "calm", why: "ATR is 2.0% of the price, under 3%" },
    test: { runs: 96, passed: 41, fills: 41 },
  },
  buy_full: {
    id: "buy_full",
    number: "1.4a.1",
    kind: "order",
    type: "order",
    title: "Buy full",
    tags: ["buys"],
    bound: "once",
    askSummary: "door · 30s · catch: retry 3",
    reads: ["venue", "size_value"],
    affects: ["Spends the full size", "no_return: locks the buy for this mission"],
    live: "idle",
    build: { value: "true", why: "This branch would run now" },
    test: { runs: 29, passed: 29, fills: 29 },
  },
  buy_half: {
    id: "buy_half",
    number: "1.4b.1",
    kind: "order",
    type: "order",
    title: "Buy half",
    tags: ["buys"],
    bound: "once",
    askSummary: "door · 30s · catch: retry 3",
    reads: ["venue", "size_value"],
    affects: ["Spends half the size", "no_return: locks the buy for this mission"],
    live: "idle",
    build: { value: "false", why: "Only when ATR is over 3% of the price" },
    test: { runs: 12, passed: 12, fills: 12 },
  },
  manage: {
    id: "manage",
    number: "1.5",
    kind: "group",
    type: "all",
    title: "Manage",
    step: 5,
    reads: [],
    affects: ["Four exits race; first to pass sets .exits active = false"],
    live: "listening",
    build: { value: "can't say", why: "Starts once a buy fills" },
    test: { runs: 41, passed: 41 },
  },
  stop: {
    id: "stop",
    number: "1.5·1",
    kind: "order",
    type: "order",
    title: "Stop",
    tags: ["exits"],
    askSummary: "door · 30s · catch: retry 3",
    reads: ["atr14", "venue"],
    affects: ['Sells qty: "held"', 'on_pass: [[".exits", "active", false]]', "Re-placed on `gone` (rule 13 / 9.4f)"],
    live: "waiting",
    build: { value: "$21.42", why: "Rests at the venue as soon as the buy fills" },
    test: { runs: 41, passed: 15, fills: 15 },
  },
  target: {
    id: "target",
    number: "1.5·2",
    kind: "logic",
    type: "logic",
    title: "Target hit",
    tags: ["exits"],
    reads: ["bars", "atr14"],
    affects: ['Follows with market sell qty: "held"', 'on_pass: [[".exits", "active", false]]'],
    live: "listening",
    build: { value: "false", why: "Close is $23.12; the target is $25.02" },
    test: { runs: 41, passed: 19, fills: 19 },
  },
  stalled: {
    id: "stalled",
    number: "1.5·3",
    kind: "logic",
    type: "logic",
    title: "Stalled",
    tags: ["exits"],
    reads: ["max_hold", "bars"],
    affects: ['Follows with market sell qty: "held"', 'on_pass: [[".exits", "active", false]]'],
    live: "listening",
    build: { value: "31 h left", why: "The mission has held for 17 hours" },
    test: { runs: 41, passed: 5, fills: 5 },
  },
  news: {
    id: "news",
    number: "1.5·4",
    kind: "listen",
    type: "listen",
    title: "Bad news",
    tags: ["exits"],
    reads: ["news_room"],
    affects: ["notify: true (alerts scout / check-in)", 'Follows with market sell qty: "held"', 'on_pass: [[".exits", "active", false]]'],
    live: "listening",
    build: { value: "can't say", why: "No news in the last hour. In a test this passes (news isn't replayed)" },
    test: { runs: 41, passed: 2, fills: 2 },
  },
};

export type SourceMeta = {
  label: string;
  kind: string;
  from: string;
  now: string;
  wake?: string;
  last?: number;
  inTest?: "pass" | "block" | "refuse";
  pure?: boolean;
  modifiers?: { in?: string[]; out?: string[] };
};

export const SOURCES: Record<SourceId, SourceMeta> = {
  bars: { label: "SOL bars, 1h", kind: "room", from: "market.binance.{assets}.bar.1h", now: "close $23.12 · 14:00", wake: "each", last: 60 },
  ema50: { label: "EMA 50", kind: "function", from: "indicators.ema", now: "$22.41", wake: "when bars", pure: true },
  rsi14: { label: "RSI 14", kind: "function", from: "indicators.rsi", now: "41.2", wake: "when bars", pure: true },
  atr14: { label: "ATR 14", kind: "function", from: "indicators.atr", now: "$0.45 (2.0%)", wake: "when bars", pure: true },
  news_room: { label: "SOL news", kind: "data room", from: "data.cryptonews.news-sol", now: "score +0.2 · 52 min ago", wake: "each", last: 5, inTest: "pass" },
  size_value: { label: "Size", kind: "scout value", from: "scout · 0.5–5 SOL", now: "2.5 SOL (last pick)" },
  max_hold: { label: "Max hold", kind: "open value", from: "open · filled before deploy", now: "48 h" },
  venue: { label: "Binance spot", kind: "trade", from: "orb Main · SOL/USDT", now: "free 1,240 USDT", modifiers: { out: ["snap_to_tick"] } },
};

// ── Missions ────────────────────────────────────────────────────────────────────────────────────

export type Mission = {
  id: number;
  asset: AssetPair;
  state: "in_trade" | "exploring" | "closed" | "skipped";
  at: BlockId;
  pnl?: number;
  note: string;
  opened?: string;
  size?: string;
  pendingAnswer?: { prompt: string; options: [string, string] };
  timeline: { block: BlockId | "start"; at: string; says: string; badge?: "gone" | "refused" }[];
};

export const MISSIONS: Mission[] = [
  {
    id: 41,
    asset: "SOL/USDT",
    state: "in_trade",
    at: "stop",
    pnl: 2.1,
    note: "In trade 17 h",
    opened: "bought 2.5 SOL at $22.55",
    size: "2.5 SOL · $56.38",
    timeline: [
      { block: "start", at: "Nov 23 20:00", says: "Exploration started" },
      { block: "trend", at: "Nov 23 20:00", says: "Close $22.71 > EMA $22.30" },
      { block: "dip", at: "Nov 24 01:00", says: "RSI 32.4 < 35. keep: low $22.32, atr $0.45" },
      { block: "size", at: "Nov 24 01:00", says: "Scout picked 2.5 SOL: “trend is clean”" },
      { block: "buy_full", at: "Nov 24 01:00", says: "Calm (2.0%). Filled 2.5 SOL at $22.55" },
      { block: "stop", at: "Nov 24 01:00", says: "Stop resting at $21.42 (qty: held)" },
      { block: "stop", at: "Nov 24 09:44", says: "Venue cancelled stop → `gone` re-placed 2.5 SOL at $21.42", badge: "gone" },
    ],
  },
  {
    id: 42,
    asset: "SOL/USDT",
    state: "exploring",
    at: "dip",
    note: "Waiting for a dip",
    pendingAnswer: { prompt: "News score dropped to −0.55 on SOL RPC congestion. Allow next entry?", options: ["Go", "No-go"] },
    timeline: [
      { block: "start", at: "Nov 24 14:00", says: "Exploration started" },
      { block: "trend", at: "Nov 24 14:00", says: "Close $23.12 > EMA $22.41" },
      { block: "dip", at: "Nov 24 14:00", says: "Listening: RSI 41.2" },
    ],
  },
  {
    id: 40,
    asset: "SOL/USDT",
    state: "closed",
    at: "target",
    pnl: 6.8,
    note: "Target hit",
    opened: "bought 3 SOL at $20.94",
    timeline: [
      { block: "start", at: "Nov 21 09:00", says: "Exploration started" },
      { block: "dip", at: "Nov 21 13:00", says: "RSI 33.1 < 35" },
      { block: "buy_full", at: "Nov 21 13:00", says: "Filled 3 SOL at $20.94" },
      { block: "target", at: "Nov 22 22:00", says: "Close $22.37 ≥ target. Sold held at $22.36; .exits active=false" },
    ],
  },
  {
    id: 39,
    asset: "SOL/USDT",
    state: "skipped",
    at: "news",
    note: "Skipped: news −0.7",
    timeline: [
      { block: "start", at: "Nov 20 04:00", says: "Exploration started" },
      { block: "dip", at: "Nov 20 11:00", says: "RSI 30.8 < 35" },
      { block: "news", at: "Nov 20 11:00", says: "News score −0.7: check-in answered no-go" },
    ],
  },
  {
    id: 38,
    asset: "SOL/USDT",
    state: "closed",
    at: "stop",
    pnl: -1.9,
    note: "Stopped out",
    opened: "bought 2 SOL at $21.10",
    timeline: [
      { block: "dip", at: "Nov 18 07:00", says: "RSI 34.0 < 35" },
      { block: "buy_half", at: "Nov 18 07:00", says: "Wild (3.4%). Filled 2 SOL at $21.10" },
      { block: "stop", at: "Nov 18 15:00", says: "Stop filled at $20.70" },
    ],
  },
];

/** The path the animated token walks in Live: mission #42 on its way. */
export const TOKEN_PATH: BlockId[] = ["trend", "dip", "size", "buy_full", "stop"];

// ── Activity and chat ───────────────────────────────────────────────────────────────────────────

export const ACTIVITY: { at: string; who: string; says: string }[] = [
  { at: "14:00", who: "#42", says: "listening: RSI 41.2, needs under 35" },
  { at: "13:00", who: "#42", says: "listening: RSI 44.0" },
  { at: "09:44", who: "#41", says: "gone: stop re-placed sized \"held\" at $21.42 (overview rule 13)" },
  { at: "01:00", who: "#41", says: "passed: RSI 32.4. keep: low $22.32, atr $0.45" },
  { at: "Nov 23", who: "you", says: "approved version 7 (stop 2.0 × ATR)" },
];

// ── The file, 100% valid against packages/spec/schemas/strategy.schema.json ─────────────────────

function buildEntryFields(p: Params, half: boolean): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    side: "buy",
    type: p.entryOrderType,
  };
  if (p.entrySizeMode === "quote_qty") {
    fields.quote_qty = { cel: half ? "size * 11.25" : "size * 22.5" };
  } else {
    fields.qty = { cel: half ? "size / 2.0" : "size" };
  }
  if (p.entryOrderType === "limit") {
    fields.price = { cel: "bars.body[0].close" };
    fields.time_in_force = p.timeInForce;
    if (p.postOnly) fields.post_only = true;
  }
  if (p.brackets) {
    fields.stop_loss = { trigger_price: { cel: `$('#dip')[0].store.low - ${p.stopAtr.toFixed(1)} * $('#dip')[0].store.atr` } };
    fields.take_profit = { trigger_price: { cel: `$('#dip')[0].store.low + ${p.targetAtr} * $('#dip')[0].store.atr` } };
  }
  return fields;
}

function buildStopFields(p: Params): Record<string, unknown> {
  const trigCel = `$('#dip')[0].store.low - ${p.stopAtr.toFixed(1)} * $('#dip')[0].store.atr`;
  const targetCel = `$('#dip')[0].store.low + ${p.targetAtr} * $('#dip')[0].store.atr`;
  if (p.stopOrderType === "oco") {
    return {
      side: "sell",
      type: "oco",
      qty: "held",
      stop_loss: p.ocoStopHasLimit
        ? { trigger_price: { cel: trigCel }, price: { cel: `(${trigCel}) * 0.995` } }
        : { trigger_price: { cel: trigCel } },
      take_profit: { trigger_price: { cel: targetCel } },
    };
  }
  if (p.stopOrderType === "stop_loss_limit" || p.stopOrderType === "take_profit_limit") {
    const t = p.stopOrderType === "stop_loss_limit" ? trigCel : targetCel;
    return {
      side: "sell",
      type: p.stopOrderType,
      qty: "held",
      trigger_price: { cel: t },
      price: { cel: `(${t}) * 0.998` },
      time_in_force: p.timeInForce,
    };
  }
  if (p.stopOrderType === "limit") {
    return { side: "sell", type: "limit", qty: "held", price: { cel: targetCel }, time_in_force: p.timeInForce };
  }
  if (p.stopOrderType === "market") {
    return { side: "sell", type: "market", qty: "held" };
  }
  if (p.stopOrderType === "take_profit") {
    return { side: "sell", type: "take_profit", qty: "held", trigger_price: { cel: targetCel } };
  }
  return {
    side: "sell",
    type: "stop_loss",
    qty: "held",
    trigger_price: { cel: trigCel },
  };
}

export function strategyFile(p: Params) {
  const assets = p.eachEnabled
    ? [
        ["binance:SOL", "binance:USDT"],
        ["binance:ETH", "binance:USDT"],
        ["binance:BTC", "binance:USDT"],
      ]
    : [["binance:SOL", "binance:USDT"]];

  return {
    agentix: 1,
    name: "sol-pullback",
    directions: "Buy SOL dips inside an uptrend. Small size when the news is mixed.",
    explore: { every: "1h" },
    connections: {
      bars: { room: "market.binance.{assets}.bar.1h", assets, last: 60, wake: "each" },
      ema50: { function: "indicators.ema", when: "bars", deadline: "2s", input: "{'values': bars.body.map(b, b.close), 'period': 50}" },
      rsi14: { function: "indicators.rsi", when: "bars", deadline: "2s", input: "{'values': bars.body.map(b, b.close), 'period': 14}" },
      atr14: { function: "indicators.atr", when: "bars", deadline: "2s", input: "{'bars': bars.body.map(b, b), 'period': 14}" },
      news: { room: "data.cryptonews.news-sol", last: 5, wake: "each", in_test: "pass" },
      size: { value: { type: "number", minimum: 0.5, maximum: 5 }, set_by: "scout" },
      max_hold: p.openHoldFilled
        ? { value: { type: "number", minimum: 1 }, set_by: "written", is: p.holdH * 3_600_000 }
        : { value: { type: "number", minimum: 1 }, set_by: "open" },
      venue: {
        trade: "binance",
        mode: "spot",
        ...(p.eachEnabled ? {} : { assets: ["binance:SOL", "binance:USDT"] }),
        modifiers: { out: ["snap_to_tick"] },
      },
    },
    tree: {
      id: "root",
      type: "line",
      title: "SOL pullback",
      ...(p.eachEnabled ? { each: "bars" } : {}),
      children: [
        {
          id: "trend",
          type: "logic",
          title: "Trend",
          pass: "bars.body[0].close > ema50.body",
        },
        {
          id: "dip",
          type: "logic",
          title: "Dip",
          pass: `rsi14.body < ${p.rsi}`,
          keep: { low: "bars.body[0].low", atr: "atr14.body", at: "bars.as_of" },
        },
        {
          id: "size",
          type: "logic",
          title: "Size",
          asks_scout: "size",
          directions: "Pick a size between 0.5 and 5 SOL. Smaller if news is mixed.",
          ask: { deadline: "20s", catch: "end_group" },
        },
        {
          id: "buy",
          type: "if",
          title: "Buy",
          children: [
            {
              id: "buy_calm",
              title: "calm",
              guard: `atr14.body / bars.body[0].close < ${(p.calmPct / 100).toFixed(2)}`,
              children: [
                {
                  id: "buy_full",
                  type: "order",
                  title: "Buy full",
                  tags: ["buys"],
                  bound: "once",
                  no_return: true,
                  via: "venue",
                  fields: buildEntryFields(p, false),
                  ask: { deadline: "30s", catch: { retry: 3 } },
                  ...(p.entryOrderType === "market" ? { expect: { slippage_bps: { normal: 15, limit: 50, on_miss: "issue" } } } : {}),
                },
              ],
            },
            {
              id: "buy_wild",
              title: "wild",
              children: [
                {
                  id: "buy_half",
                  type: "order",
                  title: "Buy half",
                  tags: ["buys"],
                  bound: "once",
                  no_return: true,
                  via: "venue",
                  fields: buildEntryFields(p, true),
                  ask: { deadline: "30s", catch: { retry: 3 } },
                  ...(p.entryOrderType === "market" ? { expect: { slippage_bps: { normal: 15, limit: 50, on_miss: "issue" } } } : {}),
                },
              ],
            },
          ],
        },
        {
          id: "manage",
          type: "all",
          title: "Manage",
          children: [
            {
              id: "stop",
              type: "order",
              title: "Stop",
              tags: ["exits"],
              via: "venue",
              fields: buildStopFields(p),
              ask: { deadline: "30s", catch: { retry: 3 } },
              on_pass: [[".exits", "active", false]],
            },
            {
              id: "target_line",
              type: "line",
              title: "Target lane",
              children: [
                {
                  id: "target",
                  type: "logic",
                  title: "Target hit",
                  tags: ["exits"],
                  pass: `bars.body[0].close >= $('#dip')[0].store.low + ${p.targetAtr} * $('#dip')[0].store.atr`,
                },
                {
                  id: "target_sell",
                  type: "order",
                  title: "Sell target",
                  tags: ["exits"],
                  via: "venue",
                  fields: { side: "sell", type: "market", qty: "held" },
                  ask: { deadline: "30s", catch: { retry: 3 } },
                  on_pass: [[".exits", "active", false]],
                },
              ],
            },
            {
              id: "stalled_line",
              type: "line",
              title: "Stalled lane",
              children: [
                {
                  id: "stalled",
                  type: "logic",
                  title: "Stalled",
                  tags: ["exits"],
                  pass: "bars.as_of - $('#dip')[0].store.at >= max_hold",
                },
                {
                  id: "stalled_sell",
                  type: "order",
                  title: "Sell stalled",
                  tags: ["exits"],
                  via: "venue",
                  fields: { side: "sell", type: "market", qty: "held" },
                  ask: { deadline: "30s", catch: { retry: 3 } },
                  on_pass: [[".exits", "active", false]],
                },
              ],
            },
            {
              id: "news_line",
              type: "line",
              title: "News lane",
              children: [
                {
                  id: "news",
                  type: "listen",
                  title: "Bad news",
                  tags: ["exits"],
                  on: "news",
                  notify: true,
                  pass: "news.body[0].score < -0.5",
                  directions: "Say what the news was and whether it is about SOL itself.",
                },
                {
                  id: "news_sell",
                  type: "order",
                  title: "Sell on news",
                  tags: ["exits"],
                  via: "venue",
                  fields: { side: "sell", type: "market", qty: "held" },
                  ask: { deadline: "30s", catch: { retry: 3 } },
                  on_pass: [[".exits", "active", false]],
                },
              ],
            },
          ],
        },
      ],
    },
  };
}

/** The block's own JSON, found in the file. */
export function blockJson(p: Params, id: BlockId): unknown {
  const file = strategyFile(p);
  const walk = (n: unknown): unknown => {
    if (!n || typeof n !== "object") return undefined;
    if ((n as { id?: string }).id === id) return n;
    for (const v of Object.values(n as object)) {
      const f = walk(v);
      if (f) return f;
    }
    return undefined;
  };
  return walk(file.tree);
}
