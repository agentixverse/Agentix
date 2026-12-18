/**
 * Pure Studio replay helpers:
 * - preflightStrategyReplay: structured pre-backtest validation
 * - hashReplayBars: fast deterministic digest of a bar series
 * - buildReplayReportKey: canonical hash pinning every input that affects replay output
 * - buildArbitrarySweepCandidates: general-purpose numeric parameter sweeper for any agentix: 2 strategy
 */
import { createHash } from "node:crypto";
import { canonicalHash, clockMs } from "@agentix/kernel";
import { assetsSubject, type AssetList } from "@agentix/modes";
import type { Bar } from "../bars";
import { resolveRoomPattern } from "../lanes";

export type PreflightIssue = {
  code: string;
  message: string;
  path?: string;
};

export type ReplayPreflightResult = {
  ok: boolean;
  errors: PreflightIssue[];
  warnings: PreflightIssue[];
};

export type ReplayPreflightInput = {
  strategy: unknown;
  interval?: string;
  supportedIntervals?: readonly string[];
  bars?: readonly Bar[];
  barCount?: number;
  expectedMinBars?: number;
  suppliedRooms?: ReadonlySet<string> | readonly string[];
  assets?: AssetList;
};

type GenericNode = {
  id?: unknown;
  kind?: unknown;
  tool?: unknown;
  input?: unknown;
  children?: unknown;
  then?: unknown;
  else?: unknown;
};

type GenericRoom = {
  from?: unknown;
  room?: unknown;
  in_test?: unknown;
};

type GenericUse = {
  orb?: unknown;
  thread?: unknown;
  in_test?: unknown;
};

type GenericInputSchema = {
  type?: unknown;
  minimum?: unknown;
  maximum?: unknown;
  exclusiveMinimum?: unknown;
  exclusiveMaximum?: unknown;
  min?: unknown;
  max?: unknown;
  step?: unknown;
  multipleOf?: unknown;
};

type GenericInputDef = {
  schema?: GenericInputSchema;
  by?: unknown;
  default?: unknown;
  min?: unknown;
  max?: unknown;
  step?: unknown;
};

type GenericStrategy = {
  agentix?: unknown;
  name?: unknown;
  explore?: unknown;
  uses?: Record<string, GenericUse>;
  inputs?: Record<string, GenericInputDef>;
  rooms?: Record<string, GenericRoom>;
  tree?: GenericNode;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Structured preflight check before executing a Studio backtest.
 * Validates strategy non-emptiness, trade/entry steps, explore cadence format,
 * bar interval validity, historical bar sufficiency, and unsupplied rooms without `in_test`.
 */
export function preflightStrategyReplay(input: ReplayPreflightInput): ReplayPreflightResult {
  const errors: PreflightIssue[] = [];
  const warnings: PreflightIssue[] = [];

  if (!isRecord(input.strategy)) {
    errors.push({ code: "empty_strategy", message: "Strategy must be a non-empty JSON object.", path: "$" });
    return { ok: false, errors, warnings };
  }

  const doc = input.strategy as GenericStrategy;

  // 0. Strategy version check (P2-4)
  if (doc.agentix !== 2) {
    errors.push({
      code: "invalid_version",
      message: `Strategy must declare "agentix": 2 (got ${String(doc.agentix)}).`,
      path: "$.agentix",
    });
  }

  const declaredUses = new Set<string>(isRecord(doc.uses) ? Object.keys(doc.uses) : []);

  // 1. Non-empty tree & valid trade/entry steps
  if (!isRecord(doc.tree) || typeof doc.tree.kind !== "string" || typeof doc.tree.id !== "string" || !doc.tree.id.trim()) {
    errors.push({ code: "empty_strategy", message: "Strategy tree is missing or invalid.", path: "$.tree" });
  } else {
    const groupKinds = new Set(["line", "all", "race"]);
    if (groupKinds.has(doc.tree.kind) && (!Array.isArray(doc.tree.children) || doc.tree.children.length === 0)) {
      errors.push({ code: "empty_tree", message: `Root "${doc.tree.kind}" block has no child steps.`, path: "$.tree.children" });
    }

    let tradeStepCount = 0;
    let nodeCount = 0;
    const walk = (node: unknown, path: string) => {
      if (!isRecord(node)) return;
      nodeCount += 1;
      const n = node as GenericNode;
      if (n.kind === "call") {
        if (typeof n.tool !== "string" || !n.tool.trim()) {
          errors.push({ code: "invalid_trade_step", message: `Call step at ${path} is missing a tool name.`, path });
        } else {
          const dot = n.tool.indexOf(".");
          if (dot > 0) {
            const alias = n.tool.slice(0, dot);
            if (alias !== "sys" && !declaredUses.has(alias)) {
              errors.push({
                code: "unknown_tool_alias",
                message: `Call step "${String(n.id ?? path)}" references unknown uses alias "${alias}" in tool "${n.tool}".`,
                path: `${path}.tool`,
              });
            }
          }
          if (n.tool.endsWith(".trade")) {
            tradeStepCount += 1;
            if (n.input !== undefined && !isRecord(n.input)) {
              errors.push({ code: "invalid_trade_step", message: `Trade step "${String(n.id ?? path)}" has a non-object input.`, path: `${path}.input` });
            }
          }
        }
      }
      if (Array.isArray(n.children)) {
        for (let i = 0; i < n.children.length; i++) walk(n.children[i], `${path}.children[${i}]`);
      }
      if (Array.isArray(n.then)) {
        for (let i = 0; i < n.then.length; i++) walk(n.then[i], `${path}.then[${i}]`);
      }
      if (Array.isArray(n.else)) {
        for (let i = 0; i < n.else.length; i++) walk(n.else[i], `${path}.else[${i}]`);
      }
    };
    walk(doc.tree, "$.tree");

    if (nodeCount > 0 && tradeStepCount === 0) {
      errors.push({
        code: "no_trade_steps",
        message: "Strategy tree contains no trade/entry call steps (*.trade) to backtest.",
        path: "$.tree",
      });
    }
  }

  // 2. Explore cadence format
  if (doc.explore !== undefined && doc.explore !== null) {
    if (doc.explore === "once") {
      // valid
    } else if (isRecord(doc.explore) && typeof doc.explore.every === "string") {
      const everyMs = clockMs(doc.explore.every);
      if (everyMs === null || everyMs <= 0) {
        errors.push({
          code: "invalid_explore",
          message: `Invalid explore.every duration "${doc.explore.every}". Expected a positive duration like "15m", "4h", or "1d".`,
          path: "$.explore.every",
        });
      }
    } else {
      errors.push({
        code: "invalid_explore",
        message: `Invalid explore setting. Expected "once" or { every: "<duration>" }.`,
        path: "$.explore",
      });
    }
  }

  // 3. Interval validity (explicit input.interval + any bar rooms in strategy.rooms)
  const supported = input.supportedIntervals ? new Set(input.supportedIntervals) : null;
  const checkInterval = (iv: string, path: string) => {
    const ms = clockMs(iv);
    if (ms === null || ms <= 0) {
      errors.push({ code: "invalid_interval", message: `Invalid bar interval "${iv}".`, path });
      return;
    }
    if (supported && supported.size > 0 && !supported.has(iv)) {
      errors.push({
        code: "unsupported_interval",
        message: `Interval "${iv}" is not supported (supported: ${[...supported].join(", ")}).`,
        path,
      });
    }
  };

  if (input.interval !== undefined) {
    checkInterval(input.interval, "$.interval");
  }

  // 4. Rooms: bar intervals + unsupported rooms without in_test
  const usesForRooms: Record<string, { orb?: string; thread?: string }> = {};
  if (isRecord(doc.uses)) {
    for (const [k, u] of Object.entries(doc.uses)) {
      if (!isRecord(u)) continue;
      usesForRooms[k] = {
        ...(typeof u.orb === "string" ? { orb: u.orb } : {}),
        ...(typeof u.thread === "string" ? { thread: u.thread } : {}),
      };
    }
  }

  const suppliedSet =
    input.suppliedRooms !== undefined
      ? input.suppliedRooms instanceof Set
        ? input.suppliedRooms
        : new Set(input.suppliedRooms)
      : null;
  const subj = input.assets ? assetsSubject(input.assets) : null;

  if (isRecord(doc.rooms)) {
    for (const [role, r] of Object.entries(doc.rooms)) {
      if (!isRecord(r) || typeof r.room !== "string") continue;
      const expanded = typeof r.from === "string" ? resolveRoomPattern(r.room, r.from, usesForRooms) : r.room;
      const barMatch = /^market\.([^.]+)\.(.+)\.bar\.([^.]+)$/.exec(expanded);
      if (barMatch?.[3]) {
        checkInterval(barMatch[3], `$.rooms.${role}.room`);
      }
      if (suppliedSet && (expanded.startsWith("market.") || expanded.startsWith("data."))) {
        const resolved = subj ? expanded.replaceAll("{assets}", subj) : expanded;
        if (!suppliedSet.has(resolved)) {
          if (r.in_test !== "pass" && r.in_test !== "block") {
            errors.push({
              code: "unsupported_room",
              message: `Room "${role}" (${resolved}) has no replay data and does not declare in_test ("pass" or "block").`,
              path: `$.rooms.${role}`,
            });
          } else {
            warnings.push({
              code: "room_in_test_override",
              message: `Room "${role}" has no replay data and will run with in_test: "${String(r.in_test)}".`,
              path: `$.rooms.${role}`,
            });
          }
        }
      }
    }
  }

  // 5. Bar count / partial history warning
  const barCount = input.bars !== undefined ? input.bars.length : input.barCount;
  const minBars = input.expectedMinBars ?? 20;
  if (barCount !== undefined) {
    if (barCount <= 0) {
      errors.push({ code: "missing_bars", message: "No historical bars available for replay.", path: "$.bars" });
    } else if (barCount < minBars) {
      warnings.push({
        code: "partial_history",
        message: `Only ${barCount} bars available (recommended >= ${minBars}); backtest metrics may be noisy.`,
        path: "$.bars",
      });
    }
  }
  if (input.bars && input.bars.length > 0 && input.bars.some((b) => b[5] === null || b[5] === undefined)) {
    warnings.push({
      code: "missing_volume",
      message: "Some bars have no volume; volume-share caps will not restrict fills on those bars.",
      path: "$.bars",
    });
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Compute a fast, deterministic SHA-256 digest of a historical bar series
 * covering bar count, range, and every OHLCV tuple.
 */
export function hashReplayBars(bars: readonly Bar[]): string {
  const h = createHash("sha256");
  const first = bars[0];
  const last = bars[bars.length - 1];
  h.update(`bars:v1:${bars.length}:${first?.[0] ?? "none"}:${last?.[0] ?? "none"}:${first?.[4] ?? "none"}:${last?.[4] ?? "none"}|`);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    h.update(`${b[0]},${b[1]},${b[2]},${b[3]},${b[4]},${b[5] ?? ""};`);
  }
  return h.digest("hex");
}

export type ReplayReportKeyInput = {
  sectorId: number | string;
  strategy: unknown;
  days: number;
  capitalUsdc: number;
  feeBps: number;
  slippageBps: number;
  delayMs: number;
  volumeShareBps: number;
  poolAddress?: string | null;
  datasetHash: string;
  sweepSpec?: { paramKey: string; values: readonly number[] } | Record<string, readonly number[]> | null;
};

/**
 * Deterministic canonical hash key pinning every input that affects replay output.
 */
export function buildReplayReportKey(input: ReplayReportKeyInput): string {
  return canonicalHash({
    v: 2,
    sectorId: input.sectorId,
    strategy: input.strategy,
    days: Number(input.days),
    capitalUsdc: Number(input.capitalUsdc),
    feeBps: Number(input.feeBps),
    slippageBps: Number(input.slippageBps),
    delayMs: Number(input.delayMs),
    volumeShareBps: Number(input.volumeShareBps),
    poolAddress: input.poolAddress?.trim() || null,
    datasetHash: input.datasetHash,
    sweepSpec: input.sweepSpec ?? null,
  });
}

export type SweepOverride = {
  paramKey: string;
  values: readonly number[];
};

export type SweepCandidates = {
  paramKey: string;
  values: number[];
  currentValue: number | null;
  isInteger: boolean;
  min?: number;
  max?: number;
  step?: number;
};

const NON_SWEEPABLE_KEYS = new Set([
  "pair",
  "assets",
  "order_usd",
  "qty",
  "size_usd",
  "notional_usd",
  "amount",
  "max_hold_ms",
  "cooldown_ms",
]);

function isNumericInputDef(def: GenericInputDef): boolean {
  const schemaType = def.schema?.type;
  if (schemaType === "number" || schemaType === "integer") return true;
  if (schemaType === undefined && isFiniteNumber(def.default)) return true;
  return false;
}

function isIntegerInputDef(def: GenericInputDef): boolean {
  return def.schema?.type === "integer";
}

type ExtractedBounds = {
  min?: number;
  max?: number;
  exclusiveMin?: number;
  exclusiveMax?: number;
  step?: number;
  multipleOf?: number;
};

function extractBounds(def: GenericInputDef): ExtractedBounds {
  const s = def.schema;
  const min = isFiniteNumber(s?.minimum) ? s.minimum : isFiniteNumber(s?.min) ? s.min : isFiniteNumber(def.min) ? def.min : undefined;
  const max = isFiniteNumber(s?.maximum) ? s.maximum : isFiniteNumber(s?.max) ? s.max : isFiniteNumber(def.max) ? def.max : undefined;
  const exclusiveMin = isFiniteNumber(s?.exclusiveMinimum) ? s.exclusiveMinimum : undefined;
  const exclusiveMax = isFiniteNumber(s?.exclusiveMaximum) ? s.exclusiveMaximum : undefined;
  const rawMultipleOf = isFiniteNumber(s?.multipleOf) ? s.multipleOf : undefined;
  const multipleOf = rawMultipleOf !== undefined && rawMultipleOf > 0 ? rawMultipleOf : undefined;
  const rawStep = isFiniteNumber(s?.step) ? s.step : isFiniteNumber(def.step) ? def.step : undefined;
  const step = rawStep !== undefined && rawStep > 0 ? rawStep : undefined;
  return {
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(exclusiveMin !== undefined ? { exclusiveMin } : {}),
    ...(exclusiveMax !== undefined ? { exclusiveMax } : {}),
    ...(step !== undefined ? { step } : {}),
    ...(multipleOf !== undefined ? { multipleOf } : {}),
  };
}

function satisfiesBounds(v: number, bounds: ExtractedBounds): boolean {
  if (!Number.isFinite(v)) return false;
  if (bounds.min !== undefined && v < bounds.min - 1e-12) return false;
  if (bounds.max !== undefined && v > bounds.max + 1e-12) return false;
  if (bounds.exclusiveMin !== undefined && v <= bounds.exclusiveMin + 1e-12) return false;
  if (bounds.exclusiveMax !== undefined && v >= bounds.exclusiveMax - 1e-12) return false;
  return true;
}

function normalizeCandidate(val: number, bounds: ExtractedBounds, isInt: boolean): number | null {
  let out = val;
  if (bounds.min !== undefined && out < bounds.min) out = bounds.min;
  if (bounds.max !== undefined && out > bounds.max) out = bounds.max;
  if (bounds.exclusiveMin !== undefined && out <= bounds.exclusiveMin) return null;
  if (bounds.exclusiveMax !== undefined && out >= bounds.exclusiveMax) return null;

  if (bounds.multipleOf !== undefined) {
    // JSON Schema multipleOf is anchored at 0; round inward if clamping against bounds.
    const m = bounds.multipleOf;
    let k = Math.round(out / m);
    out = k * m;
    if (bounds.min !== undefined && out < bounds.min - 1e-12) {
      k = Math.ceil(bounds.min / m - 1e-12);
      out = k * m;
    }
    if (bounds.exclusiveMin !== undefined && out <= bounds.exclusiveMin + 1e-12) {
      k = Math.floor(bounds.exclusiveMin / m + 1e-12) + 1;
      out = k * m;
    }
    if (bounds.max !== undefined && out > bounds.max + 1e-12) {
      k = Math.floor(bounds.max / m + 1e-12);
      out = k * m;
    }
    if (bounds.exclusiveMax !== undefined && out >= bounds.exclusiveMax - 1e-12) {
      k = Math.ceil(bounds.exclusiveMax / m - 1e-12) - 1;
      out = k * m;
    }
  } else if (bounds.step !== undefined) {
    const anchor = bounds.min ?? 0;
    out = anchor + Math.round((out - anchor) / bounds.step) * bounds.step;
    if (bounds.min !== undefined && out < bounds.min) out = bounds.min;
    if (bounds.max !== undefined && out > bounds.max) out = bounds.max;
  }

  if (isInt) {
    out = Math.round(out);
    if (bounds.multipleOf === undefined) {
      if (bounds.min !== undefined && out < bounds.min) out = Math.ceil(bounds.min);
      if (bounds.max !== undefined && out > bounds.max) out = Math.floor(bounds.max);
      if (bounds.exclusiveMin !== undefined && out <= bounds.exclusiveMin) out = Math.floor(bounds.exclusiveMin) + 1;
      if (bounds.exclusiveMax !== undefined && out >= bounds.exclusiveMax) out = Math.ceil(bounds.exclusiveMax) - 1;
    }
  }

  const rounded = Number(out.toFixed(6));
  if (!satisfiesBounds(rounded, bounds)) return null;
  return rounded;
}

function dedupeSorted(nums: number[]): number[] {
  return [...new Set(nums)].sort((a, b) => a - b);
}

/**
 * Dynamically build parameter sweep candidates for ANY arbitrary `agentix: 2` strategy.
 * - With `override`: validates `paramKey` is a numeric input in `strategy.inputs`, clamps/snaps
 *   values to declared `min`/`max`/`step`, includes the current default, and returns sorted unique values.
 * - Without `override`: inspects `strategy.inputs` dynamically (excluding non-sweepable sizing/identifier
 *   keys unless no other numeric input exists) and produces up to 5 bounded candidates around `default`.
 */
export function buildArbitrarySweepCandidates(strategy: unknown, override?: SweepOverride | null): SweepCandidates | null {
  if (!isRecord(strategy)) return null;
  const doc = strategy as GenericStrategy;
  const inputs = isRecord(doc.inputs) ? doc.inputs : {};

  if (override && typeof override.paramKey === "string" && override.paramKey.trim().length > 0) {
    const key = override.paramKey.trim();
    const def = inputs[key];
    if (!isRecord(def) || !isNumericInputDef(def as GenericInputDef)) {
      throw new Error(`Sweep override paramKey "${key}" does not exist or is not a numeric input in strategy.inputs.`);
    }
    const typedDef = def as GenericInputDef;
    const finiteValues = (override.values ?? []).filter((v) => isFiniteNumber(v));
    if (finiteValues.length === 0) {
      throw new Error(`Sweep override for "${key}" must provide at least one finite numeric value.`);
    }
    const bounds = extractBounds(typedDef);
    const isInt = isIntegerInputDef(typedDef);
    const currentValue = isFiniteNumber(typedDef.default) ? normalizeCandidate(typedDef.default, bounds, isInt) : null;
    const normalized = finiteValues
      .map((v) => normalizeCandidate(v, bounds, isInt))
      .filter((v): v is number => v !== null);
    if (currentValue !== null) normalized.push(currentValue);
    return {
      paramKey: key,
      values: dedupeSorted(normalized),
      currentValue,
      isInteger: isInt,
      ...(bounds.min !== undefined ? { min: bounds.min } : {}),
      ...(bounds.max !== undefined ? { max: bounds.max } : {}),
      ...(bounds.step !== undefined ? { step: bounds.step } : bounds.multipleOf !== undefined ? { step: bounds.multipleOf } : {}),
    };
  }

  const numericEntries: [string, GenericInputDef][] = [];
  for (const [key, rawDef] of Object.entries(inputs)) {
    if (!isRecord(rawDef)) continue;
    const def = rawDef as GenericInputDef;
    if (isNumericInputDef(def)) numericEntries.push([key, def]);
  }
  if (numericEntries.length === 0) return null;

  const preferred = numericEntries.filter(([key]) => !NON_SWEEPABLE_KEYS.has(key));
  const pool = preferred.length > 0 ? preferred : numericEntries;

  // Prefer inputs that declare explicit bounds or step, then those with a finite default
  const scored = pool.map(([key, def], idx) => {
    const b = extractBounds(def);
    let score = 0;
    if (b.min !== undefined || b.max !== undefined || b.exclusiveMin !== undefined || b.exclusiveMax !== undefined) score += 2;
    if (b.step !== undefined || b.multipleOf !== undefined) score += 1;
    if (isFiniteNumber(def.default)) score += 2;
    return { key, def, score, idx };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const chosen = scored[0]!;
  const bounds = extractBounds(chosen.def);
  const isInt = isIntegerInputDef(chosen.def);
  const effectiveMin = bounds.min ?? bounds.exclusiveMin;
  const effectiveMax = bounds.max ?? bounds.exclusiveMax;
  const effectiveStep = bounds.multipleOf ?? bounds.step;

  const rawBase = isFiniteNumber(chosen.def.default)
    ? chosen.def.default
    : effectiveMin !== undefined && effectiveMax !== undefined
      ? (effectiveMin + effectiveMax) / 2
      : effectiveMin !== undefined
        ? effectiveMin + (effectiveStep ?? 1)
        : 1;
  const base = normalizeCandidate(rawBase, bounds, isInt);
  if (base === null) return null;

  let delta: number;
  if (effectiveMin !== undefined && effectiveMax !== undefined && effectiveMax > effectiveMin) {
    const span = effectiveMax - effectiveMin;
    const natural = Math.abs(base) > 0 ? Math.min(span / 4, Math.abs(base) * 0.25) : span / 4;
    if (effectiveStep !== undefined) {
      delta = Math.max(effectiveStep, Math.round(natural / effectiveStep) * effectiveStep);
    } else if (isInt) {
      delta = Math.max(1, Math.round(natural));
    } else {
      delta = natural > 0 ? natural : span / 4;
    }
  } else if (effectiveStep !== undefined) {
    delta = effectiveStep;
  } else if (isInt) {
    delta = Math.max(1, Math.round(Math.abs(base) * 0.2));
  } else {
    delta = Math.abs(base) > 0 ? Math.abs(base) * 0.2 : 1;
  }

  const candidateSet = new Set<number>([base]);
  const addCandidate = (v: number) => {
    const n = normalizeCandidate(v, bounds, isInt);
    if (n !== null) candidateSet.add(n);
  };
  for (const mult of [-2, -1, 1, 2]) {
    addCandidate(base + mult * delta);
  }
  // If bounds clamped one side, expand on the open side up to 5 distinct values
  for (let mult = 3; candidateSet.size < 5 && mult <= 6; mult++) {
    addCandidate(base + mult * delta);
    if (candidateSet.size >= 5) break;
    addCandidate(base - mult * delta);
  }

  return {
    paramKey: chosen.key,
    values: dedupeSorted([...candidateSet]),
    currentValue: isFiniteNumber(chosen.def.default) ? base : null,
    isInteger: isInt,
    ...(bounds.min !== undefined ? { min: bounds.min } : {}),
    ...(bounds.max !== undefined ? { max: bounds.max } : {}),
    ...(effectiveStep !== undefined ? { step: effectiveStep } : {}),
  };
}
