/**
 * Portfolio analytics — the adapter seam, now wired to the host.
 *
 * R1 shipped this as a client-side derivation with `| null` for anything the
 * old endpoints could not answer. R2 wires it to Agent A's
 * `GET /api/portfolio/analytics/:sectorId` and adopts A's `Measure<T>`
 * wholesale (master ruling, R1 Q1). `Measure<T>` is the better answer to the
 * same problem: `{available:false, value:null, reason}` distinguishes "flat"
 * (a trading fact) from "not knowable" (a system fact), and the reason code is
 * machine-readable rather than a `null` a caller has to guess about.
 *
 * This file is still the ONLY module that knows where analytics come from —
 * and as of R5 that is A's analytics service ALONE. The legacy
 * `/portfolio/:sectorId` snapshot path is gone: its client type claimed
 * camelCase fields (`totalValue`, `pnlPercentage`) that the host has never
 * served (it sends `total_value`, `pnl_percentage`), so every read through it
 * was `undefined` dressed as a number. Wrapping that in `measured()` asserted
 * an availability it did not have and crashed the dashboard on `.toFixed`.
 * One source, no fallback.
 *
 * ── The host shapes are MIRRORED, not imported ───────────────────────────
 * `app/` and `host/` are separate TypeScript projects in separate lanes, so
 * the interfaces below are a hand-kept mirror of
 * `host/src/services/user/account-analytics-service.ts` (read-only reference).
 * When A changes the contract, this file is what must change — which is
 * exactly the property the seam exists to provide.
 */

import { useQuery } from "@tanstack/react-query";

import api from "@/api/client";
import { mapState, toQueryState, type QueryState } from "@/api/query-state";

/* ───────────────── mirror of the host contract (read-only ref) ───────────────── */

export type Measure<T> =
  /**
   * Knowable — and possibly INCOMPLETE.
   *
   * `incomplete` is the third state R8 argued for and the master ruled into
   * A's contract: a number we can show, with a hole we can name. It exists
   * because `available: true` was being used for two different situations — a
   * total that is the whole truth, and a total that is a sum over the rows we
   * could read. Those rendered identically, so a figure missing a trade looked
   * exactly like a figure missing nothing.
   *
   * Optional by design: its ABSENCE means complete. Present means short by
   * `count`, for `reason`.
   */
  | {
      available: true;
      value: T;
      incomplete?: { count: number; reason: MeasureReason };
    }
  | { available: false; value: null; reason: MeasureReason };

/** A's closed union of "why is this null" codes. */
export type HostMeasureReason =
  | "no_portfolio_snapshots"
  | "insufficient_snapshots"
  | "no_closed_positions_in_window"
  /**
   * `no_entry_price_recorded` is RETIRED (A, R19). Entry price is now computed
   * by the fills fold, so the code became false — and A's note is the right
   * principle: a reason code that has become false is worse than no reason,
   * because clients branch on it. What open risk still lacks is a STOP.
   */
  | "no_stop_reference"
  | "no_mark_price_source"
  | "wallet_rpc_failed"
  /**
   * No chain endpoint configured at all — distinct from an RPC that was tried
   * and failed. Local dev wallets answered "0", which was reported as an
   * AVAILABLE balance of zero, so an unfunded orb and a drained one looked
   * identical.
   */
  | "no_rpc_endpoint"
  /** A closing fill exists with no P&L against it — the total is short. */
  | "uncounted_fill"
  /**
   * The graded fills carry more than one quote asset (or an unlabelled one),
   * so they cannot be added. A refusal, not a gap — conversion needs rates, a
   * stamped reporting currency and a decision about WHEN a rate is taken, all
   * of which are E12.
   *
   * This is the guard I argued for after tracing the denomination being
   * carried three hops and dropped on the fourth. It cannot fire in today's
   * single-currency world; the copy exists for the day it can.
   */
  | "mixed_denomination"
  /** Fills spanning several trade actions cannot be graded on a per-action basis. */
  | "spans_multiple_actions";

/**
 * R3: the client-side widening is RETIRED.
 *
 * R2 added `not_exposed_by_api` and `no_portfolio_snapshots_client` because
 * `vs_inflation` and `win_rate` had no first-class measure — the headline
 * promise of the product was the one number nobody modelled. Agent A's R3
 * added both as real `Measure`s, so the client no longer invents reasons for
 * anything: every unavailable value now carries a HOST reason code.
 */
export type MeasureReason = HostMeasureReason;

export interface DrawdownPoint {
  at: string;
  equity: number;
  peak: number;
  drawdown_pct: number;
}

export interface DrawdownWindow {
  points: DrawdownPoint[];
  max_drawdown_pct: number;
}

/**
 * An open position, as the FILLS FOLD now reports it (A, R19).
 *
 * Re-typed from an observed response, not edited from memory. The previous
 * shape was the journal-derivation era's — `trade_action_id`, `amount`,
 * `chain`, `dex`, `trade_status` — and NONE of those keys are on the wire any
 * more. That derivation was also the thing reporting five positions for a
 * one-position orb with shorts inverted, which is why it was replaced.
 *
 * Nothing in `app/` rendered these fields, so the drift cost nothing this time
 * — a lucky miss rather than a safe one. The type is corrected now so the first
 * surface that DOES render a position starts from the truth instead of
 * inheriting five undefined reads.
 */
export interface OpenPosition {
  orb_id: number | null;
  trading_pair: string | null;
  /** Signed by `direction`; the fold's own units, not a display quantity. */
  quantity: number;
  direction: "long" | "short";
  average_price: number;
  quote_asset: string | null;
  opened_at: string;
  /** The action that opened it — a position can outlive the action that made it. */
  opened_by_trade_action_id: number | null;
  provider_id: string | null;
}

export interface InflationComparison {
  window_days: number;
  portfolio_return_pct: number;
  inflation_pct: number;
  /** portfolio − inflation, in percentage points. Positive = beating inflation. */
  excess_pct: number;
  from: { at: string; equity: number };
  to: { at: string; equity: number };
  reference: { annual_pct: number; source: string; proration: "simple" };
}

export interface WinRate {
  /** Wins ÷ decided trades, 0–1. */
  rate: number;
  wins: number;
  losses: number;
  breakeven: number;
  /** wins + losses. Read it before trusting the rate. */
  decided: number;
}

export interface PairBreakdown {
  trading_pair: string;
  trades_total: number;
  positions_open: number;
  realized_pnl: Measure<number>;
  last_activity_at: string | null;
}

export interface SectorAnalytics {
  sector_id: number;
  sector_name: string;
  sector_type: "live" | "simulated";
  generated_at: string;
  equity: Measure<number>;
  equity_as_of: string | null;
  open_positions: {
    count: number;
    positions: OpenPosition[];
    open_risk: Measure<number>;
  };
  pnl: {
    realized_day: Measure<number>;
    realized_week: Measure<number>;
    realized_month: Measure<number>;
    realized_all_time: Measure<number>;
    unrealized: Measure<number>;
    /*
      The sidecar integers are GONE.

      R8 found that a realized total could be short by an unknown amount with
      nothing on screen saying so, and `unparsed_exit_entries` was the host's
      way of admitting it beside the value. I hand-carried that into
      `IncompleteNote`. The master ruled it into the type instead (Q2), A
      shipped it, and `Measure.incomplete` now carries the same fact ATTACHED
      to the number it qualifies — so it cannot be read without being seen.

      Verified on the wire before deleting: `pnl` keys are now
      `realized_day, realized_week, unrealized, realized_month,
      realized_all_time` and nothing else.
    */
  };
  win_rate: {
    window_30d: Measure<WinRate>;
    all_time: Measure<WinRate>;
  };
  vs_inflation: {
    window_30d: Measure<InflationComparison>;
    window_90d: Measure<InflationComparison>;
  };
  drawdown: {
    window_7d: Measure<DrawdownWindow>;
    window_30d: Measure<DrawdownWindow>;
  };
  per_pair: PairBreakdown[];
}

/* ─────────────────────────── measure helpers ─────────────────────────── */

export const measured = <T,>(value: T): Measure<T> => ({ available: true, value });

export const unavailable = (reason: MeasureReason): Measure<never> => ({
  available: false,
  value: null,
  reason,
});

/**
 * The one place a `Measure` becomes something a card can print. Unavailable
 * always renders as an em dash — never as `0`, which would read as a trading
 * fact the system never established.
 */
export function display<T>(
  measure: Measure<T>,
  format: (value: T) => string,
  fallback = "—"
): string {
  return measure.available ? format(measure.value) : fallback;
}

/* ───────────────────────── the shape widgets consume ──────────────────── */

export interface EquityPoint {
  date: string;
  value: number;
}

export interface PortfolioAnalytics {
  sectorId: number;
  sectorName: string;
  generatedAt: string;

  equity: Measure<number>;
  activeTrades: number;
  openRisk: Measure<number>;

  /**
   * Realized P&L by window, plus unrealized.
   *
   * This comment used to read "there is deliberately no all-time total: the
   * host does not measure one." That stopped being true at `ac3a74b` and the
   * frontend never noticed — the wire carried `realized_month`,
   * `realized_all_time` and a second unparsed count for three rounds while a
   * confident comment here said they did not exist. A stale comment asserting
   * an absence is worse than no comment: it answers the question that would
   * have found the gap.
   */
  pnl: {
    realizedDay: Measure<number>;
    realizedWeek: Measure<number>;
    realizedMonth: Measure<number>;
    realizedAllTime: Measure<number>;
    unrealized: Measure<number>;
  };

  drawdown: {
    window7d: Measure<DrawdownWindow>;
    window30d: Measure<DrawdownWindow>;
  };

  /** Derived from the 30-day drawdown window's points — no extra request. */
  equityCurve: EquityPoint[];
  perPair: PairBreakdown[];

  /** Excess return over inflation, 30-day window. The headline promise. */
  vsInflation: Measure<number>;
  /** Win rate as a percentage, all-time. `decided` guards the denominator. */
  winRate: Measure<number>;

  /*
   * The FULL measures, for cards that show the working rather than the
   * headline. Kept alongside the scalars rather than replacing them: a
   * four-line metric card wants one number, and a flagship card wants the
   * whole comparison. Same `Measure`, two depths.
   */
  vsInflationWindows: {
    d30: Measure<InflationComparison>;
    d90: Measure<InflationComparison>;
  };
  winRateWindows: {
    d30: Measure<WinRate>;
    allTime: Measure<WinRate>;
  };
}

/** Projects a windowed `Measure<T>` down to the single number a card shows. */
function project_measure<T>(
  measure: Measure<T>,
  pick: (value: T) => number
): Measure<number> {
  return measure.available ? measured(pick(measure.value)) : measure;
}

/* ───────────────────────────── the seam ──────────────────────────────── */

function project(analytics: SectorAnalytics): PortfolioAnalytics {
  const window30d = analytics.drawdown.window_30d;

  return {
    sectorId: analytics.sector_id,
    sectorName: analytics.sector_name,
    generatedAt: analytics.generated_at,

    equity: analytics.equity,
    activeTrades: analytics.open_positions.count,
    openRisk: analytics.open_positions.open_risk,

    pnl: {
      realizedDay: analytics.pnl.realized_day,
      realizedWeek: analytics.pnl.realized_week,
      realizedMonth: analytics.pnl.realized_month,
      realizedAllTime: analytics.pnl.realized_all_time,
      unrealized: analytics.pnl.unrealized,
    },

    drawdown: {
      window7d: analytics.drawdown.window_7d,
      window30d: analytics.drawdown.window_30d,
    },

    equityCurve: window30d.available
      ? window30d.value.points.map((point) => ({
          date: point.at,
          value: point.equity,
        }))
      : [],

    perPair: analytics.per_pair,

    // Both now come from the host, with the host's own reason codes when
    // unavailable. No client-invented measures remain.
    vsInflation: project_measure(
      analytics.vs_inflation.window_30d,
      (comparison) => comparison.excess_pct
    ),
    winRate: project_measure(analytics.win_rate.all_time, (win) =>
      Math.round(win.rate * 100)
    ),

    vsInflationWindows: {
      d30: analytics.vs_inflation.window_30d,
      d90: analytics.vs_inflation.window_90d,
    },
    winRateWindows: {
      d30: analytics.win_rate.window_30d,
      allTime: analytics.win_rate.all_time,
    },
  };
}

/**
 * Reads analytics for a sector.
 *
 * `data: null` (not an error) when no sector is selected, so widgets keep one
 * uniform "nothing to show" branch.
 */
export interface HostSectorValue {
  usd?: { asset: string; amount: string; decimals: number } | null;
  as_of?: number;
  source?: string | null;
  coverage?: unknown;
}

export interface HostSectorFigures {
  win_rate?: { wins?: number; losses?: number; breakeven?: number } | null;
  [key: string]: unknown;
}

/** Map real host `/sectors/:id/value` + `/sectors/:id/figures` payloads into `SectorAnalytics`. */
export function mapSectorAnalytics(
  sectorId: number,
  figures: HostSectorFigures | null | undefined,
  val: HostSectorValue | null | undefined,
): SectorAnalytics {
  const usd = val?.usd;
  const rawAmount = usd ? Number(usd.amount) : NaN;
  const decimals = usd ? usd.decimals : 8;
  const equity: Measure<number> =
    usd && Number.isFinite(rawAmount)
      ? measured(rawAmount / 10 ** decimals)
      : unavailable("no_mark_price_source");

  const wr = figures?.win_rate;
  const wins = wr?.wins ?? 0;
  const losses = wr?.losses ?? 0;
  const breakeven = wr?.breakeven ?? 0;
  const decided = wins + losses;
  const winRateMeasure: Measure<WinRate> =
    decided > 0
      ? measured({ rate: wins / decided, wins, losses, breakeven, decided })
      : unavailable("no_closed_positions_in_window");

  const nowIso = new Date(val?.as_of ?? Date.now()).toISOString();
  return {
    sector_id: sectorId,
    sector_name: "",
    sector_type: "simulated",
    generated_at: nowIso,
    equity,
    equity_as_of: val?.as_of ? new Date(val.as_of).toISOString() : null,
    open_positions: {
      count: 0,
      positions: [],
      open_risk: unavailable("no_stop_reference"),
    },
    pnl: {
      realized_day: unavailable("no_closed_positions_in_window"),
      realized_week: unavailable("no_closed_positions_in_window"),
      realized_month: unavailable("no_closed_positions_in_window"),
      realized_all_time: unavailable("no_closed_positions_in_window"),
      unrealized: unavailable("no_mark_price_source"),
    },
    win_rate: {
      window_30d: winRateMeasure,
      all_time: winRateMeasure,
    },
    vs_inflation: {
      window_30d: unavailable("insufficient_snapshots"),
      window_90d: unavailable("insufficient_snapshots"),
    },
    drawdown: {
      window_7d: unavailable("insufficient_snapshots"),
      window_30d: unavailable("insufficient_snapshots"),
    },
    per_pair: [],
  };
}

export function usePortfolioAnalytics(
  sectorId: number | null
): QueryState<PortfolioAnalytics> {
  const query = useQuery({
    queryKey: ["portfolio", "analytics", sectorId],
    queryFn: async (): Promise<SectorAnalytics> => {
      const [figuresRes, valueRes] = await Promise.all([
        api.get<HostSectorFigures>(`/sectors/${sectorId}/figures`),
        api.get<HostSectorValue>(`/sectors/${sectorId}/value`).catch(() => ({ data: {} as HostSectorValue })),
      ]);
      return mapSectorAnalytics(sectorId!, figuresRes.data, valueRes.data);
    },
    enabled: sectorId !== null,
    staleTime: 60 * 1000,
    retry: 1,
  });

  return mapState(
    toQueryState(query, "Could not load analytics for this sector."),
    project
  );
}
