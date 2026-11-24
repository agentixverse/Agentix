// Fake data for the strategy builder mockup (context/design/strategy-builder.md). No host calls.
// "Buy SOL dips inside an uptrend": a line of trend → dip → size → buy (if) → manage (all of four exits).

export type Mode = "build" | "test" | "live";
export type Tab = "details" | "reads" | "affects" | "activity" | "chat";

export type Params = {
  rsi: number; // dip: RSI14 below this
  stopAtr: number; // stop: this many ATRs under the dip's low
  targetAtr: number; // target: this many ATRs over the dip's low
  holdH: number; // stalled: hours at most
  calmPct: number; // buy: ATR/close under this is calm
};

export const DEFAULT_PARAMS: Params = { rsi: 35, stopAtr: 2, targetAtr: 6, holdH: 48, calmPct: 3 };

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

export type Kind = "condition" | "value" | "order" | "group" | "listen";

// ── The market: 140 one-hour SOL bars, an uptrend with a dip at bar 96 ─────────────────────────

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

export const stopPrice = (p: Params) => +(DIP_LOW - p.stopAtr * ATR).toFixed(2);
export const targetPrice = (p: Params) => +(DIP_LOW + p.targetAtr * ATR).toFixed(2);
/** Loss if the stop fills, as a share of the trade. */
export const lossPct = (p: Params) => ((ENTRY_PRICE - stopPrice(p)) / ENTRY_PRICE) * 100;
/** Max loss per trade as a share of the orb: the trade is at most a quarter of the orb. */
export const maxLossOfOrb = (p: Params) => lossPct(p) * 0.4;

// ── Test numbers move with the params, so the controls mean something ───────────────────────────

export function testStats(p: Params) {
  const rsiShift = (p.rsi - 35) * 2.2; // more dips taken as the threshold rises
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

// ── The blocks ─────────────────────────────────────────────────────────────────────────────────

export type BlockMeta = {
  id: BlockId;
  kind: Kind;
  type: string; // the file's block type
  title: string;
  step?: number;
  reads: SourceId[];
  affects: string[];
  live: LiveState;
  build: { value: "true" | "false" | "can't say" | string; why: string };
  test: { runs: number; passed: number; fills?: number };
};

export const BLOCKS: Record<BlockId, BlockMeta> = {
  trend: {
    id: "trend",
    kind: "condition",
    type: "if",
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
    kind: "condition",
    type: "if",
    title: "Dip",
    step: 2,
    reads: ["rsi14", "atr14", "bars"],
    affects: ["Keeps the dip's low, the ATR and the time for the stop and target"],
    live: "listening",
    build: { value: "false", why: "RSI is 41 now. It needs to fall under the threshold" },
    test: { runs: 2611, passed: 96 },
  },
  size: {
    id: "size",
    kind: "value",
    type: "value",
    title: "Size",
    step: 3,
    reads: ["size_value"],
    affects: ["How much the buy spends"],
    live: "waiting",
    build: { value: "can't say", why: "The scout picks it when a dip passes" },
    test: { runs: 96, passed: 96 },
  },
  buy: {
    id: "buy",
    kind: "group",
    type: "if",
    title: "Buy",
    step: 4,
    reads: ["atr14", "bars"],
    affects: ["Runs once per mission (no return)"],
    live: "idle",
    build: { value: "calm", why: "ATR is 2.0% of the price, under 3%" },
    test: { runs: 96, passed: 41, fills: 41 },
  },
  buy_full: {
    id: "buy_full",
    kind: "order",
    type: "order",
    title: "Buy full",
    reads: ["venue", "size_value"],
    affects: ["Spends the full size", "Locks the buy for this mission"],
    live: "idle",
    build: { value: "true", why: "This branch would run now" },
    test: { runs: 29, passed: 29, fills: 29 },
  },
  buy_half: {
    id: "buy_half",
    kind: "order",
    type: "order",
    title: "Buy half",
    reads: ["venue", "size_value"],
    affects: ["Spends half the size", "Locks the buy for this mission"],
    live: "idle",
    build: { value: "false", why: "Only when ATR is over 3% of the price" },
    test: { runs: 12, passed: 12, fills: 12 },
  },
  manage: {
    id: "manage",
    kind: "group",
    type: "all",
    title: "Manage",
    step: 5,
    reads: [],
    affects: ["Four exits race; the first to pass switches the others off"],
    live: "listening",
    build: { value: "can't say", why: "Starts once a buy fills" },
    test: { runs: 41, passed: 41 },
  },
  stop: {
    id: "stop",
    kind: "order",
    type: "order",
    title: "Stop",
    reads: ["atr14", "venue"],
    affects: ["Sells everything held", "Switches off target, stalled and bad news"],
    live: "waiting",
    build: { value: "$21.42", why: "Rests at the venue as soon as the buy fills" },
    test: { runs: 41, passed: 15, fills: 15 },
  },
  target: {
    id: "target",
    kind: "condition",
    type: "if",
    title: "Target hit",
    reads: ["bars", "atr14"],
    affects: ["Sells at market", "Switches off stop, stalled and bad news"],
    live: "listening",
    build: { value: "false", why: "Close is $23.12; the target is $25.02" },
    test: { runs: 41, passed: 19, fills: 19 },
  },
  stalled: {
    id: "stalled",
    kind: "condition",
    type: "after",
    title: "Stalled",
    reads: ["max_hold"],
    affects: ["Sells at market", "Switches off stop, target and bad news"],
    live: "listening",
    build: { value: "31 h left", why: "The mission has held for 17 hours" },
    test: { runs: 41, passed: 5, fills: 5 },
  },
  news: {
    id: "news",
    kind: "listen",
    type: "listen",
    title: "Bad news",
    reads: ["news_room"],
    affects: ["Asks you first", "Sells at market", "Switches off the other exits"],
    live: "listening",
    build: { value: "can't say", why: "No news in the last hour. In a test this passes (news isn't replayed)" },
    test: { runs: 41, passed: 2, fills: 2 },
  },
};

export const SOURCES: Record<SourceId, { label: string; kind: string; from: string; now: string }> = {
  bars: { label: "SOL bars, 1h", kind: "room", from: "market.binance · bar.1h", now: "close $23.12 · 14:00" },
  ema50: { label: "EMA 50", kind: "function", from: "indicators.ema", now: "$22.41" },
  rsi14: { label: "RSI 14", kind: "function", from: "indicators.rsi", now: "41.2" },
  atr14: { label: "ATR 14", kind: "function", from: "indicators.atr", now: "$0.45 (2.0%)" },
  news_room: { label: "SOL news", kind: "data room", from: "data.cryptonews · news-sol", now: "score +0.2 · 52 min ago" },
  size_value: { label: "Size", kind: "scout value", from: "the scout, 0.5–5 SOL", now: "2.5 SOL (last pick)" },
  max_hold: { label: "Max hold", kind: "open value", from: "you, at approval", now: "48 h" },
  venue: { label: "Binance spot", kind: "trade", from: "orb Main · SOL/USDT", now: "free 1,240 USDT" },
};

// ── Missions ────────────────────────────────────────────────────────────────────────────────────

export type Mission = {
  id: number;
  state: "in_trade" | "exploring" | "closed" | "skipped";
  at: BlockId;
  pnl?: number;
  note: string;
  opened?: string;
  size?: string;
  timeline: { block: BlockId | "start"; at: string; says: string }[];
};

export const MISSIONS: Mission[] = [
  {
    id: 41,
    state: "in_trade",
    at: "stop",
    pnl: 2.1,
    note: "In trade 17 h",
    opened: "bought 2.5 SOL at $22.55",
    size: "2.5 SOL · $56.38",
    timeline: [
      { block: "start", at: "Nov 23 20:00", says: "Exploration started" },
      { block: "trend", at: "Nov 23 20:00", says: "Close $22.71 > EMA $22.30" },
      { block: "dip", at: "Nov 24 01:00", says: "RSI 32.4 < 35. Low kept: $22.32" },
      { block: "size", at: "Nov 24 01:00", says: "Scout picked 2.5 SOL: “trend is clean”" },
      { block: "buy_full", at: "Nov 24 01:00", says: "Calm (2.0%). Filled 2.5 SOL at $22.55" },
      { block: "stop", at: "Nov 24 01:00", says: "Stop resting at $21.42" },
    ],
  },
  {
    id: 42,
    state: "exploring",
    at: "dip",
    note: "Waiting for a dip",
    timeline: [
      { block: "start", at: "Nov 24 14:00", says: "Exploration started" },
      { block: "trend", at: "Nov 24 14:00", says: "Close $23.12 > EMA $22.41" },
      { block: "dip", at: "Nov 24 14:00", says: "Listening: RSI 41.2" },
    ],
  },
  {
    id: 40,
    state: "closed",
    at: "target",
    pnl: 6.8,
    note: "Target hit",
    opened: "bought 3 SOL at $20.94",
    timeline: [
      { block: "start", at: "Nov 21 09:00", says: "Exploration started" },
      { block: "dip", at: "Nov 21 13:00", says: "RSI 33.1 < 35" },
      { block: "buy_full", at: "Nov 21 13:00", says: "Filled 3 SOL at $20.94" },
      { block: "target", at: "Nov 22 22:00", says: "Close $22.37 ≥ target. Sold at $22.36" },
    ],
  },
  {
    id: 39,
    state: "skipped",
    at: "news",
    note: "Skipped: news −0.7",
    timeline: [
      { block: "start", at: "Nov 20 04:00", says: "Exploration started" },
      { block: "dip", at: "Nov 20 11:00", says: "RSI 30.8 < 35" },
      { block: "news", at: "Nov 20 11:00", says: "News score −0.7: you said no-go" },
    ],
  },
  {
    id: 38,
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
  { at: "01:00", who: "#41", says: "passed: RSI 32.4. Low $22.32 kept" },
  { at: "Nov 23", who: "you", says: "approved version 7 (stop 2.0 × ATR)" },
];

// ── The file, as plain JSON: what the Developer toggle shows ────────────────────────────────────

export function strategyFile(p: Params) {
  return {
    agentix: 1,
    name: "sol-pullback",
    directions: "Buy SOL dips inside an uptrend. Small size when the news is mixed.",
    explore: { every: "1h" },
    connections: {
      bars: { room: "market.binance.{assets}.bar.1h", assets: [["binance:SOL", "binance:USDT"]], last: 60, wake: "each" },
      ema50: { function: "indicators.ema", when: "bars", deadline: "2s", input: "{'values': bars.body.map(b, b.close), 'period': 50}" },
      rsi14: { function: "indicators.rsi", when: "bars", deadline: "2s", input: "{'values': bars.body.map(b, b.close), 'period': 14}" },
      atr14: { function: "indicators.atr", when: "bars", deadline: "2s", input: "{'bars': bars.body, 'period': 14}" },
      news: { room: "data.cryptonews.news-sol", last: 5, wake: "each", in_test: "pass" },
      size: { value: { type: "number", minimum: 0.5, maximum: 5 }, set_by: "scout" },
      max_hold: { value: { type: "string", default: `${p.holdH}h` }, set_by: "open" },
      venue: {
        trade: "binance",
        mode: "spot",
        assets: ["binance:SOL", "binance:USDT"],
        modifiers: { out: "snap_to_tick" },
      },
    },
    tree: {
      type: "line",
      children: [
        { id: "trend", type: "if", title: "Trend", when: "bars.body[0].close > ema50.body[0]" },
        {
          id: "dip",
          type: "if",
          title: "Dip",
          when: `rsi14.body[0] < ${p.rsi}`,
          store: { low: "bars.body[0].low", atr: "atr14.body[0]", at: "bars.as_of" },
        },
        { id: "size", type: "value", title: "Size", of: "size" },
        {
          id: "buy",
          type: "if",
          title: "Buy",
          no_return: true,
          branches: [
            { label: "calm", when: `atr14.body[0] / bars.body[0].close < ${(p.calmPct / 100).toFixed(2)}`, then: { id: "buy_full", type: "order", side: "buy", qty: "size" } },
            { label: "wild", then: { id: "buy_half", type: "order", side: "buy", qty: "size / 2" } },
          ],
        },
        {
          id: "manage",
          type: "all",
          title: "Manage",
          children: [
            { id: "stop", type: "order", side: "sell", order_type: "stop_loss", qty: "held", trigger: `.dip.store.low - ${p.stopAtr.toFixed(1)} * .dip.store.atr`, on_pass: { off: ".exits" } },
            { id: "target", type: "if", when: `bars.body[0].close >= .dip.store.low + ${p.targetAtr} * .dip.store.atr`, then: { type: "order", side: "sell", qty: "held" }, on_pass: { off: ".exits" } },
            { id: "stalled", type: "after", wait: "max_hold", then: { type: "order", side: "sell", qty: "held" }, on_pass: { off: ".exits" } },
            { id: "news", type: "listen", on: "news", when: "news.body[0].score < -0.5", ask: "user", then: { type: "order", side: "sell", qty: "held" }, on_pass: { off: ".exits" } },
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
