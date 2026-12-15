import {
  type AgentixInputSpec,
  type AgentixStrategyFile,
  buildAgentixStrategy,
  extractSpecFromStrategy,
} from "./builder";

/**
 * Safe incremental editing of an existing `agentix: 2` strategy.
 *
 * A parameter edit only ever rewrites `inputs[key].default` for the inputs the
 * request names; the tree, protections, rooms, metadata and every other input
 * stay exactly as they were. Anything the planner cannot map to one input with
 * one value (a new rule, a removed protection, a vague "make it safer") is
 * refused with a `StrategyEditError` instead of rebuilding the strategy.
 */

export type StrategyEditErrorCode =
  | "unsupported"
  | "ambiguous"
  | "out_of_range"
  | "refused";

export class StrategyEditError extends Error {
  readonly code: StrategyEditErrorCode;
  readonly details?: unknown;
  constructor(code: StrategyEditErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "StrategyEditError";
    this.code = code;
    this.details = details;
  }
}

export interface InputChange {
  input: string;
  from: unknown;
  to: number;
  label: string;
}

export type EditIntent =
  | { kind: "question" }
  | { kind: "structural"; reason: string }
  | { kind: "params"; changes: Array<{ input: string; value: number }> };

/** The unit an input's value is written in. */
type InputUnit = "ms" | "percent" | "fraction" | "usd" | "qty" | "multiple" | "count" | "rsi";

interface Concept {
  id: string;
  label: string;
  alias: RegExp;
  /** candidate input keys, in priority order */
  keys: string[];
}

const CONCEPTS: Concept[] = [
  {
    id: "max_hold",
    label: "max hold",
    alias: /\b(?:max(?:imum)?[\s-]*hold(?:ing)?(?:\s*(?:time|period|duration))?|hold(?:ing)?\s*(?:time|period|duration)|time[\s-]*out|time\s*limit)\b/i,
    keys: ["max_hold_ms"],
  },
  {
    id: "trail",
    label: "trailing stop",
    alias: /\btrail(?:ing)?(?:[\s-]*stop)?(?:\s*(?:atr|distance))?\b/i,
    keys: ["trail_atr"],
  },
  {
    id: "stop",
    label: "stop loss",
    alias: /\b(?:stop[\s-]*loss|stop(?:\s*risk)?|sl|risk\s*atr)\b/i,
    keys: ["stop_loss_pct", "stop_pct", "risk_atr"],
  },
  {
    id: "take_profit",
    label: "take profit",
    alias: /\b(?:take[\s-]*profit|tp|profit\s*target|target)\b/i,
    keys: ["take_profit_pct", "tp_pct", "tp_r"],
  },
  {
    id: "size",
    label: "order size",
    alias: /\b(?:(?:order|position|trade)\s*size|size|amount|qty|quantity)\b/i,
    keys: ["order_usd", "qty", "base_qty"],
  },
  {
    id: "rsi_period",
    label: "RSI period",
    alias: /\brsi\s*(?:period|length|lookback)\b|\b(?:period|length)\s*(?:of\s*)?(?:the\s*)?rsi\b/i,
    keys: ["rsi_period"],
  },
  {
    id: "rsi_entry",
    label: "RSI entry",
    alias: /\b(?:rsi\s*(?:entry|buy|oversold)(?:\s*(?:level|threshold))?|(?:entry|buy|oversold)\s*rsi(?:\s*(?:level|threshold))?|oversold(?:\s*(?:level|threshold))?)\b/i,
    keys: ["rsi_entry"],
  },
  {
    id: "rsi_exit",
    label: "RSI exit",
    alias: /\b(?:rsi\s*(?:exit|sell|overbought)(?:\s*(?:level|threshold))?|(?:exit|sell|overbought)\s*rsi(?:\s*(?:level|threshold))?|overbought(?:\s*(?:level|threshold))?)\b/i,
    keys: ["rsi_exit"],
  },
  {
    id: "ema_period",
    label: "EMA period",
    alias: /\bema(?:\s*(?:period|length))?\b/i,
    keys: ["ema_period"],
  },
  {
    id: "fast_period",
    label: "fast MA period",
    alias: /\bfast(?:\s*(?:ma|ema|sma))?(?:\s*(?:period|length))?\b/i,
    keys: ["fast_period"],
  },
  {
    id: "slow_period",
    label: "slow MA period",
    alias: /\bslow(?:\s*(?:ma|ema|sma))?(?:\s*(?:period|length))?\b/i,
    keys: ["slow_period"],
  },
  {
    id: "dip_lookback",
    label: "dip lookback",
    alias: /\blook[\s-]*back\b/i,
    keys: ["dip_lookback"],
  },
  {
    id: "dip",
    label: "dip size",
    alias: /\b(?:dip|drawdown|drop)(?:\s*(?:size|threshold|percent(?:age)?))?\b/i,
    keys: ["dip_pct"],
  },
];

const QUESTION_START = /^\s*(?:what|why|how|when|where|which|who|does|do|is|are|was|were|will|would|should|explain|describe|tell me|show me|summari[sz]e)\b/i;
const EDIT_VERB = /\b(?:change|set|make|increase|decrease|raise|lower|reduce|tighten|loosen|widen|narrow|switch|use|update|edit|adjust|move|bump|put|cut|add|remove|delete|drop|replace|extend|shorten)\b/i;
const NUMBER = /\d+(?:\.\d+)?/;

/** Changes that need a new tree, not a new input value. */
const STRUCTURAL: Array<[RegExp, string]> = [
  [/\b(?:time\s*frame|timeframe|interval|hourly|daily)\b|\b(?:1m|5m|15m|1h|4h|1d)\s*(?:bars?|candles?|chart)\b|\b(?:switch|move|change)\s+to\s+(?:1m|5m|15m|1h|4h|1d)\b/i, "changing the bar interval"],
  [/\b(?:switch|change|move)\s+(?:the\s+)?(?:pair|token|asset|coin|market)\b|\bswitch\s+to\s+[A-Z]{2,}\b|\binstead\s+of\b/, "changing the market"],
  [/\b(?:add|remove|delete|disable|enable|replace|without|insert)\b/i, "adding, removing or replacing rules"],
  [/\b(?:crossover|cross\s*over|golden\s*cross|death\s*cross|mean\s*reversion|dip\s*buyer|pullback\s*strategy)\b/i, "switching the strategy type"],
  [/\b(?:sma|simple\s+moving\s+average)\b/i, "changing the moving-average type"],
];

function inputUnit(key: string, spec: AgentixInputSpec): InputUnit {
  const max = spec.schema.maximum;
  if (key.endsWith("_ms")) return "ms";
  if (key.endsWith("_pct") || key === "dip_pct") {
    return typeof max === "number" && max <= 1 ? "fraction" : "percent";
  }
  if (key === "order_usd") return "usd";
  if (key === "qty" || key === "base_qty") return "qty";
  if (key.endsWith("_atr") || key === "tp_r") return "multiple";
  if (key === "rsi_entry" || key === "rsi_exit") return "rsi";
  return "count";
}

function numericInputs(strategy: AgentixStrategyFile): Record<string, AgentixInputSpec> {
  const out: Record<string, AgentixInputSpec> = {};
  for (const [key, spec] of Object.entries(strategy.inputs ?? {})) {
    const t = spec.schema.type;
    if (t === "number" || t === "integer") out[key] = spec;
  }
  return out;
}

export function isQuestionPrompt(prompt: string): boolean {
  const p = prompt.trim();
  if (!p) return true;
  const asks = p.endsWith("?") || QUESTION_START.test(p);
  if (!asks) return false;
  // "Can you change the stop to 5%?" is an edit phrased as a question.
  if (/^\s*(?:can|could|would|will|please)\b/i.test(p) && EDIT_VERB.test(p) && NUMBER.test(p)) return false;
  return !(EDIT_VERB.test(p) && NUMBER.test(p) && !QUESTION_START.test(p));
}

interface ParsedValue {
  value: number;
  unit: string;
}

function parseValue(text: string): ParsedValue | null {
  const m = text.match(
    /(\$\s*)?(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|percent\b|x\b|×|r\b|atrs?\b|hours?\b|hrs?\b|h\b|days?\b|d\b|minutes?\b|mins?\b|m\b|weeks?\b|w\b|bars?\b|candles?\b|periods?\b|usd[ct]?\b)?/i,
  );
  if (!m?.[2]) return null;
  const value = Number(m[2].replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  const unit = m[1] ? "$" : (m[3] ?? "").toLowerCase();
  return { value, unit };
}

/** Value for this clause: after the last "to"/"=" following the alias, else after the alias, else before it. */
function valueNear(clause: string, start: number, end: number): ParsedValue | null {
  const after = clause.slice(end);
  if (/\bby\b\s*\$?\d/i.test(after) || /\b(?:double|halve|half)\b/i.test(clause)) {
    throw new StrategyEditError("ambiguous", `Relative changes aren't supported yet ("${clause.trim()}"); say the new value instead.`);
  }
  const toIdx = after.search(/\b(?:to|at|=|:|of)\s*[$\-]?\s*\d/i);
  const fromTo = toIdx >= 0 ? after.slice(toIdx).replace(/^\s*(?:to|at|=|:|of)/i, "") : null;
  const lastTo = [...after.matchAll(/\bto\s+(?=[$]?\s*-?\d)/gi)].pop();
  if (lastTo?.index !== undefined) {
    const v = parseValue(after.slice(lastTo.index + lastTo[0].length));
    if (v) return v;
  }
  if (fromTo) {
    const v = parseValue(fromTo);
    if (v) return v;
  }
  const v = parseValue(after);
  if (v) return v;
  const before = clause.slice(0, start);
  const nums = [...before.matchAll(/(\$\s*)?-?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|percent\b|x\b|×|r\b|atrs?\b|hours?\b|hrs?\b|h\b|days?\b|d\b|usd[ct]?\b)?/gi)];
  const last = nums.pop();
  return last ? parseValue(last[0]) : null;
}

function convert(key: string, unitKind: InputUnit, parsed: ParsedValue, label: string, symbol?: string): number {
  const { value, unit } = parsed;
  const bad = (expected: string) =>
    new StrategyEditError(
      "unsupported",
      `This strategy's ${label} (input "${key}") is set in ${expected}; "${value}${unit === "$" ? "" : unit}${unit === "$" ? " USD" : ""}" can't be converted. Give the value in ${expected}.`,
    );
  switch (unitKind) {
    case "ms": {
      const u = unit.replace(/s$/, "");
      if (["hour", "hr", "h"].includes(u)) return Math.round(value * 3_600_000);
      if (["day", "d"].includes(u)) return Math.round(value * 86_400_000);
      if (["minute", "min", "m"].includes(u)) return Math.round(value * 60_000);
      if (["week", "w"].includes(u)) return Math.round(value * 604_800_000);
      throw new StrategyEditError("ambiguous", `Say the ${label} with a unit (minutes, hours, days or weeks), e.g. "36 hours".`);
    }
    case "percent":
      if (unit === "%" || unit === "percent") return value;
      throw bad("percent (e.g. 5%)");
    case "fraction":
      if (unit === "%" || unit === "percent") return Math.round(value * 1e6) / 1e8;
      throw bad("percent (e.g. 5%)");
    case "usd":
      if (unit === "$" || unit.startsWith("usd") || unit === "") return value;
      throw bad("USD (e.g. $500)");
    case "qty":
      if (unit === "" || (symbol && unit === symbol.toLowerCase())) return value;
      throw bad(`units of ${symbol ?? "the base token"} (e.g. 2${symbol ? ` ${symbol}` : ""})`);
    case "multiple":
      if (unit === "" || unit === "x" || unit === "×" || unit === "r" || unit.startsWith("atr")) return value;
      throw bad(key === "tp_r" ? "multiples of the risk, R (e.g. 3R)" : "multiples of ATR (e.g. 1.5 ATR)");
    case "rsi":
      if (unit === "" ) return value;
      throw bad("RSI points (e.g. 30)");
    case "count":
      if (unit === "" || /^(?:bars?|candles?|periods?)$/.test(unit)) return value;
      throw bad("bars (e.g. 20)");
  }
}

function baseSymbolOf(strategy: AgentixStrategyFile): string | undefined {
  const pair = strategy.inputs?.pair?.default;
  if (Array.isArray(pair) && typeof pair[0] === "string") {
    return (pair[0].split(":")[1] ?? pair[0]).toUpperCase();
  }
  return undefined;
}

/** Pick the input a concept maps to on this strategy, honoring the unit the user wrote. */
function pickKey(concept: Concept, inputs: Record<string, AgentixInputSpec>, parsed: ParsedValue | null): string {
  const present = concept.keys.filter((k) => k in inputs);
  if (present.length === 0) {
    const editable = Object.keys(inputs).join(", ") || "none";
    throw new StrategyEditError(
      "unsupported",
      `This strategy has no ${concept.label} parameter to change (its editable inputs are: ${editable}). Changing that would need new rules, which incremental edits don't do.`,
    );
  }
  if (present.length === 1 || !parsed) return present[0]!;
  const u = parsed.unit;
  const wants = (k: string) => {
    const kind = inputUnit(k, inputs[k]!);
    if (u === "%" || u === "percent") return kind === "percent" || kind === "fraction";
    if (u === "$" || u.startsWith("usd")) return kind === "usd";
    if (u.startsWith("atr")) return k.endsWith("_atr");
    if (u === "r" || u === "x" || u === "×") return kind === "multiple";
    return kind !== "usd" && kind !== "percent" && kind !== "fraction";
  };
  return present.find(wants) ?? present[0]!;
}

/**
 * Deterministically turn an edit request into input changes. Never guesses a
 * value: a parameter without a number, a number without a parameter, or two
 * values for one input is refused.
 */
export function planStrategyEdit(prompt: string, strategy: AgentixStrategyFile): EditIntent {
  if (isQuestionPrompt(prompt)) return { kind: "question" };
  // A preservation clause describes constraints, never a second edit.
  prompt = prompt.replace(/\b(?:keep|leave)\b[^.!?]*?\b(?:unchanged|as (?:it is|they are|is)|the same|intact)\b/gi, " ");
  for (const [re, reason] of STRUCTURAL) {
    if (re.test(prompt)) return { kind: "structural", reason };
  }

  const inputs = numericInputs(strategy);
  const symbol = baseSymbolOf(strategy);
  const changes = new Map<string, number>();
  const put = (key: string, value: number) => {
    const prev = changes.get(key);
    if (prev !== undefined && prev !== value) {
      throw new StrategyEditError("ambiguous", `The request gives two values for "${key}" (${prev} and ${value}).`);
    }
    changes.set(key, value);
  };

  let text = ` ${prompt.replace(/\bonly\b/gi, " ")} `;

  // "RSI to 25 and 75" / "RSI 25/75": entry and exit together.
  const rsiPair = text.match(/\brsi\s*(?:levels?|thresholds?|bands?)?\s*(?:to|at|=)?\s*(\d+(?:\.\d+)?)\s*(?:and|\/|-|to)\s*(\d+(?:\.\d+)?)\b/i);
  if (rsiPair?.[1] && rsiPair[2]) {
    const a = Number(rsiPair[1]);
    const b = Number(rsiPair[2]);
    if (!("rsi_entry" in inputs) || !("rsi_exit" in inputs)) {
      throw new StrategyEditError("unsupported", "This strategy has no separate RSI entry and exit levels to change.");
    }
    put("rsi_entry", Math.min(a, b));
    put("rsi_exit", Math.max(a, b));
    text = text.replace(rsiPair[0], " ");
  }
  // "RSI below 28" / "RSI above 72"
  for (const m of text.matchAll(/\brsi(?:\s*\(\s*\d+\s*\))?\s*(?:falls?\s+|drops?\s+|goes?\s+|rises?\s+)?(below|under|<=?|above|over|>=?)\s*(\d+(?:\.\d+)?)/gi)) {
    const key = /below|under|</i.test(m[1]!) ? "rsi_entry" : "rsi_exit";
    if (!(key in inputs)) throw new StrategyEditError("unsupported", `This strategy has no ${key.replace("_", " ")} level to change.`);
    put(key, Number(m[2]));
    text = text.replace(m[0], " ");
  }

  const clauses = text.split(/,(?!\d{3}\b)|;|\band\b|\bthen\b|\balso\b|\bplus\b/i);
  for (const clause of clauses) {
    let rest = clause;
    let matched = false;
    for (const concept of CONCEPTS) {
      const m = rest.match(concept.alias);
      if (m?.index === undefined) continue;
      // "trailing stop" is not the stop loss
      if (concept.id === "stop" && /\btrail/i.test(rest.slice(Math.max(0, m.index - 10), m.index))) continue;
      matched = true;
      const parsed = valueNear(rest, m.index, m.index + m[0].length);
      if (!parsed) {
        throw new StrategyEditError("ambiguous", `Say the new ${concept.label} value ("${clause.trim()}" has no number).`);
      }
      const key = pickKey(concept, inputs, parsed);
      put(key, convert(key, inputUnit(key, inputs[key]!), parsed, concept.label, symbol));
      rest = rest.slice(0, m.index) + " ".repeat(m[0].length) + rest.slice(m.index + m[0].length);
      break;
    }
    if (!matched && NUMBER.test(clause)) {
      throw new StrategyEditError("ambiguous", `Couldn't tell which parameter "${clause.trim()}" changes. Name it, e.g. "set the max hold to 36 hours".`);
    }
  }

  if (changes.size === 0) {
    throw new StrategyEditError(
      "unsupported",
      `Couldn't map "${prompt.trim()}" to a parameter change. Name the parameter and its new value (editable inputs: ${Object.keys(inputs).join(", ") || "none"}).`,
    );
  }
  return { kind: "params", changes: [...changes].map(([input, value]) => ({ input, value })) };
}

/** Refuse values outside the input's schema rather than clamping them. */
export function validateInputValue(strategy: AgentixStrategyFile, key: string, value: number): void {
  const spec = strategy.inputs?.[key];
  if (!spec) throw new StrategyEditError("unsupported", `Strategy "${strategy.name}" has no input "${key}".`);
  const s = spec.schema;
  if (s.type !== "number" && s.type !== "integer") {
    throw new StrategyEditError("unsupported", `Input "${key}" is not a number and can't be edited this way.`);
  }
  if (!Number.isFinite(value)) throw new StrategyEditError("out_of_range", `"${key}" needs a finite number.`);
  if (s.type === "integer" && !Number.isInteger(value)) {
    throw new StrategyEditError("out_of_range", `"${key}" must be a whole number (got ${value}).`);
  }
  const fail = (rule: string) => new StrategyEditError("out_of_range", `${value} is out of range for "${key}" (${rule}).`, { input: key, value });
  if (typeof s.minimum === "number" && value < s.minimum) throw fail(`minimum ${s.minimum}`);
  if (typeof s.maximum === "number" && value > s.maximum) throw fail(`maximum ${s.maximum}`);
  if (typeof s.exclusiveMinimum === "number" && value <= s.exclusiveMinimum) throw fail(`must be above ${s.exclusiveMinimum}`);
  if (typeof s.exclusiveMaximum === "number" && value >= s.exclusiveMaximum) throw fail(`must be below ${s.exclusiveMaximum}`);
}

function labelFor(key: string): string {
  return CONCEPTS.find((c) => c.keys.includes(key))?.label ?? key;
}

/**
 * Apply validated input changes. Only `inputs[key].default` moves; the clone is
 * otherwise byte-identical to the original (same key order, same tree).
 */
export function applyInputChanges(
  strategy: AgentixStrategyFile,
  changes: Array<{ input: string; value: number }>,
): { strategy: AgentixStrategyFile; changes: InputChange[] } {
  const cloned: AgentixStrategyFile = JSON.parse(JSON.stringify(strategy));
  const applied: InputChange[] = [];
  for (const { input, value } of changes) {
    validateInputValue(strategy, input, value);
    const spec = cloned.inputs![input]!;
    if (spec.default !== value) {
      applied.push({ input, from: spec.default, to: value, label: labelFor(input) });
      spec.default = value;
    }
  }
  const num = (k: string) => {
    const v = cloned.inputs?.[k]?.default;
    return typeof v === "number" ? v : undefined;
  };
  const entry = num("rsi_entry");
  const exit = num("rsi_exit");
  if (entry !== undefined && exit !== undefined && entry >= exit) {
    throw new StrategyEditError("out_of_range", `RSI entry (${entry}) must be lower than RSI exit (${exit}).`);
  }
  const fast = num("fast_period");
  const slow = num("slow_period");
  if (fast !== undefined && slow !== undefined && fast >= slow) {
    throw new StrategyEditError("out_of_range", `The fast period (${fast}) must be shorter than the slow period (${slow}).`);
  }
  return { strategy: cloned, changes: applied };
}

/**
 * True when the strategy is exactly what the built-in compiler would produce
 * from its own spec, so a full rebuild loses nothing. Hand-written templates
 * (trailing stops, ATR sizing, custom filters) are never rebuildable.
 */
export function isRebuildableStrategy(strategy: AgentixStrategyFile): boolean {
  try {
    const rebuilt = buildAgentixStrategy(extractSpecFromStrategy(strategy));
    return stableJson(rebuilt) === stableJson(strategy);
  } catch {
    return false;
  }
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

/** Does the request mention this input (by concept alias or by its key)? Guards model output. */
export function promptMentionsInput(prompt: string, key: string): boolean {
  const lower = prompt.toLowerCase();
  if (lower.includes(key.toLowerCase()) || lower.includes(key.replace(/_/g, " ").toLowerCase())) return true;
  if ((key === "rsi_entry" || key === "rsi_exit") && /\brsi\b/i.test(prompt)) return true;
  if (key === "order_usd" && /\$\s*\d/.test(prompt)) return true;
  return CONCEPTS.some((c) => c.keys.includes(key) && c.alias.test(prompt));
}

export function describeEditableInputs(strategy: AgentixStrategyFile): string {
  return Object.entries(numericInputs(strategy))
    .map(([key, spec]) => {
      const unit = inputUnit(key, spec);
      const unitNote =
        unit === "ms" ? "milliseconds" : unit === "fraction" ? "fraction (0.05 = 5%)" : unit === "percent" ? "percent (5 = 5%)" : unit;
      return `${key}: ${JSON.stringify(spec.default)} [${unitNote}] schema=${JSON.stringify(spec.schema)}`;
    })
    .join("\n");
}
