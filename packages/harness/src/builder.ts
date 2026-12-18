import { z } from "zod";

export const StrategyArchetypeSchema = z.enum([
  "rsi",
  "ema_pullback",
  "cross",
  "dip",
]);
export type StrategyArchetype = z.infer<typeof StrategyArchetypeSchema>;

export const BarIntervalSchema = z.enum(["1m", "5m", "15m", "1h", "4h", "1d"]);
export type BarInterval = z.infer<typeof BarIntervalSchema>;

export const MaTypeSchema = z.enum(["ema", "sma"]);
export type MaType = z.infer<typeof MaTypeSchema>;

export const StrategySpecSchema = z.object({
  archetype: StrategyArchetypeSchema,
  name: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  directions: z.string().min(1),
  baseSymbol: z.string().min(1),
  quoteSymbol: z.string().min(1).default("USDC"),
  pair: z.tuple([z.string().min(1), z.string().min(1)]),
  orb: z.string().min(1).default("coingecko"),
  interval: BarIntervalSchema.default("1h"),
  orderUsd: z.number().min(10).max(1_000_000).default(250),
  stopLossPct: z.number().min(0.5).max(80).default(8),
  takeProfitPct: z.number().min(1).max(500).default(20),
  maxHoldHours: z.number().int().min(1).max(720).default(72),
  rsiPeriod: z.number().int().min(2).max(200).default(14),
  rsiEntry: z.number().min(5).max(80).default(30),
  rsiExit: z.number().min(20).max(95).default(70),
  emaPeriod: z.number().int().min(5).max(500).default(50),
  fastMaPeriod: z.number().int().min(2).max(200).default(9),
  slowMaPeriod: z.number().int().min(3).max(500).default(21),
  maType: MaTypeSchema.default("ema"),
  dipPct: z.number().min(0.5).max(80).default(10),
  dipLookback: z.number().int().min(2).max(200).default(24),
});

export type StrategySpec = z.infer<typeof StrategySpecSchema>;

export interface ResolvedPoolHint {
  baseSymbol?: string;
  quoteSymbol?: string;
  pair?: [string, string];
  orb?: string;
  latestPrice?: number;
}

export interface CheckStrategyResult {
  passed: boolean;
  refusals?: Array<{
    block?: string | null;
    pointer?: string;
    code?: string;
    reason: string;
  }>;
  warnings?: Array<{
    block?: string | null;
    pointer?: string;
    code?: string;
    severity?: string;
    reason: string;
  }>;
  protection?: unknown[];
}

export interface TradeFill {
  id?: string;
  side: "buy" | "sell";
  price: number;
  qty?: number;
  quoteUsd?: number;
  at?: number | string;
  blockId?: string;
  reason?: string;
  exitCause?: string;
  feeUsd?: number;
  slippageBps?: number;
  pnlUsd?: number;
  pnlPct?: number;
  entryPrice?: number;
  holdMs?: number;
}

export interface TradeExplainContext {
  signals?: Record<string, number | string>;
  bar?: {
    open?: number;
    high?: number;
    low?: number;
    close: number;
    volume?: number;
    at?: number | string;
  };
  pair?: string;
  interval?: string;
  poolName?: string;
}

export interface TradeExplanation {
  headline: string;
  summary: string;
  bullets: string[];
  blockIds: string[];
  assistant: boolean;
}

export type AgentixCapability =
  | { orb: string; in_test?: "pass" | "block" | "skip" }
  | { thread: string; in_test?: "pass" | "block" | "skip" };

export interface AgentixInputSpec {
  schema: Record<string, unknown>;
  by: "fixed" | "deploy";
  default?: unknown;
}

export interface AgentixRoomSpec {
  from: string;
  room: string;
  assets?: unknown[];
  last: number;
  wake?: "each" | { every: string } | { all: string };
  in_test?: "pass" | "block";
}

export interface AgentixNodeBase {
  id: string;
  title?: string;
  tags?: string[];
}

export type AgentixNode =
  | (AgentixNodeBase & {
      kind: "line" | "all" | "race";
      each?: string;
      state?: Record<string, string>;
      children: AgentixNode[];
    })
  | (AgentixNodeBase & {
      kind: "if";
      each?: string;
      state?: Record<string, string>;
      if: string;
      then: AgentixNode[];
      else?: AgentixNode[];
    })
  | (AgentixNodeBase & {
      kind: "watch";
      each?: string;
      state?: Record<string, string>;
      on: string;
      if?: string;
      children: AgentixNode[];
    })
  | (AgentixNodeBase & {
      kind: "wait";
      if: string;
      commit?: true;
    })
  | (AgentixNodeBase & {
      kind: "let" | "set";
      values: Record<string, string>;
    })
  | (AgentixNodeBase & {
      kind: "call";
      tool: string;
      input: Record<string, unknown>;
      try?: boolean;
      deadline?: string;
      retries?: number;
      as?: string;
      commit?: true;
    });

export interface AgentixStrategyFile {
  agentix: 2;
  name: string;
  directions?: string;
  explore?: "once" | { every: string };
  uses: Record<string, AgentixCapability>;
  inputs?: Record<string, AgentixInputSpec>;
  rooms?: Record<string, AgentixRoomSpec>;
  tree: AgentixNode;
}

const KNOWN_TOKENS = [
  "BONK",
  "WIF",
  "SOL",
  "BTC",
  "ETH",
  "JUP",
  "PEPE",
  "DOGE",
  "AVAX",
  "ARB",
  "OP",
  "SUI",
  "POPCAT",
  "PYTH",
  "RAY",
  "ORCA",
  "JTO",
  "RENDER",
  "RNDR",
  "TIA",
  "INJ",
  "LINK",
  "UNI",
  "AAVE",
  "MKR",
  "TRUMP",
  "FARTCOIN",
  "PENGU",
  "HYPE",
  "APT",
  "NEAR",
  "ADA",
  "XRP",
  "BNB",
] as const;

const KNOWN_QUOTES = new Set(["USDC", "USDT", "USD", "SOL", "ETH", "BTC"]);

const TOKEN_STOPWORDS = new Set([
  "BUY",
  "SELL",
  "WHEN",
  "WITH",
  "EVERY",
  "TEST",
  "THE",
  "AND",
  "FOR",
  "PER",
  "TRADE",
  "STOP",
  "LOSS",
  "TAKE",
  "PROFIT",
  "RSI",
  "EMA",
  "SMA",
  "DIP",
  "CROSS",
  "CROSSOVER",
  "PULLBACK",
  "UPTREND",
  "TREND",
  "SWITCH",
  "CHANGE",
  "TIGHTEN",
  "ADD",
  "SET",
  "USE",
  "SIZE",
  "HOLD",
  "MAX",
  "MIN",
  "ABOVE",
  "BELOW",
  "UNDER",
  "OVER",
  "INTO",
  "FROM",
  "TIMEFRAME",
  "INTERVAL",
  "MOVING",
  "AVERAGE",
  "USDC",
  "USDT",
  "USD",
]);

function slugify(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "agentix-strategy";
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function makePairIds(
  orb: string,
  baseSymbol: string,
  quoteSymbol: string,
): [string, string] {
  const prefix = orb === "paper-net" ? "paper" : orb === "coingecko" ? "spl" : slugify(orb);
  return [
    `${prefix}:${baseSymbol.toLowerCase()}`,
    `${prefix}:${quoteSymbol.toLowerCase()}`,
  ];
}

function archetypeSlug(archetype: StrategyArchetype): string {
  switch (archetype) {
    case "rsi":
      return "rsi-reversion";
    case "ema_pullback":
      return "ema-pullback";
    case "cross":
      return "ma-crossover";
    case "dip":
      return "dip-buyer";
  }
}

function archetypeTitle(spec: Pick<StrategySpec, "archetype" | "baseSymbol" | "quoteSymbol" | "maType">): string {
  const pair = `${spec.baseSymbol}/${spec.quoteSymbol}`;
  switch (spec.archetype) {
    case "rsi":
      return `${pair} RSI Mean Reversion`;
    case "ema_pullback":
      return `${pair} EMA Trend Pullback`;
    case "cross":
      return `${pair} ${spec.maType.toUpperCase()} Crossover`;
    case "dip":
      return `${pair} Dip Buyer`;
  }
}

function buildDirections(spec: StrategySpec): string {
  const pair = `${spec.baseSymbol}/${spec.quoteSymbol}`;
  const riskTail = `Size $${spec.orderUsd} per trade with a venue-resting -${spec.stopLossPct}% stop loss, +${spec.takeProfitPct}% take profit, and ${spec.maxHoldHours}h max hold.`;
  switch (spec.archetype) {
    case "rsi":
      return `Buy ${pair} on ${spec.interval} bars when RSI(${spec.rsiPeriod}) falls below ${spec.rsiEntry}; exit above RSI ${spec.rsiExit}, on take profit, stop loss, or timeout. ${riskTail}`;
    case "ema_pullback":
      return `Buy ${pair} pullbacks on ${spec.interval} bars while price holds above EMA(${spec.emaPeriod}) and RSI(${spec.rsiPeriod}) dips below ${spec.rsiEntry}. ${riskTail}`;
    case "cross":
      return `Buy ${pair} on ${spec.interval} bars when ${spec.maType.toUpperCase()}(${spec.fastMaPeriod}) crosses above ${spec.maType.toUpperCase()}(${spec.slowMaPeriod}); exit on death cross, take profit, stop loss, or timeout. ${riskTail}`;
    case "dip":
      return `Buy ${pair} on ${spec.interval} bars when price drops at least ${spec.dipPct}% below its ${spec.dipLookback}-bar high. ${riskTail}`;
  }
}

function isStrategyFile(
  value: StrategySpec | AgentixStrategyFile | undefined,
): value is AgentixStrategyFile {
  return Boolean(
    value &&
      typeof value === "object" &&
      "agentix" in value &&
      value.agentix === 2 &&
      "tree" in value,
  );
}

function numDefault(
  inputs: Record<string, AgentixInputSpec> | undefined,
  key: string,
  fallback: number,
): number {
  const raw = inputs?.[key]?.default;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}

function findEntryWaitExpr(node: AgentixNode): string {
  if (node.kind === "wait" && node.id === "entry_signal") return node.if;
  if (node.kind === "wait") return node.if;
  if ("children" in node) {
    for (const child of node.children) {
      const found = findEntryWaitExpr(child);
      if (found) return found;
    }
  }
  if (node.kind === "if") {
    for (const child of node.then) {
      const found = findEntryWaitExpr(child);
      if (found) return found;
    }
  }
  return "";
}

/**
 * Reconstruct a StrategySpec from an existing `agentix: 2` strategy file so
 * follow-up prompts can edit any previously compiled strategy cleanly.
 */
export function extractSpecFromStrategy(
  strategy: AgentixStrategyFile,
): StrategySpec {
  const inputs = strategy.inputs ?? {};
  const pairRaw = inputs.pair?.default;
  const pair: [string, string] =
    Array.isArray(pairRaw) &&
    pairRaw.length >= 2 &&
    typeof pairRaw[0] === "string" &&
    typeof pairRaw[1] === "string"
      ? [pairRaw[0], pairRaw[1]]
      : ["spl:sol", "spl:usdc"];

  const baseSymbol = (pair[0].split(":")[1] ?? pair[0]).toUpperCase();
  const quoteSymbol = (pair[1].split(":")[1] ?? pair[1]).toUpperCase();

  const mainCap = strategy.uses.main;
  const orb =
    mainCap && "orb" in mainCap && typeof mainCap.orb === "string"
      ? mainCap.orb
      : "coingecko";

  const barsRoom = strategy.rooms?.bars?.room ?? "market.{assets}.bar.1h";
  const intervalMatch = barsRoom.match(/\.bar\.(1m|5m|15m|1h|4h|1d)$/);
  const interval: BarInterval = (intervalMatch?.[1] as BarInterval) ?? "1h";

  const entryExpr = findEntryWaitExpr(strategy.tree);
  let archetype: StrategyArchetype = "rsi";
  let maType: MaType = "ema";

  if ("dip_pct" in inputs || entryExpr.includes("indicators.max(")) {
    archetype = "dip";
  } else if ("fast_period" in inputs && "slow_period" in inputs) {
    archetype = "cross";
    maType = entryExpr.includes("indicators.sma(") ? "sma" : "ema";
  } else if ("ema_period" in inputs || (entryExpr.includes("indicators.ema(") && entryExpr.includes("indicators.rsi("))) {
    archetype = "ema_pullback";
  } else {
    archetype = "rsi";
  }

  const maxHoldMs = numDefault(inputs, "max_hold_ms", 72 * 3_600_000);
  const spec: StrategySpec = {
    archetype,
    name: strategy.name,
    title: strategy.tree.title ?? archetypeTitle({ archetype, baseSymbol, quoteSymbol, maType }),
    directions: strategy.directions ?? "",
    baseSymbol,
    quoteSymbol,
    pair,
    orb,
    interval,
    orderUsd: numDefault(inputs, "order_usd", 250),
    stopLossPct: numDefault(inputs, "stop_loss_pct", 8),
    takeProfitPct: numDefault(inputs, "take_profit_pct", 20),
    maxHoldHours: Math.max(1, Math.round(maxHoldMs / 3_600_000)),
    rsiPeriod: Math.round(numDefault(inputs, "rsi_period", 14)),
    rsiEntry: numDefault(inputs, "rsi_entry", archetype === "ema_pullback" ? 45 : 30),
    rsiExit: numDefault(inputs, "rsi_exit", 70),
    emaPeriod: Math.round(numDefault(inputs, "ema_period", 50)),
    fastMaPeriod: Math.round(numDefault(inputs, "fast_period", 9)),
    slowMaPeriod: Math.round(numDefault(inputs, "slow_period", 21)),
    maType,
    dipPct: numDefault(inputs, "dip_pct", 10),
    dipLookback: Math.round(numDefault(inputs, "dip_lookback", 24)),
  };

  if (!spec.directions) {
    spec.directions = buildDirections(spec);
  }
  return spec;
}

function detectPair(prompt: string): { base?: string; quote?: string } {
  // Explicit slash pair like SOL/USDC or BONK/USDT
  const slashMatch = prompt.match(/\b([A-Za-z][A-Za-z0-9]{1,9})\s*\/\s*([A-Za-z]{3,5})\b/);
  if (slashMatch?.[1] && slashMatch[2]) {
    const base = slashMatch[1].toUpperCase();
    const quote = slashMatch[2].toUpperCase();
    if (!TOKEN_STOPWORDS.has(base) && KNOWN_QUOTES.has(quote)) {
      return { base, quote };
    }
  }

  // Known token symbols (case-insensitive word match)
  for (const sym of KNOWN_TOKENS) {
    const re = new RegExp(`\\b${sym}\\b`, "i");
    if (re.test(prompt)) {
      return { base: sym };
    }
  }

  // Fallback for "switch to XYZ" or "on XYZ"
  const switchMatch = prompt.match(
    /\b(?:switch\s+to|change\s+(?:pair|token|asset)\s+to|trade)\s+\$?([A-Za-z][A-Za-z0-9]{1,9})\b/i,
  );
  if (switchMatch?.[1]) {
    const cand = switchMatch[1].toUpperCase();
    if (!TOKEN_STOPWORDS.has(cand)) {
      return { base: cand };
    }
  }

  return {};
}

function detectArchetype(prompt: string): StrategyArchetype | null {
  const lower = prompt.toLowerCase();

  // EMA trend pullback (match singular/plural "pullback(s)" and uptrend/EMA+RSI combos)
  if (
    /\bpullbacks?\b/.test(lower) ||
    (/\bema\b/.test(lower) && /\b(uptrend|trend)\b/.test(lower)) ||
    (/\bema\b/.test(lower) && /\brsi\b/.test(lower))
  ) {
    return "ema_pullback";
  }

  // Moving average crossover
  if (
    /\bcross\s*over\b|\bcrossover\b|\bgolden\s+cross\b|\bmoving\s+average\b|\bma\s+cross\b|\bema\s+cross\b|\bsma\s+cross\b/.test(
      lower,
    )
  ) {
    return "cross";
  }

  // RSI mean reversion (check BEFORE generic "drops"/"dip" so "when RSI drops below 30" stays RSI)
  if (/\brsi\b|\boversold\b|\boverbought\b|\bmean\s+reversion\b/.test(lower)) {
    return "rsi";
  }

  // Dip buyer
  if (/\bdips?\b|\bdrawdown\b|\bdrop(?:s|ped)?\b|\bbelow\s+(?:its\s+)?(?:\d+\s*-?\s*bar\s+)?high\b/.test(lower)) {
    return "dip";
  }

  return null;
}

function detectInterval(prompt: string): BarInterval | null {
  const lower = prompt.toLowerCase();
  const explicit = lower.match(/\b(1m|5m|15m|1h|4h|1d)\b/);
  if (explicit?.[1]) return explicit[1] as BarInterval;
  if (/\b1\s*(?:min|minute)\b/.test(lower)) return "1m";
  if (/\b5\s*(?:min|minute)s?\b/.test(lower)) return "5m";
  if (/\b15\s*(?:min|minute)s?\b/.test(lower)) return "15m";
  if (/\b4\s*(?:hr|hour)s?\b/.test(lower)) return "4h";
  if (/\b(?:1\s*(?:hr|hour)|hourly)\b/.test(lower)) return "1h";
  if (/\b(?:1\s*day|daily)\b/.test(lower)) return "1d";
  return null;
}

export interface StrategyPromptAnalysis {
  isDiscussion: boolean;
  hasMarket: boolean;
  hasRule: boolean;
  canCompile: boolean;
}

const DISCUSSION_INTENT_RE =
  /^\s*(?:discuss|let'?s\s+(?:discuss|talk|brainstorm|plan|design)|help\s+me\s+(?:build|design|create|plan|think|come\s+up)|i\s+want\s+to\s+(?:build|make|design|create|discuss)\s+(?:a\s+)?strategy|brainstorm|chat|hi|hello|hey)\b/i;

const CONCRETE_RULE_RE =
  /\b(?:rsi|ema|sma|macd|atr|bollinger|vwap|stop[\s-]?loss|take[\s-]?profit|above|below|under|over|cross(?:es|ing|over)?|breakout|drop(?:s|ped)?|fall(?:s|ing)?|dip(?:s|ped)?|pullbacks?|rebound|oversold|overbought|mean\s+reversion|buy\s+\$?\d+|when\s+.+\b(?:drops?|falls?|rises?|crosses?|breaks?|reaches?|hits?|above|below)\b)\b/i;

/**
 * Distinguishes an actionable trade idea (which can be compiled into rules)
 * from an open-ended discussion / brainstorming message ("discuss I want to
 * build a strategy") so the compiler never fabricates a random BONK strategy.
 */
export function analyzeStrategyPrompt(prompt: string): StrategyPromptAnalysis {
  const trimmed = prompt.trim();
  const hasMarket = Boolean(detectPair(trimmed).base);
  const hasRule = Boolean(detectArchetype(trimmed)) || CONCRETE_RULE_RE.test(trimmed);
  const explicitDiscussion = DISCUSSION_INTENT_RE.test(trimmed);
  const isDiscussion = (!hasMarket && !hasRule) || (explicitDiscussion && !(hasMarket && hasRule));
  return {
    isDiscussion,
    hasMarket,
    hasRule,
    canCompile: !isDiscussion && (hasMarket || hasRule),
  };
}

/**
 * Deterministic natural-language parser that converts a prompt (or follow-up
 * edit instruction) into a validated `StrategySpec`. Works 100% offline.
 */
export function parsePromptToSpec(
  prompt: string,
  previous?: StrategySpec | AgentixStrategyFile,
  resolvedPool?: ResolvedPoolHint,
): StrategySpec {
  const prevSpec = previous
    ? isStrategyFile(previous)
      ? extractSpecFromStrategy(previous)
      : { ...previous }
    : null;

  const detectedArchetype = detectArchetype(prompt);
  const archetype: StrategyArchetype =
    detectedArchetype ?? prevSpec?.archetype ?? "rsi";

  const detectedPair = detectPair(prompt);
  const orb = resolvedPool?.orb ?? prevSpec?.orb ?? "coingecko";
  const baseSymbol =
    detectedPair.base ??
    resolvedPool?.baseSymbol?.toUpperCase() ??
    prevSpec?.baseSymbol ??
    "SOL";
  const quoteSymbol =
    detectedPair.quote ??
    resolvedPool?.quoteSymbol?.toUpperCase() ??
    prevSpec?.quoteSymbol ??
    "USDC";

  const pair: [string, string] =
    resolvedPool?.pair && (!detectedPair.base || resolvedPool.baseSymbol?.toUpperCase() === baseSymbol) && (resolvedPool.quoteSymbol ?? "USDC").toUpperCase() === quoteSymbol
      ? resolvedPool.pair
      : makePairIds(orb, baseSymbol, quoteSymbol);

  const interval: BarInterval =
    detectInterval(prompt) ?? prevSpec?.interval ?? "1h";

  let orderUsd = prevSpec?.orderUsd ?? 250;
  let stopLossPct = prevSpec?.stopLossPct ?? 8;
  let takeProfitPct = prevSpec?.takeProfitPct ?? 20;
  let maxHoldHours = prevSpec?.maxHoldHours ?? 72;
  let rsiPeriod = prevSpec?.rsiPeriod ?? 14;
  let rsiEntry =
    prevSpec?.rsiEntry ?? (archetype === "ema_pullback" ? 45 : 30);
  let rsiExit = prevSpec?.rsiExit ?? 70;
  let emaPeriod = prevSpec?.emaPeriod ?? 50;
  let fastMaPeriod = prevSpec?.fastMaPeriod ?? 9;
  let slowMaPeriod = prevSpec?.slowMaPeriod ?? 21;
  let maType: MaType = prevSpec?.maType ?? "ema";
  let dipPct = prevSpec?.dipPct ?? 10;
  let dipLookback = prevSpec?.dipLookback ?? 24;

  // Switching to ema_pullback from scratch uses a 45 RSI pullback threshold unless specified
  if (!prevSpec && archetype === "ema_pullback") {
    rsiEntry = 45;
  }

  // MA type (SMA vs EMA)
  if (/\bsma\b|\bsimple\s+moving\s+average\b/i.test(prompt)) {
    maType = "sma";
  } else if (/\bema\b|\bexponential\s+moving\s+average\b/i.test(prompt)) {
    maType = "ema";
  }

  // Position size in USD / USDC
  const sizePatterns = [
    /\$\s*(\d+(?:\.\d+)?)/,
    /(\d+(?:\.\d+)?)\s*(?:usdc|usdt|usd)\b/i,
    /\b(?:size|position(?:\s+size)?|amount|allocate|spend|order)\s+(?:of\s+|to\s+)?\$?(\d+(?:\.\d+)?)\b/i,
  ];
  for (const re of sizePatterns) {
    const m = prompt.match(re);
    if (m?.[1]) {
      orderUsd = clamp(Number(m[1]), 10, 1_000_000);
      break;
    }
  }

  // Stop loss %
  const slPatterns = [
    /(?:stop[\s-]*loss|stop|sl)\s*(?:to|at|of|=|:)?\s*-?(\d+(?:\.\d+)?)\s*%/i,
    /-?(\d+(?:\.\d+)?)\s*%\s*(?:stop[\s-]*loss|stop|sl)\b/i,
  ];
  for (const re of slPatterns) {
    const m = prompt.match(re);
    if (m?.[1]) {
      stopLossPct = clamp(Number(m[1]), 0.5, 80);
      break;
    }
  }

  // Take profit %
  const tpPatterns = [
    /(?:take[\s-]*profit|tp|target|recovery)\s*(?:to|at|of|=|:)?\s*\+?(\d+(?:\.\d+)?)\s*%/i,
    /\+?(\d+(?:\.\d+)?)\s*%\s*(?:take[\s-]*profit|tp|target|recovery)\b/i,
  ];
  for (const re of tpPatterns) {
    const m = prompt.match(re);
    if (m?.[1]) {
      takeProfitPct = clamp(Number(m[1]), 1, 500);
      break;
    }
  }

  // Max hold hours
  const holdHoursMatch = prompt.match(
    /\b(?:max[\s-]*hold|hold|timeout)\s*(?:of|to|for)?\s*(\d+)\s*(h|hr|hrs|hour|hours|d|day|days)\b/i,
  );
  if (holdHoursMatch?.[1] && holdHoursMatch[2]) {
    const val = Number(holdHoursMatch[1]);
    const unit = holdHoursMatch[2].toLowerCase();
    maxHoldHours = clamp(unit.startsWith("d") ? val * 24 : val, 1, 720);
  }

  // RSI pair: "change RSI to 25 and 75" or "RSI 25/75"
  const rsiPairMatch = prompt.match(
    /\brsi\s*(?:to|at|thresholds?)?\s*(\d+(?:\.\d+)?)\s*(?:and|\/|-|to)\s*(\d+(?:\.\d+)?)\b/i,
  );
  if (rsiPairMatch?.[1] && rsiPairMatch[2]) {
    const a = Number(rsiPairMatch[1]);
    const b = Number(rsiPairMatch[2]);
    if (a < b) {
      rsiEntry = clamp(a, 5, 80);
      rsiExit = clamp(b, 20, 95);
    }
  } else {
    const rsiEntryMatch = prompt.match(
      /\brsi(?:\(\d+\))?\s*(?:falls?\s+below|drops?\s+below|below|under|<|<=)\s*(\d+(?:\.\d+)?)/i,
    );
    if (rsiEntryMatch?.[1]) {
      rsiEntry = clamp(Number(rsiEntryMatch[1]), 5, 80);
    }
    const rsiExitMatch = prompt.match(
      /\b(?:sell|exit|rsi(?:\(\d+\))?)\s*(?:when\s+rsi\s*)?(?:rises?\s+above|goes?\s+above|above|over|>|>=)\s*(\d+(?:\.\d+)?)/i,
    );
    if (rsiExitMatch?.[1]) {
      rsiExit = clamp(Number(rsiExitMatch[1]), 20, 95);
    }
  }

  // RSI period: "RSI(14)" or "14-period RSI"
  const rsiPeriodParen = prompt.match(/\brsi\s*\(\s*(\d+)\s*\)/i);
  const rsiPeriodPrefix = prompt.match(/\b(\d+)[\s-]*period\s+rsi\b/i);
  if (rsiPeriodParen?.[1]) {
    rsiPeriod = clamp(Math.round(Number(rsiPeriodParen[1])), 2, 200);
  } else if (rsiPeriodPrefix?.[1]) {
    rsiPeriod = clamp(Math.round(Number(rsiPeriodPrefix[1])), 2, 200);
  }

  // EMA period for pullback: "EMA 50", "EMA(50)", "50 EMA"
  const emaPeriodMatch =
    prompt.match(/\bema\s*\(?\s*(\d+)\s*\)?/i) ??
    prompt.match(/\b(\d+)[\s-]*ema\b/i);
  if (emaPeriodMatch?.[1] && archetype === "ema_pullback") {
    emaPeriod = clamp(Math.round(Number(emaPeriodMatch[1])), 5, 500);
  }

  // Crossover fast / slow periods: "9/21", "10 and 30", "fast 9 slow 21"
  if (archetype === "cross") {
    const fastSlowSlash = prompt.match(
      /\b(?:ema|sma|ma)?\s*(\d+)\s*(?:\/|and|over|above)\s*(\d+)\b/i,
    );
    const fastExplicit = prompt.match(/\bfast\s*(?:ma|ema|sma)?\s*(\d+)\b/i);
    const slowExplicit = prompt.match(/\bslow\s*(?:ma|ema|sma)?\s*(\d+)\b/i);
    if (fastExplicit?.[1]) {
      fastMaPeriod = clamp(Math.round(Number(fastExplicit[1])), 2, 200);
    }
    if (slowExplicit?.[1]) {
      slowMaPeriod = clamp(Math.round(Number(slowExplicit[1])), 3, 500);
    }
    if (!fastExplicit && !slowExplicit && fastSlowSlash?.[1] && fastSlowSlash[2]) {
      const a = Math.round(Number(fastSlowSlash[1]));
      const b = Math.round(Number(fastSlowSlash[2]));
      if (a >= 2 && b > a && b <= 500) {
        fastMaPeriod = a;
        slowMaPeriod = b;
      }
    }
    if (slowMaPeriod <= fastMaPeriod) {
      slowMaPeriod = Math.min(500, fastMaPeriod + 10);
    }
  }

  // Dip % and lookback
  const dipPctMatch =
    prompt.match(/(\d+(?:\.\d+)?)\s*%\s*(?:dip|drawdown|drop|pullback)\b/i) ??
    prompt.match(/\b(?:dip|drop|drawdown)\s*(?:of|by|>=?)?\s*(\d+(?:\.\d+)?)\s*%/i);
  if (dipPctMatch?.[1]) {
    dipPct = clamp(Number(dipPctMatch[1]), 0.5, 80);
  }
  const dipLookbackMatch = prompt.match(
    /\b(?:lookback|over|last)\s*(\d+)\s*(?:bars?|candles?|periods?)\b/i,
  );
  if (dipLookbackMatch?.[1]) {
    dipLookback = clamp(Math.round(Number(dipLookbackMatch[1])), 2, 200);
  }

  const name = slugify(`${baseSymbol}-${archetypeSlug(archetype)}`);
  const title = archetypeTitle({ archetype, baseSymbol, quoteSymbol, maType });

  const draft: StrategySpec = {
    archetype,
    name,
    title,
    directions: "",
    baseSymbol,
    quoteSymbol,
    pair,
    orb,
    interval,
    orderUsd,
    stopLossPct,
    takeProfitPct,
    maxHoldHours,
    rsiPeriod,
    rsiEntry,
    rsiExit,
    emaPeriod,
    fastMaPeriod,
    slowMaPeriod,
    maType,
    dipPct,
    dipLookback,
  };
  draft.directions = buildDirections(draft);

  return StrategySpecSchema.parse(draft);
}

/**
 * Deterministically compile a `StrategySpec` into a 100% genuine, valid
 * `agentix: 2` strategy JSON document that passes `composer_check` with zero
 * refusals and `venue_and_harness` Door protection.
 */
export function buildAgentixStrategy(spec: StrategySpec): AgentixStrategyFile {
  const valid = StrategySpecSchema.parse(spec);
  const maFn = valid.maType;

  const inputs: Record<string, AgentixInputSpec> = {
    pair: {
      schema: { type: "assets", mode: "spot" },
      by: "fixed",
      default: valid.pair,
    },
    order_usd: {
      schema: { type: "number", minimum: 10, maximum: 1_000_000 },
      by: "deploy",
      default: valid.orderUsd,
    },
    stop_loss_pct: {
      schema: { type: "number", minimum: 0.5, maximum: 80 },
      by: "deploy",
      default: valid.stopLossPct,
    },
    take_profit_pct: {
      schema: { type: "number", minimum: 1, maximum: 500 },
      by: "deploy",
      default: valid.takeProfitPct,
    },
    max_hold_ms: {
      schema: { type: "integer", minimum: 3_600_000, maximum: 2_592_000_000 },
      by: "deploy",
      default: Math.round(valid.maxHoldHours * 3_600_000),
    },
  };

  let entryTitle = "";
  let entryCond = "";
  let exitTitle = "";
  let exitCond = "";

  switch (valid.archetype) {
    case "rsi": {
      inputs.rsi_period = {
        schema: { type: "integer", minimum: 2, maximum: 200 },
        by: "deploy",
        default: valid.rsiPeriod,
      };
      inputs.rsi_entry = {
        schema: { type: "number", minimum: 5, maximum: 80 },
        by: "deploy",
        default: valid.rsiEntry,
      };
      inputs.rsi_exit = {
        schema: { type: "number", minimum: 20, maximum: 95 },
        by: "deploy",
        default: valid.rsiExit,
      };
      entryTitle = `RSI(${valid.rsiPeriod}) oversold below ${valid.rsiEntry}`;
      entryCond =
        "indicators.rsi({'real': bars.body.map(b, b.close), 'time_period': rsi_period})[0] < rsi_entry";
      exitTitle = `Take profit, RSI > ${valid.rsiExit}, or max hold`;
      exitCond =
        "bars.body[0].close >= target_price || indicators.rsi({'real': bars.body.map(b, b.close), 'time_period': rsi_period})[0] > rsi_exit || (sys.now - entry.at) >= max_hold_ms";
      break;
    }
    case "ema_pullback": {
      inputs.ema_period = {
        schema: { type: "integer", minimum: 5, maximum: 500 },
        by: "deploy",
        default: valid.emaPeriod,
      };
      inputs.rsi_period = {
        schema: { type: "integer", minimum: 2, maximum: 200 },
        by: "deploy",
        default: valid.rsiPeriod,
      };
      inputs.rsi_entry = {
        schema: { type: "number", minimum: 5, maximum: 80 },
        by: "deploy",
        default: valid.rsiEntry,
      };
      entryTitle = `${valid.interval} pullback above EMA(${valid.emaPeriod}) with RSI < ${valid.rsiEntry}`;
      entryCond =
        "bars.body[0].close > indicators.ema({'real': bars.body.map(b, b.close), 'time_period': ema_period})[0] && indicators.rsi({'real': bars.body.map(b, b.close), 'time_period': rsi_period})[0] < rsi_entry";
      exitTitle = "Take profit target or max hold";
      exitCond =
        "bars.body[0].close >= target_price || (sys.now - entry.at) >= max_hold_ms";
      break;
    }
    case "cross": {
      inputs.fast_period = {
        schema: { type: "integer", minimum: 2, maximum: 200 },
        by: "deploy",
        default: valid.fastMaPeriod,
      };
      inputs.slow_period = {
        schema: { type: "integer", minimum: 3, maximum: 500 },
        by: "deploy",
        default: valid.slowMaPeriod,
      };
      entryTitle = `${maFn.toUpperCase()}(${valid.fastMaPeriod}) crosses above ${maFn.toUpperCase()}(${valid.slowMaPeriod})`;
      entryCond = `indicators.${maFn}({'real': bars.body.map(b, b.close), 'time_period': fast_period})[0] > indicators.${maFn}({'real': bars.body.map(b, b.close), 'time_period': slow_period})[0] && indicators.${maFn}({'real': bars.body.map(b, b.close), 'time_period': fast_period})[1] <= indicators.${maFn}({'real': bars.body.map(b, b.close), 'time_period': slow_period})[1]`;
      exitTitle = `Take profit, ${maFn.toUpperCase()} death cross, or max hold`;
      exitCond = `bars.body[0].close >= target_price || indicators.${maFn}({'real': bars.body.map(b, b.close), 'time_period': fast_period})[0] < indicators.${maFn}({'real': bars.body.map(b, b.close), 'time_period': slow_period})[0] || (sys.now - entry.at) >= max_hold_ms`;
      break;
    }
    case "dip": {
      inputs.dip_pct = {
        schema: { type: "number", minimum: 0.5, maximum: 80 },
        by: "deploy",
        default: valid.dipPct,
      };
      inputs.dip_lookback = {
        schema: { type: "integer", minimum: 2, maximum: 200 },
        by: "deploy",
        default: valid.dipLookback,
      };
      entryTitle = `${valid.dipPct}% dip below ${valid.dipLookback}-bar high`;
      entryCond =
        "bars.body[0].close <= indicators.max({'real': bars.body.map(b, b.high), 'time_period': dip_lookback})[0] * (1.0 - dip_pct / 100.0)";
      exitTitle = "Recovery take profit or max hold";
      exitCond =
        "bars.body[0].close >= target_price || (sys.now - entry.at) >= max_hold_ms";
      break;
    }
  }

  return {
    agentix: 2,
    name: slugify(valid.name),
    directions: valid.directions || buildDirections(valid),
    explore: { every: valid.interval },
    uses: {
      main: { orb: valid.orb },
      indicators: { thread: "indicators" },
    },
    inputs,
    rooms: {
      bars: {
        from: "main",
        room: `market.{assets}.bar.${valid.interval}`,
        assets: ["pair"],
        last: Math.max(100, valid.rsiPeriod + 1, valid.emaPeriod, valid.slowMaPeriod + 1, valid.dipLookback),
        wake: "each",
      },
    },
    tree: {
      id: "root",
      kind: "line",
      title: valid.title,
      children: [
        {
          id: "entry_signal",
          kind: "wait",
          title: entryTitle,
          if: entryCond,
        },
        {
          id: "entry_buy",
          kind: "call",
          title: `Buy ${valid.baseSymbol}`,
          tags: ["entry"],
          tool: "main.trade",
          deadline: "30s",
          retries: 3,
          input: {
            spot: {
              assets: { cel: "pair" },
              side: "buy",
              type: "market",
              quote_qty: { cel: "order_usd" },
            },
          },
          as: "entry",
        },
        {
          id: "manage_position",
          kind: "line",
          title: "Manage position",
          children: [
            {
              id: "risk_levels",
              kind: "let",
              title: "Compute stop and target levels",
              values: {
                stop_price: "entry.price * (1.0 - stop_loss_pct / 100.0)",
                target_price: "entry.price * (1.0 + take_profit_pct / 100.0)",
              },
            },
            {
              id: "place_stop",
              kind: "call",
              title: "Place venue stop loss",
              tags: ["stop"],
              tool: "main.trade",
              deadline: "30s",
              retries: 3,
              input: {
                spot: {
                  assets: { cel: "pair" },
                  side: "sell",
                  type: "stop_loss",
                  qty: { cel: "entry.qty" },
                  trigger_price: { cel: "stop_price" },
                },
              },
              as: "stop_ord",
            },
            {
              id: "exit_race",
              kind: "race",
              title: "Protection & exits",
              children: [
                {
                  id: "stop_filled",
                  kind: "wait",
                  title: "Venue stop filled",
                  if: "stop_ord.state == 'filled'",
                },
                {
                  id: "take_profit_or_exit",
                  kind: "wait",
                  title: exitTitle,
                  if: exitCond,
                },
              ],
            },
            {
              id: "exit_cleanup",
              kind: "if",
              title: "Cleanup & close if stop unfilled",
              if: "stop_ord.state != 'filled'",
              then: [
                {
                  id: "cancel_stop",
                  kind: "call",
                  title: "Cancel venue stop",
                  tool: "main.cancel",
                  try: true,
                  input: {
                    handle: { cel: "stop_ord.handle" },
                  },
                },
                {
                  id: "close_pos",
                  kind: "call",
                  title: `Close ${valid.baseSymbol} position`,
                  tags: ["exit"],
                  tool: "main.close",
                  deadline: "30s",
                  retries: 3,
                  input: {
                    spot: {
                      assets: { cel: "pair" },
                      fraction: 1.0,
                    },
                  },
                },
              ],
            },
          ],
        },
      ],
    },
  };
}
