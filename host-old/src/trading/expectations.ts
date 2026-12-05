// Every order measured against its expectations (composer/expectations, blocks/order 12).
//
// `decided_price` is on every action (rule 1); each measure's range resolves from the block
// over the orb over the sector over the host's defaults (rule 2); five measures are measured
// from the journal and the reports (rule 4). A measurement never refuses nor closes an order
// (rule 5, blocks/order 12). The door's own on_miss settles the standing of the miss.
import { versionFileFor } from "../composer/store";
import { resolveRoomPattern } from "../reflex/lanes";
import type { Database } from "bun:sqlite";
import { row, rows, sqlList } from "@agentix/kernel";
import { ACTION_FINAL, ACTION_SENT_OPEN, DEPLOYMENT_RUNNING } from "../lifecycle/machines";
import { z } from "zod";
import { append, type By } from "./journal";
import { filledOf, quoteSpentOf, tradeOf, isEntry, askedOf, type Action } from "./positions";
import { baseOf } from "../modes";

export const MEASURES = ["slippage_bps", "fill_seconds", "unfilled_pct", "stop_resting_seconds", "bar_late_seconds"] as const;
export type Measure = (typeof MEASURES)[number];
export type OnMiss = "note" | "issue" | "wake";

type RunsWindow = { of: number; drifted: number };
export type ResolvedRange = { normal: number; limit: number; on_miss: OnMiss; runs: RunsWindow };

// The host's defaults (expectations.mdx "The host's defaults").
export const HOST_DEFAULTS: Record<Measure, ResolvedRange> = {
  slippage_bps: { normal: 20, limit: 60, on_miss: "note", runs: { of: 20, drifted: 5 } },
  fill_seconds: { normal: 10, limit: 60, on_miss: "note", runs: { of: 20, drifted: 5 } },
  unfilled_pct: { normal: 0, limit: 50, on_miss: "note", runs: { of: 20, drifted: 5 } },
  stop_resting_seconds: { normal: 5, limit: 15, on_miss: "issue", runs: { of: 20, drifted: 5 } },
  bar_late_seconds: { normal: 5, limit: 60, on_miss: "wake", runs: { of: 20, drifted: 5 } },
};

/** One measure's range as stored in a policy or a block's `expect` (expectation.range). */
export const Range = z
  .object({
    normal: z.number().min(0),
    limit: z.number().min(0),
    on_miss: z.enum(["note", "issue", "wake"]).optional(),
    runs: z
      .object({ of: z.number().int().min(1), drifted: z.number().int().min(1) })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.normal > r.limit) ctx.addIssue({ code: "custom", path: ["normal"], message: `normal ${r.normal} exceeds limit ${r.limit}: a range is refused with normal past its limit` });
  });

/** The expectation table in a policy block: `<measure>: <range>`, or a block's `expect`. */
export const ExpectationTable = z.partialRecord(z.enum(MEASURES), Range);

export type Banded = { outcome: "met" | "drifted" | "missed"; value: number | null };

/** Bands a single value (rules 3 and 4): at most `normal` is met (counted, unwritten); over
 * normal and at most limit has drifted; over limit is missed; a missing value (an order that
 * never filled, a bar that never arrived) is missed at its limit. */
export function band(value: number | null, range: { normal: number; limit: number }): Banded {
  if (value === null) return { outcome: "missed", value: null };
  if (value <= range.normal) return { outcome: "met", value };
  if (value <= range.limit) return { outcome: "drifted", value };
  return { outcome: "missed", value };
}
/** A threshold as an exact integer numerator over a power of ten (decimal string parse). */
function scaled(x: number | string): { num: bigint; places: number } {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(x).trim());
  if (!m) return { num: 0n, places: 0 };
  const sign = m[1] === "-" ? -1n : 1n;
  const digits = m[2]! + (m[3] ?? "");
  let places = (m[3]?.length ?? 0) - Number(m[4] ?? 0);
  let num = BigInt(digits || "0") * sign;
  if (places < 0) { num *= 10n ** BigInt(-places); places = 0; }
  return { num, places };
}

/** Exact banding for integer ratios (unfilled_pct): compare the ratio against the decimal
 * thresholds in integers, so float rounding can't flip an outcome either side of the limit.
 * The journaled `value` stays the approximate float; the outcome is exact. */
/** Exact slippage banding: adverse bps = |avgFills - decided| / decided * 10000 in integers.
 * Fill price strings and the decided price share a common decimal scale; a worse price is a higher one for a trade
 * that meets the ask (`meetsAsk`). Thresholds compared by cross-multiplication; value scale-first. */
function bandSlip(fills: { qty: { amount: string; decimals: number }; price: string; at: number }[], decidedStr: string, meetsAsk: boolean, range: { normal: number; limit: number }): Banded | null {
  if (!fills.length) return null;
  // A non-positive decided price (zero or negative), however small an open decimal points
  // at it, has nothing measurable. scaled() sees the whole decimal, dec() would underflow.
  if (scaled(decidedStr).num <= 0n) return null;
  const dec = scaled(decidedStr);
  const places = Math.max(dec.places, ...fills.map((f) => scaled(f.price).places));
  const factor = (p: number) => 10n ** BigInt(places - p);
  const D = dec.num * factor(dec.places); // decided at common scale
  let A = 0n; // sum of qty * price, common scale
  let T = 0n; // total qty
  for (const f of fills) {
    const p = scaled(f.price);
    const q = BigInt(f.qty.amount);
    A += q * p.num * factor(p.places);
    T += q;
  }
  if (T <= 0n || D <= 0n) return null;
  const adverse = meetsAsk ? A - D * T : D * T - A;
  const absAdverse = adverse < 0n ? -adverse : adverse;
  // Favorable slippage reports 0, never the ( favorable ) magnitude; an extreme adverse
  // ratio saturates at a finite display so the journal can always record it.
  // Round the display UP at the final representable step: exactly-at a threshold stays
  // exact (a real drift just past 20 bps shows > 20, not 20). Minimum 1 when adverse.
  const n = absAdverse * 10000n * 10n ** 12n;
  const adverseScaled = (n % (T * D)) === 0n ? (n / (T * D)) : ((n / (T * D)) + 1n);
  const value = adverse <= 0n ? 0 : adverseScaled > 10n ** 24n ? 1e12 : Number(adverseScaled) / 1e12;
  if (adverse <= 0n) return { outcome: "met", value };
  const lhs = absAdverse * 10000n; // adverse bps * T * D
  const normalSide = scaled(range.normal);
  const limitSide = scaled(range.limit);
  const pmax = Math.max(normalSide.places, limitSide.places, 6);
  const scaleCommon = 10n ** BigInt(pmax);
  const lhsScaled = lhs * scaleCommon;
  const normalCmp = normalSide.num * (scaleCommon / 10n ** BigInt(normalSide.places)) * T * D;
  const limitCmp = limitSide.num * (scaleCommon / 10n ** BigInt(limitSide.places)) * T * D;
  if (lhsScaled <= normalCmp) return { outcome: "met", value };
  if (lhsScaled <= limitCmp) return { outcome: "drifted", value };
  return { outcome: "missed", value };
}

export function bandExact(unfilled: bigint, asked: bigint, range: { normal: number; limit: number }): Banded {
  if (asked <= 0n) return { outcome: "met", value: 0 };
  // An overfill has no unfilled fraction: clamp at zero so reports never go negative.
  const u = unfilled < 0n ? 0n : unfilled;
  // Display value stays bounded at any scale: scale in bigint first (12 significant
  // digits), turn to Number after — Number(asked) alone is Infinity past ~1e308.
  // Ceiling, so a real shortfall never displays as 0.
  const value = (Number((u * 10n ** 12n + asked - 1n) / asked) / 1e12) * 100;
  if (unfilled <= 0n) return { outcome: "met", value };
  const tn = scaled(range.normal);
  const tl = scaled(range.limit);
  const places = Math.max(tn.places, tl.places, 6);
  const scale = 10n ** BigInt(places);
  const lhs = unfilled * 100n * scale; // value% * asked * scale
  const normalSide = tn.num * (scale / 10n ** BigInt(tn.places)) * asked;
  const limitSide = tl.num * (scale / 10n ** BigInt(tl.places)) * asked;
  if (lhs <= normalSide) return { outcome: "met", value };
  if (lhs <= limitSide) return { outcome: "drifted", value };
  return { outcome: "missed", value };
}

/** Parse an `expectations` object (from a policy JSON or a block's stored `expect`), or null. */
export function parseExpectations(obj: unknown): z.infer<typeof ExpectationTable> | null {
  if (typeof obj === "string") {
    try { obj = JSON.parse(obj); } catch { return null; }
  }
  if (obj === null || obj === undefined) return null;
  const parsed = ExpectationTable.safeParse(obj);
  return parsed.success ? parsed.data : null;
}

/** Resolution (rule 2): the block's own `expect` wins over everything below for that block,
 * the orb's over the sector's, and both over the host defaults. Missing fields fall through. */
export function rangeFor(
  d: Database,
  opts: { sector_id: number; orb_id: number | null | undefined; blockExpect: unknown; measure: Measure },
): ResolvedRange {
  const measure = opts.measure;
  const base = HOST_DEFAULTS[measure];
  const sectorRow = opts.sector_id ? row(z.object({ policy: z.string().nullable() }), d.query("SELECT policy FROM sectors WHERE id = ?").get(opts.sector_id)) : null;
  const orbRow = opts.orb_id ? row(z.object({ policy: z.string().nullable() }), d.query("SELECT policy FROM orbs WHERE id = ?").get(opts.orb_id)) : null;
  const sector = parseExpectations(JSON.parse(sectorRow?.policy ?? "null")?.expectations);
  const orb = parseExpectations(JSON.parse(orbRow?.policy ?? "null")?.expectations);
  const block = parseExpectations(opts.blockExpect);
  const merged = { ...(sector?.[measure] ?? {}), ...(orb?.[measure] ?? {}), ...(block?.[measure] ?? {}) } as Partial<ResolvedRange>;
  return {
    normal: merged.normal ?? base.normal,
    limit: merged.limit ?? base.limit,
    on_miss: merged.on_miss ?? base.on_miss,
    runs: merged.runs ?? base.runs,
  };
}

/** Rule 9 (save time): a measure only applies to the order types in its table row.
 *  Slippage, fill time and unfilled fraction apply to orders that don't rest (market fills);
 *  resting time applies to stops; bar lateness applies to bars (not an order). */
export const RESTING_TYPES = ["stop_loss", "stop", "stop_loss_limit", "limit", "take_profit", "take_profit_limit", "oco"] as const;
export type RestingType = (typeof RESTING_TYPES)[number];
/** A stop: the orders a trading engine calls stops — stop-market and stop-limit only. Shares the
 * sweep, the rest hook, and the retroactive hook (composer/expectations.4). */
export const STOP_TYPES = ["stop_loss", "stop", "stop_loss_limit", "oco"] as const;
export type StopType = (typeof STOP_TYPES)[number];

export function measureApplies(measure: Measure, orderType: string | undefined, hasAttachedStop = false): boolean {
  if (measure === "bar_late_seconds") return orderType === undefined;
  // stop_resting applies to actual stops AND to an entry carrying an attached stop_loss bracket.
  if (measure === "stop_resting_seconds") return (STOP_TYPES as readonly string[]).includes(orderType ?? "") || hasAttachedStop;
  // the three measures of an order that doesn't rest
  return !(RESTING_TYPES as readonly string[]).includes(orderType ?? "");
}

/** Filter a block's `expect` for measures that don't apply to this order's type (rule 9):
 * a range for a measure that doesn't apply is refused at save time by name. */
export function expectationRefusal(orderType: string, expect_: z.infer<typeof ExpectationTable> | null): string | null {
  if (!expect_) return null;
  for (const measure of MEASURES) {
    if (expect_[measure] && !measureApplies(measure, orderType)) {
      return `expect.${measure} doesn't apply to a ${orderType} order: ${measure} is ${measure === "stop_resting_seconds" ? "only for stops" : "only for orders that don't rest"}`;
    }
  }
  return null;
}

/** A decimal string as a number (one part in 10^13 — plenty for the door's bps arithmetic). */
function dec(s: string): number {
  const m = /^([+-]?\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(s).trim());
  if (!m) return Number(s);
  const digits = m[1]! + (m[2] ?? "");
  const point = m[1]!.length + Number(m[3] ?? 0);
  const int = point >= digits.length ? digits + "0".repeat(point - digits.length) : digits.slice(0, point) || "0";
  const frac = point > 0 && point < digits.length ? digits.slice(point) : "";
  const n = Number(`${int}${frac ? "." + frac : ""}`);
  return point <= 0 ? Number(digits) / 10 ** -point : n;
}

/** The order's fills from the journal (type `fill`, caused by the action). */
export function fillsOf(d: Database, action_id: string): { qty: { amount: string; decimals: number }; price: string; at: number }[] {
  const rows_ = rows(
    z.object({
      qty: z.string().transform((s) => JSON.parse(s) as { amount: string; decimals: number }),
      price: z.string(),
      at: z.number(),
    }),
    d.query("SELECT json_extract(content, '$.qty') AS qty, json_extract(content, '$.price') AS price, at FROM journal WHERE type = 'fill' AND cause = ? ORDER BY seq").all(action_id),
  );
  return rows_.map((r) => ({ qty: r.qty, price: r.price, at: r.at }));
}

/** The average fill price of an action, weighted by fill size, and its fill span. */
export function fillStats(d: Database, action_id: string) {
  const fills = fillsOf(d, action_id);
  let totalQty = 0;
  let weighted = 0;
  let firstAt: number | null = null;
  let lastAt: number | null = null;
  for (const f of fills) {
    const q = Number(f.qty.amount) / 10 ** f.qty.decimals;
    totalQty += q;
    weighted += q * dec(f.price);
    firstAt = firstAt === null ? f.at : Math.min(firstAt, f.at);
    lastAt = lastAt === null ? f.at : Math.max(lastAt, f.at);
  }
  return { fills, totalQty, averagePrice: totalQty > 0 ? weighted / totalQty : null, firstAt, lastAt };
}

export type DayStats = { deployment_id: number; day: string; measures: Partial<Record<Measure, { met: number; drifted: number; missed: number; middle: number | null; worst: number | null }>> };

// The generic write: sample the measurement, journal a drift or a miss (or neither, for a met
// one), fire the miss's on_miss, and slide the runs window (rule 7).
export function recordDriftMiss(
  d: Database,
  ctx: {
    sector_id: number;
    by: By;
    cause: string | null;
    deployment_id: number | null;
    orb_id: number | null;
    mission_id: number | null;
    action_id: string | null;
    block: string;
    measure: Measure;
    value: number | null;
    range: ResolvedRange;
    at: number;
    sample?: boolean;
    banded?: Banded;
  },
): void {
  const value = ctx.value;
  const range = ctx.range;
  const measure = ctx.measure;
  const banded = ctx.banded ?? (value === null ? { outcome: "missed" as const, value: null } : band(value, range));
  // `sample: false` when the same bar was already sampled for this deployment by an earlier
  // mission of it: one bar, one sample per deployment (journal entries stay per-mission).
  if (ctx.sample !== false) recordSample(d, { sector_id: ctx.sector_id, orb_id: ctx.orb_id, deployment_id: ctx.deployment_id, mission_id: ctx.mission_id, action_id: ctx.action_id, measure, outcome: banded.outcome, value: banded.value, at: ctx.at });
  if (banded.outcome === "met") {
    // Even a met measurement counts toward the window: leaving one out would shrink the span.
    if (ctx.sample !== false) checkRuns(d, { ...ctx, value: banded.value });
    return;
  }
  // The drifted entry carries the block, the measure, its value, and the range (the journal schema).
  append(d, {
    sector_id: ctx.sector_id,
    mission_id: ctx.mission_id,
    deployment_id: ctx.deployment_id,
    type: banded.outcome === "drifted" ? "expectation.drifted" : "expectation.missed",
    by: ctx.by,
    cause: ctx.cause,
    at: ctx.at,
    content: {
      block: ctx.block,
      measure,
      value: banded.value,
      normal: range.normal,
      limit: range.limit,
      ...(banded.outcome === "missed" ? { by: "limit" as const, on_miss: range.on_miss } : {}),
    },
  });
  // on_miss "issue" (rules 8): an expectation miss opens an issue so the officer may act on it.
  if (banded.outcome === "missed" && range.on_miss === "issue") {
    const verb = measure === "stop_resting_seconds" ? "took" : "reached";
    openExpectationIssue(d, {
      sector_id: ctx.sector_id,
      orb_id: ctx.orb_id,
      mission_id: ctx.mission_id,
      key: `expectation:${ctx.action_id ?? "action"}:${ctx.measure}`,
      kind: "expectation",
      summary: expectationSummary(
        measure,
        banded.value === null
          ? "had no value"
          : `${verb} ${formatMeasureValue(measure, banded.value)} (limit ${formatMeasureValue(measure, range.limit)})`,
        ctx.block,
      ),
      blocked: null,
      by: ctx.by,
    });
  }
  // A skipped (already-sampled) bar must not move the deployment's runs window at all.
  if (ctx.sample !== false) checkRuns(d, { ...ctx, value: banded.value });
}


/** Rule 7: counting `runs.drifted` drifts among the last `runs.of` measurements of the measure
 * (for this deployment) makes the miss by:"runs" — with the drift count in it; the count starts
 * again from the next measurement. */
export function checkRuns(
  d: Database,
  ctx: { sector_id: number; by: By; cause: string | null; deployment_id: number | null; orb_id: number | null; mission_id: number | null; action_id: string | null; block: string; measure: Measure; value: number | null; range: ResolvedRange; at: number },
): void {
  // The window is this deployment's last `runs.of` unconsumed measurements of the measure
  // (a sector's missions with no deployment don't share a window: window by deployment, and its
  // samples are bucketed under the sector when none: see the report bucket rules).
  // All unconsumed samples, oldest first: the window is the newest `runs.of` of them.
  // Bounded read: only the newest `runs.of` unconsumed rows (never the whole history per sample).
  // With no deployment, the bucket is per orb (an sdk call carries both: orb_id IS the lane).
  const orbFilter = ctx.deployment_id === null ? " AND orb_id IS ?" : "";
  const all = rows(
    z.object({ seq: z.number(), outcome: z.enum(["met", "drifted", "missed"]) }),
    d.query(`SELECT seq, outcome FROM expectation_samples WHERE sector_id = ? AND measure = ? AND deployment_id IS ? AND consumed = 0${orbFilter} ORDER BY seq DESC LIMIT ?`)
      .all(ctx.sector_id, ctx.measure, ctx.deployment_id, ...(ctx.deployment_id === null ? [ctx.orb_id] : []), ctx.range.runs.of),
  ).reverse();
  if (all.length < ctx.range.runs.of) return;
  const taken = all;
  const drifted = taken.filter((w) => w.outcome === "drifted").length;
  if (drifted < ctx.range.runs.drifted) return;
  // The window is full and holds enough drifts: the miss by runs. Every UNCONSUMED sample of
  // this window is consumed (not just the `runs.of` slice): leftover older samples would form a
  // second "5 in 20" miss over the next fresh measurements (rule 7: the count starts again).
  const consumeFilter = ctx.deployment_id === null ? " AND orb_id IS ?" : "";
  d.query(`UPDATE expectation_samples SET consumed = 1 WHERE sector_id = ? AND measure = ? AND deployment_id IS ? AND consumed = 0${consumeFilter}`)
    .run(ctx.sector_id, ctx.measure, ctx.deployment_id, ...(ctx.deployment_id === null ? [ctx.orb_id] : []));
  // The runs miss gets its own audit sample (already consumed, so it can't re-enter a window)
  // so the daily report (rule 11) totals it as a miss.
  recordSample(d, { sector_id: ctx.sector_id, orb_id: ctx.orb_id, deployment_id: ctx.deployment_id, mission_id: ctx.mission_id, action_id: ctx.action_id, measure: ctx.measure, outcome: "missed", value: ctx.value, at: ctx.at, consumed: true });
  append(d, {
    sector_id: ctx.sector_id,
    mission_id: ctx.mission_id,
    deployment_id: ctx.deployment_id,
    type: "expectation.missed",
    by: ctx.by,
    cause: ctx.cause,
    at: ctx.at,
    content: {
      block: ctx.block,
      measure: ctx.measure,
      value: ctx.value,
      normal: ctx.range.normal,
      limit: ctx.range.limit,
      by: "runs" as const,
      drifts: drifted,
      on_miss: ctx.range.on_miss,
    },
  });
  if (ctx.range.on_miss === "issue") {
    openExpectationIssue(d, {
      sector_id: ctx.sector_id,
      orb_id: ctx.orb_id,
      mission_id: ctx.mission_id,
      key: `expectation:${ctx.action_id ?? "action"}:${ctx.measure}`,
      kind: "expectation",
      summary: expectationSummary(ctx.measure, `drifted ${drifted} times in a row`, ctx.block),
      blocked: null,
      by: ctx.by,
    });
  }
}


function recordSample(d: Database, s: { sector_id: number; orb_id?: number | null; deployment_id: number | null; mission_id: number | null; action_id: string | null; measure: Measure; outcome: string; value: number | null; at: number; consumed?: boolean }) {
  d.query("INSERT INTO expectation_samples (sector_id, orb_id, deployment_id, mission_id, action_id, measure, outcome, value, at, consumed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(s.sector_id, s.orb_id ?? null, s.deployment_id, s.mission_id, s.action_id, s.measure, s.outcome, s.value, s.at, s.consumed ? 1 : 0);
}

// ---------- the five measures, taken from the door's point of view ----------

/** Measures 1-3 of an order, taken when the order ends (created → its last fill). */
export function measureOrderEnd(d: Database, action: Action, opts: { block: string; at: number; by: By; deployment_id: number | null }): void {
  if (action.kind !== "trade") return; // only orders are measured, never the cancels and asks about them.
  const decided = action.decided_price ? dec(action.decided_price) : null;
  const trade = tradeOf(action);
  // Resting orders (limit/stop) are measured by their resting time (stop_resting_seconds), not
  // by the market-order measures: slippage/fill/unfilled don't apply to them (rule 9).
  if (!measureApplies("slippage_bps", (trade.ticket as { type?: string }).type)) return;
  const stats = fillStats(d, action.id);
  // 1. slippage_bps — only measurable against a decided price (rule 3).
  if (action.decided_price !== null && stats.averagePrice !== null) {
    const range = rangeFor(d, { sector_id: action.sector_id, orb_id: action.orb_id, blockExpect: action.expect, measure: "slippage_bps" });
    // Exact slippage: adverse difference in integer arithmetic (rule 3).
    const bandedSlip = bandSlip(stats.fills, action.decided_price ?? "", trade.mode.meets(trade.ticket) === "ask", range);
    if (bandedSlip !== null) recordDriftMiss(d, {
      sector_id: action.sector_id, by: opts.by, cause: String(action.id), deployment_id: opts.deployment_id, orb_id: action.orb_id,
      mission_id: action.mission_id, action_id: action.id, block: opts.block,
      measure: "slippage_bps", value: bandedSlip.value, range, at: opts.at, banded: bandedSlip,
    });
  }
  // 2. fill_seconds: no fill at all is not measurable — a miss is swept separately (rule 3).
  // A timeout already sampled for this action is the only fill_seconds sample: the late fill
  // must not double-count in the runs window.
  if (stats.lastAt !== null && !timerAlready(d, action.id, "fill_seconds")) {
    const range = rangeFor(d, { sector_id: action.sector_id, orb_id: action.orb_id, blockExpect: action.expect, measure: "fill_seconds" });
    recordDriftMiss(d, {
      sector_id: action.sector_id, by: opts.by, cause: String(action.id), deployment_id: opts.deployment_id, orb_id: action.orb_id,
      mission_id: action.mission_id, action_id: action.id, block: opts.block,
      measure: "fill_seconds", value: Math.max(0, (stats.lastAt - action.created_at) / 1000), range, at: opts.at,
    });
  }
  // 3. unfilled_pct: what the order asked minus what filled, over what it asked — at the end.
  // A quote_qty (spend) order: asked in the quote coin, filled as quote spent (positions quoteSpentOf, net of quote fees).
  const spend = tradeOf(action).mode.moves(tradeOf(action).ticket);
  const range = rangeFor(d, { sector_id: action.sector_id, orb_id: action.orb_id, blockExpect: action.expect, measure: "unfilled_pct" });
  {
    const exact = bandExact(
      spend.kind === "spend" ? BigInt(spend.spend.amount) - quoteSpentOf(d, action.id) : askedOf(action) - stats.fills.reduce((acc, f) => acc + BigInt(f.qty.amount), 0n),
      spend.kind === "spend" ? BigInt(spend.spend.amount) : askedOf(action),
      range,
    );
    recordDriftMiss(d, {
      sector_id: action.sector_id, by: opts.by, cause: String(action.id), deployment_id: opts.deployment_id, orb_id: action.orb_id,
      mission_id: action.mission_id, action_id: action.id, block: opts.block,
      measure: "unfilled_pct", value: exact.value, range, at: opts.at, banded: exact,
    });
  }
}

/** Whether the action's venue/thread declares native stop-loss order support.
 * Swap-only AMM/DeFi venues (e.g. `order_types: ["market"]`) cannot rest a venue stop,
 * so `stop_resting_seconds` expectations do not apply to them. */
export function venueSupportsStopLoss(d: Database, threadId: number | null | undefined): boolean {
  if (!threadId) return true;
  const r = row(
    z.object({ manifest: z.string() }),
    d.query("SELECT r.manifest FROM instances i JOIN thread_registry r ON r.hash = i.release_hash WHERE i.id = ?").get(threadId),
  );
  if (!r) return true;
  try {
    const manifest = JSON.parse(r.manifest) as { capabilities?: { trade?: Record<string, { order_types?: string[] }> } };
    const trade = manifest?.capabilities?.trade;
    if (!trade || typeof trade !== "object") return true;
    const modes = Object.values(trade);
    if (modes.length === 0) return true;
    return modes.some((m) => Array.isArray(m?.order_types) && m.order_types.some((t) => (STOP_TYPES as readonly string[]).includes(t)));
  } catch {
    return true;
  }
}

/**
 * Start timestamp for `stop_resting_seconds` (placement latency until the stop rests on the venue):
 * - First stop on a `trade_id` (or attached stop bracket): measured from the entry's first fill.
 * - Replacement stop (e.g. trailing-stop cancel-replace when a prior stop on the same `trade_id`
 *   already rested or was canceled): measured as the unprotected replacement gap from the prior
 *   cancel's `created_at` (falling back to the replacement stop's own `created_at`).
 */
function stopPlacementStartAt(
  d: Database,
  stop: { id: string; trade_id: string; created_at: number },
  entryId: string,
  entryFirstFillAt: number,
): number {
  if (stop.id === entryId) return entryFirstFillAt;
  const siblings = rows(
    z.object({ id: z.string(), trade: z.string().nullable(), resting_at: z.number().nullable(), created_at: z.number() }),
    d.query("SELECT id, trade, resting_at, created_at FROM actions WHERE trade_id = ? AND kind = 'trade' AND id != ? AND id != ? AND created_at <= ? ORDER BY created_at DESC").all(stop.trade_id, stop.id, entryId, stop.created_at),
  );
  const priorStops = siblings.filter(
    (s) =>
      (STOP_TYPES as readonly string[]).includes(sStopType(s)) &&
      (s.resting_at !== null || !!d.query("SELECT 1 FROM actions WHERE kind = 'cancel' AND target_id = ? LIMIT 1").get(s.id)),
  );
  if (priorStops.length === 0) return entryFirstFillAt;
  const priorIds = priorStops.map((s) => s.id);
  const placeholders = priorIds.map(() => "?").join(", ");
  const priorCancel = row(
    z.object({ created_at: z.number() }),
    d.query(`SELECT created_at FROM actions WHERE kind = 'cancel' AND target_id IN (${placeholders}) AND created_at <= ? ORDER BY created_at DESC LIMIT 1`).get(...priorIds, stop.created_at),
  );
  return priorCancel ? priorCancel.created_at : stop.created_at;
}

/** Measure 4 for one stop's resting: entry's first fill (or prior cancel for a replacement stop) → the stop rested. */
export function measureStopResting(
  d: Database,
  stop: Action,
  entry: Action,
  opts: { block: string; at: number; by: By; deployment_id: number | null },
): void {
  // Gate on venue capability: swap-only venues without native stop_loss cannot rest a venue stop.
  if (!venueSupportsStopLoss(d, stop.thread_id || entry.thread_id)) return;
  // One stop, one measurement: the retroactive hook and the rest-time hook must not both sample it.
  if (d.query("SELECT 1 FROM expectation_samples WHERE action_id = ? AND measure = 'stop_resting_seconds' LIMIT 1").get(stop.id)) return;
  const fills = fillsOf(d, entry.id);
  if (!fills.length) return;
  const firstAt = Math.min(...fills.map((f) => f.at));
  const startAt = stopPlacementStartAt(d, stop, entry.id, firstAt);
  const restedAt = stop.resting_at ?? null;
  const value = Math.max(0, (restedAt ?? opts.at) - startAt) / 1000;
  const range = rangeFor(d, { sector_id: stop.sector_id, orb_id: stop.orb_id, blockExpect: stop.expect, measure: "stop_resting_seconds" });
  recordDriftMiss(d, {
    sector_id: stop.sector_id, by: opts.by, cause: String(stop.id), deployment_id: opts.deployment_id, orb_id: stop.orb_id,
    mission_id: stop.mission_id, action_id: stop.id, block: opts.block,
    measure: "stop_resting_seconds", value, range, at: opts.at,
  });
}

/**
 * Totalling the day's samples across a `day` boundary (the job of aggregator window/index: aggregator).
 * Returns null until at least one sample exists for the deployment in the day.
 */
export function aggregateDay(d: Database, deployment_id: number, day: string): DayStats | null {
  const start = Date.parse(`${day}T00:00:00Z`);
  const end = start + 86_400_000;
  const rows_ = rows(
    z.object({
      measure: z.enum(MEASURES),
      outcome: z.enum(["met", "drifted", "missed"]),
      value: z.number().nullable(),
    }),
    d.query("SELECT measure, outcome, value FROM expectation_samples WHERE deployment_id = ? AND at >= ? AND at < ? ORDER BY seq").all(deployment_id, start, end),
  );
  if (!rows_.length) return null;
  const measures: DayStats["measures"] = {};
  for (const r of rows_) {
    const m = (measures[r.measure] ??= { met: 0, drifted: 0, missed: 0, middle: null, worst: null });
    m[r.outcome] += 1;
    if (r.value !== null) {
      m.worst = m.worst === null ? r.value : Math.max(m.worst, r.value);
    }
  }
  // middle = median of non-null values
  for (const k of MEASURES) {
    const vals = rows_.filter((r) => r.measure === k && r.value !== null).map((r) => r.value!).sort((a, b) => a - b);
    if (vals.length) {
      const mid = Math.floor(vals.length / 2);
      measures[k]!.middle = vals.length % 2 === 1 ? vals[mid]! : (vals[mid - 1]! + vals[mid]!) / 2;
    }
  }
  return { deployment_id, day, measures };
}

function ctxSector(d: Database, deployment_id: number): number {
  const r = row(z.object({ sector_id: z.number() }), d.query("SELECT sector_id FROM deployments WHERE id = ?").get(deployment_id));
  if (!r) throw new Error(`deployment ${deployment_id} has no sector`);
  return r.sector_id;
}

/** Writes the daily report for a deployment, while it is running or when it stops (rule 11).
 * At most one report per deployment per day, always written (even a quiet day, with zero totals).
 * `at` names the day: the day being written is `dayOf(at)`, and an existing report for it skips the write. */
export function writeExpectationReport(d: Database, deployment_id: number, at: number): void {
  const day = dayOf(at);
  // Never a report dated before the deployment existed.
  const dep = row(z.object({ created_at: z.number().optional() }), d.query("SELECT created_at FROM deployments WHERE id = ?").get(deployment_id));
  if (dep?.created_at !== undefined && dayOf(dep.created_at) > day) return; // compare days, not instants: a 23:00 deployment owes its first (created) day's report at 00:05.
  const already = row(z.object({ content: z.string() }), d.query("SELECT content FROM journal WHERE deployment_id = ? AND type = 'expectation.report' AND json_extract(content, '$.day') = ?").get(deployment_id, day));
  if (already) return;
  const stats = aggregateDay(d, deployment_id, day) ?? { deployment_id, day, measures: {} };
  const sector = ctxSector(d, deployment_id);
  append(d, {
    sector_id: sector,
    mission_id: null,
    deployment_id,
    type: "expectation.report",
    by: DOOR_BY,
    cause: null,
    at,
    content: stats,
  } as Parameters<typeof append>[1]);
}

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The order type of a sibling action row (a stop's ticket type), or "" when it has no trade. */
function sStopType(s: { id: string; trade: string | null }): string {
  try {
    return (tradeOf({ id: s.id, kind: "trade", trade: s.trade === null ? null : JSON.parse(s.trade) } as Action).ticket as { type?: string }).type ?? "";
  } catch { return ""; }
}

/** The entry's `cause` convention for an action miss: by action. */
export const DOOR_BY: By = { kind: "host" };

const MEASURE_NAMES: Record<string, string> = {
  stop_resting_seconds: "Stop-loss placement latency",
  fill_seconds: "Order fill time",
  bar_late_seconds: "Market bar latency",
  slippage_bps: "Order slippage",
  fee_bps: "Order fee",
};

function formatMeasureValue(measure: string, value: number): string {
  if (measure.endsWith("_seconds")) {
    if (value >= 120) return `${Math.round(value / 60)}m`;
    if (value >= 10) return `${Math.round(value)}s`;
    return `${value.toFixed(1)}s`;
  }
  if (measure.endsWith("_bps")) return `${value.toFixed(1)} bps`;
  return String(value);
}

function expectationSummary(measure: string, detail: string, block: string): string {
  const label = MEASURE_NAMES[measure] ?? measure.replace(/_/g, " ");
  return `${label} ${detail} on block ${block}`;
}

/** An issue for a miss with `on_miss: "issue"` (rule 5's expectations.mdx): an `issue.opened`
 * journal entry and an `issues` row, so the officer may act on it. Mirrors the officer's own
 * open helper (reflex/adjustments.ts) for the door; kept here to avoid a cycle. */
export function openExpectationIssue(
  d: Database,
  ctx: { sector_id: number; orb_id: number | null; mission_id: number | null; key: string; kind: string; summary: string; blocked: string | null; by: By },
) {
  if (d.query("SELECT 1 FROM issues WHERE sector_id = ? AND key = ? AND state = 'open' LIMIT 1").get(ctx.sector_id, ctx.key)) return null;
  const made = row(z.object({ id: z.number() }), d.query("INSERT INTO issues (sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, 0, ?) RETURNING id").get(ctx.sector_id, ctx.orb_id, ctx.mission_id, ctx.key, ctx.kind, ctx.summary, ctx.blocked, Date.now()))!;
  append(d, { sector_id: ctx.sector_id, mission_id: ctx.mission_id, type: "issue.opened", by: ctx.by, cause: `issue:${made.id}`, content: { issue_id: made.id, kind: ctx.kind, summary: ctx.summary } });
  return made.id;
}

// ---------- timeouts and the sweep (rules 6 and 11) ----------

/** Seconds with no value are missed at the limit (rule 6): the door's sweep calls this, so an order
 * not filled in time, or a stop not resting in time after its entry filled, is missed at the moment
 * it is past its limit — value null, `by: "limit"`. Each (action, measure) misses at most once. */
export function sweepTimeouts(d: Database, now: number): void {
  // trade actions in flight (not done/failed) whose fill time is past the limit, with no fill yet
  const open = rows(
    z.object({
      id: z.string(),
      sector_id: z.number(),
      orb_id: z.number(),
      mission_id: z.number().nullable(),
      kind: z.string(),
      trade: z.string().nullable(),
      state: z.string(),
      decided_price: z.string().nullable(),
      expect: z.string().nullable(),
      ask_block: z.string().nullable(),
      created_at: z.number(),
      resting_at: z.number().nullable(),
      thread_id: z.number().nullable().optional(),
    }),
    // Open actions never age out. A finished action stays only while some applicable stop is
    // still unmeasured: its own attached bracket, or any STOP_TYPES sibling. A measured sibling
    // releases nothing by itself (several stops may hang on one trade).
    d.query(`SELECT id, sector_id, orb_id, mission_id, thread_id, kind, trade, state, decided_price, expect, ask_block, created_at, resting_at FROM actions WHERE kind = 'trade' AND (state IN ${sqlList(ACTION_SENT_OPEN)} OR (state IN ${sqlList(ACTION_FINAL)} AND EXISTS (SELECT 1 FROM journal WHERE type = 'fill' AND cause = actions.id) AND ((json_extract(trade, '$.spot.stop_loss') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM expectation_samples WHERE action_id = actions.id AND measure = 'stop_resting_seconds')) OR EXISTS (SELECT 1 FROM actions sib WHERE sib.trade_id = actions.id AND sib.kind = 'trade' AND sib.id != actions.id AND json_extract(sib.trade, '$.spot.type') IN ('stop_loss','stop','stop_loss_limit') AND NOT EXISTS (SELECT 1 FROM expectation_samples WHERE action_id = sib.id AND measure = 'stop_resting_seconds')))))`).all(),
  );
  // One action's failure (e.g. its journal rejects a closed mission) must not skip the rest.
  for (const a of open) try {
    if (a.trade === null) continue;
    const trade = tradeOf({ id: a.id, sector_id: a.sector_id, orb_id: a.orb_id, mission_id: a.mission_id, thread_id: 0, kind: "trade", target_id: null, trade: JSON.parse(a.trade), usd: 0, trade_id: a.id, state: "resting", started_by: "door", mismatches: 0, reason: null, created_at: a.created_at, decided_price: a.decided_price, expect: a.expect, ask_block: a.ask_block, resting_at: null } as Action);
    const type = (trade.ticket as { type?: string }).type ?? "";
    const fills = fillsOf(d, a.id);
    const deployment_id = a.mission_id === null ? null : row(z.object({ deployment_id: z.number().nullable() }), d.query("SELECT deployment_id FROM missions WHERE id = ?").get(a.mission_id))?.deployment_id ?? null;
    // fill_seconds by limit (rule 6), for orders that don't rest: not yet fully filled,
    // whether the fill is at zero or partial. Integer compare so a 1-unit remainder counts.
    const filledB = fills.reduce((acc, f) => acc + BigInt(f.qty.amount), 0n);
    const askedOf_ = askedOf({ id: a.id, sector_id: a.sector_id, orb_id: a.orb_id, mission_id: a.mission_id, thread_id: 0, kind: "trade", target_id: null, trade: JSON.parse(a.trade), usd: 0, trade_id: a.id, state: "resting", started_by: "door", mismatches: 0, reason: null, created_at: a.created_at, decided_price: a.decided_price, expect: a.expect, ask_block: a.ask_block, resting_at: null } as Action);
    const mv = trade.mode.moves(trade.ticket);
    const fullyFilled = mv.kind === "spend" ? quoteSpentOf(d, a.id) >= BigInt(mv.spend.amount) : filledB >= askedOf_;
    if ((fills.length === 0 || !fullyFilled) && a.state !== "done" && !(RESTING_TYPES as readonly string[]).includes(type)) {
      const range = rangeFor(d, { sector_id: a.sector_id, orb_id: a.orb_id, blockExpect: a.expect, measure: "fill_seconds" });
      const elapsed = (now - a.created_at) / 1000;
      if (elapsed >= range.limit && !timerAlready(d, a.id, "fill_seconds")) {
        recordTimeoutMiss(d, {
          sector_id: a.sector_id, orb_id: a.orb_id, mission_id: a.mission_id, deployment_id, action_id: a.id, block: a.ask_block ?? "1",
          measure: "fill_seconds", range, at: now,
        });
      }
    }
    // stop_resting: an entry filled and its stop still not resting by the limit
    // A stop action only exists once admitted; the entry's open stops are its own kind='trade',
    // same trade_id, non-entries. An entry's fill time is the fills' first `at`.
    // A stopped entry that's past its fill time with its stop not resting: the entry may be done already;
    // the sweep fires for the action that never rested.
    if (
      isEntry({ id: a.id, sector_id: a.sector_id, orb_id: a.orb_id, mission_id: a.mission_id, thread_id: 0, kind: "trade", target_id: null, trade: JSON.parse(a.trade), usd: 0, trade_id: a.id, state: "resting", started_by: "door", mismatches: 0, reason: null, created_at: a.created_at, decided_price: a.decided_price, expect: a.expect, ask_block: a.ask_block, resting_at: null } as Action) &&
      fills.length > 0
    ) {
      const firstAt = Math.min(...fills.map((f) => f.at));
      const stopsRows = rows(
        z.object({ id: z.string(), thread_id: z.number().nullable().optional(), trade: z.string().nullable(), decided_price: z.string().nullable(), expect: z.string().nullable(), ask_block: z.string().nullable(), resting_at: z.number().nullable(), created_at: z.number() }),
        d.query("SELECT id, thread_id, trade, decided_price, expect, ask_block, resting_at, created_at FROM actions WHERE trade_id = ? AND kind = 'trade' AND id != ?").all(a.id, a.id),
      );
      for (const s of stopsRows) {
        if (s.resting_at !== null) continue;
        if (!venueSupportsStopLoss(d, s.thread_id ?? a.thread_id)) continue;
        // A stop is a RESTING_TYPES trade aimed at the entry's trade_id (and not the entry itself);
        // closes of the entry and other market orders of the same trade are not stops.
        let stopType: string | undefined;
        try { stopType = (tradeOf({ id: s.id, sector_id: a.sector_id, orb_id: a.orb_id, mission_id: a.mission_id, thread_id: 0, kind: "trade", target_id: null, trade: s.trade === null ? null : JSON.parse(s.trade), usd: 0, trade_id: a.id, state: "resting", started_by: "door", mismatches: 0, reason: null, created_at: 0, decided_price: s.decided_price, expect: s.expect, ask_block: s.ask_block, resting_at: null } as Action).ticket as { type?: string }).type; } catch { continue; }
        if (!(STOP_TYPES as readonly string[]).includes(stopType ?? "")) continue;
        const range = rangeFor(d, { sector_id: a.sector_id, orb_id: a.orb_id, blockExpect: s.expect, measure: "stop_resting_seconds" });
        const startAt = stopPlacementStartAt(d, { id: s.id, trade_id: a.id, created_at: s.created_at }, a.id, firstAt);
        const elapsed = (now - startAt) / 1000;
        if (elapsed >= range.limit && !timerAlready(d, s.id, "stop_resting_seconds")) {
          recordTimeoutMiss(d, {
            sector_id: a.sector_id, orb_id: a.orb_id, mission_id: a.mission_id, deployment_id, action_id: s.id, block: s.ask_block ?? a.ask_block ?? "1",
            measure: "stop_resting_seconds", range, at: now,
          });
        }
      }
      // Attached stop: the entry ticket carries a stop_loss bracket, and the venue rests it as part
      // of the entry. A filled entry whose ticket has the bracket but no resting confirmation by
      // the limit misses the same way (keyed to the entry's own action).
      const hasAttachedStop = !!(trade.ticket as { stop_loss?: unknown }).stop_loss;
      // The bracket completes only on the entry’s own resting stamp/sample, never via a sibling stop.
      if (hasAttachedStop && a.resting_at === null && venueSupportsStopLoss(d, a.thread_id) && !timerAlready(d, a.id, "stop_resting_seconds")) {
        const range = rangeFor(d, { sector_id: a.sector_id, orb_id: a.orb_id, blockExpect: a.expect, measure: "stop_resting_seconds" });
        const elapsed = (now - firstAt) / 1000;
        if (elapsed >= range.limit && !timerAlready(d, a.id, "stop_resting_seconds")) {
          recordTimeoutMiss(d, {
            sector_id: a.sector_id, orb_id: a.orb_id, mission_id: a.mission_id, deployment_id, action_id: a.id, block: a.ask_block ?? "1",
            measure: "stop_resting_seconds", range, at: now,
          });
        }
      }
    }
  } catch { /* one action failing must not starve the rest of the sweep */ }
}

/** A timeout miss (rule 6): `value: null`, `by: "limit"`, with the miss's on_miss fired. */
function recordTimeoutMiss(
  d: Database,
  ctx: { sector_id: number; orb_id: number | null; mission_id: number | null; deployment_id: number | null; action_id: string; block: string; measure: Measure; range: ResolvedRange; at: number },
) {
  append(d, {
    sector_id: ctx.sector_id,
    mission_id: ctx.mission_id,
    deployment_id: ctx.deployment_id,
    type: "expectation.missed",
    by: DOOR_BY,
    cause: ctx.action_id,
    at: ctx.at,
    content: {
      block: ctx.block,
      measure: ctx.measure,
      value: null,
      normal: ctx.range.normal,
      limit: ctx.range.limit,
      by: "limit" as const,
      on_miss: ctx.range.on_miss,
    },
  });
  recordSample(d, { sector_id: ctx.sector_id, orb_id: ctx.orb_id, deployment_id: ctx.deployment_id, mission_id: ctx.mission_id, action_id: ctx.action_id, measure: ctx.measure, outcome: "missed", value: null, at: ctx.at });
  if (ctx.range.on_miss === "issue") {
    openExpectationIssue(d, {
      sector_id: ctx.sector_id,
      orb_id: ctx.orb_id,
      mission_id: ctx.mission_id,
      key: `expectation:${ctx.action_id}:${ctx.measure}`,
      kind: "expectation",
      summary: expectationSummary(
        ctx.measure,
        `timed out past ${formatMeasureValue(ctx.measure, ctx.range.limit)} limit`,
        ctx.block,
      ),
      blocked: null,
      by: DOOR_BY,
    });
  }
}

function timerAlready(d: Database, action_id: string, measure: Measure): boolean {
  // Any sample for this action+measure already exists (a measured value or a timeout):
  // the measure has been taken once and must not be taken again.
  return !!d.query("SELECT 1 FROM expectation_samples WHERE action_id = ? AND measure = ? LIMIT 1").get(action_id, measure);
}

/** The daily report sweep (rule 11): the door writes one per running deployment once a day. */
export function sweepDailyReports(d: Database, now: number): void {
  const deployments = rows(
    z.object({ id: z.number(), created_at: z.number() }),
    d.query(`SELECT id, created_at FROM deployments WHERE state IN ${sqlList(DEPLOYMENT_RUNNING)}`).all(),
  );
  for (const dep of deployments) {
    // Never write a report dated before the deployment existed.
    if (dayOf(dep.created_at) > dayOf(now - 86_400_000)) continue; // ---- compares UTC DAYS: an 23:00 deployment owes its created-day report at 00:05.
    writeExpectationReport(d, dep.id, now - 86_400_000);
  }
}

// ---------- bar lateness (measure 5, rooms "A room of bars") ----------

/** A room pattern and a concrete room agree word for word, a `{…}` in either matching any one
 * word (rooms "Naming"; mirrors the composer's `fits_pattern`). */
function roomFits(pattern: string, room: string): boolean {
  const p = pattern.split(".");
  const r = room.split(".");
  return p.length === r.length && p.every((w, i) => w === r[i] || w.startsWith("{") || r[i]!.startsWith("{"));
}

/** The orb with an open exposure in this mission, if any (bar lateness is scoped to that orb). */
function orbsOfMission(d: Database, mission_id: number): number | null {
  const orb = row(z.object({ orb_id: z.number().nullable() }), d.query("SELECT orb_id FROM actions WHERE mission_id = ? AND kind = 'trade' ORDER BY created_at DESC LIMIT 1").get(mission_id));
  return orb?.orb_id ?? null;
}

/** The rooms a connection actually subscribes to: the room pattern with `{assets}` replaced by the
 * connection's own asset lists (each list joined '-'), mirroring the composer (`connection.rs`).
 * A connection with no assets list subscribes to the pattern itself. */
const escWord = (a: string) => a.replace(/%/g, "%25").replace(/-/g, "%2D").replace(/\./g, "%2E").replace(/\*/g, "%2A");
function expandedRooms(room: string, assets: unknown): string[] {
  if (!room.includes("{assets}")) return [room];
  if (!Array.isArray(assets)) return [];
  return assets.map((list) => room.replace("{assets}", Array.isArray(list)
    ? (list as unknown[]).map((w) => Array.isArray(w) ? (w as unknown[]).map((x) => escWord(String(x))).join("+") : escWord(String(w))).join("-")
    : escWord(String(list))));
}

const BarLateDoc = z.looseObject({
  uses: z.record(z.string(), z.looseObject({ orb: z.string().optional(), thread: z.string().optional() })).optional(),
  inputs: z.record(z.string(), z.looseObject({ default: z.unknown().optional() })).optional(),
  rooms: z.record(z.string(), z.looseObject({ from: z.string(), room: z.string(), assets: z.array(z.unknown()).optional() })).optional(),
});

function resolveRoomAssets(rawAssets: unknown[] | undefined, inputs: Record<string, { default?: unknown }>): unknown[] {
  if (!rawAssets) return [];
  return rawAssets.map((entry) => {
    if (typeof entry === "string" && inputs[entry]?.default !== undefined) {
      return inputs[entry]!.default;
    }
    return entry;
  });
}
// Bars are audited on publish; a room re-publishing an already-audited bar would count it twice.
const seenBars = new Set<string>();
export function measureBarLate(d: Database, ctx: { room: string; intervalMs: number; barClose: number; sent: number }): void {
  const key = `${ctx.room}|${ctx.barClose}`;
  if (seenBars.has(key)) return;
  if (seenBars.size > 5000) seenBars.clear(); // the set outlives nothing: a restart may recount one bar.
  seenBars.add(key);
  const late = Math.max(0, (ctx.sent - ctx.barClose) / 1000);
  const missions = rows(
    z.object({ id: z.number(), sector_id: z.number(), deployment_id: z.number().nullable(), version_id: z.number().nullable() }),
    d.query("SELECT id, sector_id, deployment_id, version_id FROM missions WHERE state != 'closed'").all(),
  );
  let attributed = false;
  const sampledDeployments = new Set<string>();
  for (const m of missions) {
    if (m.version_id === null) continue;
    const file = versionFileFor(d, m.deployment_id, m.version_id);
    if (!file) continue;
    const parsed = BarLateDoc.safeParse(JSON.parse(file));
    if (!parsed.success) continue;
    const uses = parsed.data.uses ?? {};
    const inputs = parsed.data.inputs ?? {};
    const reads = Object.values(parsed.data.rooms ?? {}).some((v) => {
      const fullRoom = resolveRoomPattern(v.room, v.from, uses);
      const resolvedAssets = resolveRoomAssets(v.assets, inputs);
      return expandedRooms(fullRoom, resolvedAssets).some((r) => r === ctx.room || roomFits(r, ctx.room));
    });
    if (!reads) continue;
    attributed = true;
    const orb_id = orbsOfMission(d, m.id);
    const range = rangeFor(d, { sector_id: m.sector_id, orb_id, blockExpect: null, measure: "bar_late_seconds" });
    const depKey = m.deployment_id !== null ? String(m.deployment_id) : `orb:${orb_id ?? "null"}`; // deployed: one sample per deployment; null-deployment: per orb.
    const sampleOnce = !sampledDeployments.has(depKey);
    sampledDeployments.add(depKey);
    recordDriftMiss(d, {
      sector_id: m.sector_id, by: DOOR_BY, cause: null, deployment_id: m.deployment_id, orb_id,
      mission_id: m.id, action_id: null, block: "bar",
      measure: "bar_late_seconds", value: late, range, at: ctx.sent, sample: sampleOnce,
    });
  }
  if (!attributed) {
    // No mission reads this bar tonight: nothing to attribute the sample to (rule 3: only where
    // it can be measured) — never guess a sector or scope for it.
    return;
  }
}
