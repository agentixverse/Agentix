/**
 * The analytics widgets — the dashboard earning what Agent A measured.
 *
 * Everything here reads `Measure<T>` through the one adapter and obeys the
 * same rule the metric cards do: **unavailable renders `—`, never `0`.** A
 * zero drawdown and an unmeasurable drawdown are different facts, and a
 * trading dashboard that conflates them is lying quietly. The `reason` is
 * always reachable on hover, so "why is this blank" is answerable without
 * opening devtools.
 *
 * Two honesty rules specific to these cards:
 *
 *  1. **The inflation reference is labelled with what it actually is.** A's
 *     service prorates a constant annual rate; it is not a CPI feed. The card
 *     says so on its face, because "beating inflation" is the product's
 *     headline promise and a promise measured against an assumption should
 *     show the assumption.
 *  2. **Win rate always shows its denominator.** A 100% win rate off one
 *     trade is not a 100% win rate. `decided` is rendered next to the
 *     percentage, and breakeven trades are shown separately since they are in
 *     neither numerator nor denominator.
 */

import { Activity, Layers, Percent, TrendingDown } from "lucide-react";
import * as React from "react";

import {
  usePortfolioAnalytics,
  type PortfolioAnalytics,
  type DrawdownWindow,
  type InflationComparison,
  type Measure,
  type MeasureReason,
  type PairBreakdown,
  type WinRate,
} from "@/api/adapters/portfolio-analytics";
import { Badge } from "@/components/atoms/badge";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/atoms/card";
import { Skeleton } from "@/components/atoms/skeleton";
import { DataSurface } from "@/components/molecules/data-surface";
import type { WidgetProps } from "@/types/dashboard";
import { cn } from "@/utils";
import { useFormat } from "@/hooks/use-format";

/* ────────────────────────────── helpers ─────────────────────────────── */

const pct = (value: number, digits = 1) =>
  `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;

/**
 * "This total is short by a named amount."
 *
 * R8 shipped this reading a sidecar integer the host sent beside the value.
 * A's contract now carries the fact ON the measure as `incomplete`, so the
 * qualifier can no longer be separated from the number it qualifies — you
 * cannot destructure the value and leave the caveat behind, which is exactly
 * how the original bug happened.
 *
 * Renders nothing when the measure is complete, which is the common case.
 */
function IncompleteNote<T>({ measure }: { measure: Measure<T> }) {
  if (!measure.available || !measure.incomplete) return null;
  const { count, reason } = measure.incomplete;
  return (
    <p className="text-muted-foreground mt-2 text-xs" data-testid="incomplete-note">
      Short by {count} trade{count === 1 ? "" : "s"} ({REASON_COPY[reason] ?? reason}).
    </p>
  );
}

/**
 * The host's reason codes, in words.
 *
 * Rendered from the code rather than a message string so the sentence stays
 * this surface's to write — the two-line rule from R8, applied to measures
 * instead of errors. An unmapped code falls through to the raw code rather
 * than to silence: an unfamiliar word beats a total that quietly looks whole.
 */
const REASON_COPY: Partial<Record<MeasureReason, string>> = {
  no_closed_positions_in_window: "no closed positions in this window",
  no_stop_reference: "no stop reference recorded",
  no_rpc_endpoint: "no chain endpoint is configured for this wallet",
  uncounted_fill: "a closing fill has no P&L recorded against it",
  mixed_denomination:
    "these results are in different currencies and cannot be added — shown separately until conversion exists",
  spans_multiple_actions: "these fills span several trade actions",
  no_mark_price_source: "no mark price source",
  no_portfolio_snapshots: "no portfolio snapshots",
  insufficient_snapshots: "not enough snapshots",
  wallet_rpc_failed: "the wallet RPC failed",
};

/*
  Money formatting comes from `useFormat()` inside each card, so amounts follow
  the saved currency preference. No module-level formatter survives: one would
  be the easy thing to reach for and would silently ignore the preference,
  which is the bug this whole layer exists to close.
*/

/**
 * Renders a measure, or an em dash carrying its reason.
 *
 * The reason lives in `title` rather than on screen: it is diagnostic, not
 * content. But it must be reachable — an unexplained blank is the thing that
 * makes people distrust a dashboard.
 */
function MeasureValue<T>({
  measure,
  format,
  className,
}: {
  measure: Measure<T>;
  format: (value: T) => string;
  className?: string;
}) {
  if (measure.available) {
    return <span className={className}>{format(measure.value)}</span>;
  }
  return (
    <span
      className={cn("text-muted-foreground", className)}
      title={`Not measured: ${measure.reason.replace(/_/g, " ")}`}
      data-unavailable={measure.reason}
    >
      —
    </span>
  );
}

function WidgetShell({
  title,
  icon: Icon,
  children,
  footer,
  testId,
}: {
  title: string;
  icon: React.ElementType;
  children: React.ReactNode;
  footer?: React.ReactNode;
  testId: string;
}) {
  return (
    <Card
      className="@container/card h-full justify-between gap-2 overflow-hidden py-4"
      data-testid={testId}
    >
      <CardHeader>
        <CardDescription className="flex items-center gap-1.5">
          <Icon className="size-3.5" /> {title}
        </CardDescription>
        {children}
      </CardHeader>
      {footer && (
        <div className="text-muted-foreground px-6 text-xs">{footer}</div>
      )}
    </Card>
  );
}

function Loading() {
  return (
    <Card className="@container/card h-full justify-between gap-2 py-4">
      <CardHeader>
        <CardDescription>
          <Skeleton className="h-4 w-28" />
        </CardDescription>
        <CardTitle>
          <Skeleton className="h-8 w-24" />
        </CardTitle>
      </CardHeader>
    </Card>
  );
}

function NeedsSector({ title }: { title: string }) {
  return (
    <Card className="@container/card h-full justify-between gap-2 py-4">
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-muted-foreground text-base font-medium">
          No sector selected
        </CardTitle>
      </CardHeader>
    </Card>
  );
}

/* ─────────────────── vs inflation — the flagship card ───────────────── */

/**
 * The headline promise, measured.
 *
 * Gets the flagship treatment because "beat inflation" is what the product
 * claims. Excess is the number in large type; the portfolio return and the
 * inflation figure it was compared against sit under it, so the claim can be
 * checked rather than taken.
 */
export function VsInflationFlagshipWidget({ sectorId }: WidgetProps) {
  const title = "vs Inflation";
  const state = usePortfolioAnalytics(sectorId);
  if (sectorId === null) return <NeedsSector title={title} />;

  return (
    <DataSurface state={state} loading={<Loading />} className="h-full">
      {(data) => <VsInflationCard data={data} />}
    </DataSurface>
  );
}

/**
 * Ahead, behind, or level — decided at the precision the card actually prints.
 *
 * The populated-branch pass caught this the moment real numbers arrived. The
 * old test was `excess_pct >= 0` against a headline formatted with
 * `toFixed(1)`, which produces three readings the card cannot defend:
 *
 *     excess = +0.04  ->  "+0.0%  ahead of inflation"   (in green)
 *     excess =  0.00  ->  "0.0%   ahead of inflation"   (level is not ahead)
 *     excess = -0.04  ->  "-0.0%  behind inflation"     (negative zero, in red)
 *
 * Each is a verdict the printed digits do not support — the same mistake as
 * showing a win rate without its denominator, one decimal place further down.
 * So the threshold is tied to the display: anything that rounds to 0.0% is
 * reported as level, uncoloured, and the sign is dropped rather than printed
 * as "-0.0".
 */
const DISPLAY_EPSILON = 0.05; // half of the last printed digit

function inflationVerdict(excessPct: number): {
  tone: "ahead" | "behind" | "level";
  headline: string;
  caption: string;
} {
  if (Math.abs(excessPct) < DISPLAY_EPSILON) {
    return {
      tone: "level",
      headline: "0.0%",
      caption: "level with inflation",
    };
  }
  return excessPct > 0
    ? {
        tone: "ahead",
        headline: pct(excessPct),
        caption: "ahead of inflation",
      }
    : {
        tone: "behind",
        headline: pct(excessPct),
        caption: "behind inflation",
      };
}

function VsInflationCard({ data }: { data: PortfolioAnalytics }) {
  const title = "vs Inflation";
  const measure = data.vsInflationWindows.d30;
  const verdict = measure.available
    ? inflationVerdict(measure.value.excess_pct)
    : null;

  return (
    <Card
      className="@container/card h-full justify-between gap-3 overflow-hidden py-4"
      data-testid="widget-vs-inflation"
    >
      <CardHeader>
        <CardDescription className="flex items-center gap-1.5">
          <Percent className="size-3.5" /> {title} · 30 days
        </CardDescription>
        <CardTitle
          className={cn(
            "text-3xl font-semibold tabular-nums",
            verdict?.tone === "ahead" && "text-green-500",
            verdict?.tone === "behind" && "text-red-500"
          )}
        >
          <MeasureValue
            measure={measure}
            format={(comparison) =>
              inflationVerdict(comparison.excess_pct).headline
            }
          />
        </CardTitle>
        <CardDescription>
          {verdict?.caption ?? "not enough history to compare yet"}
        </CardDescription>
      </CardHeader>

      {measure.available && (
        <div className="flex flex-col gap-1 px-6 text-xs">
          <Row
            label="Portfolio"
            value={pct(measure.value.portfolio_return_pct)}
          />
          <Row label="Inflation" value={pct(measure.value.inflation_pct)} />
          {/*
            The assumption, on the card's face. A's service prorates a constant
            annual rate — it is not a CPI feed, and a headline promise measured
            against an assumption should show the assumption.
          */}
          <p className="text-muted-foreground mt-1">
            Reference: constant {measure.value.reference.annual_pct.toFixed(1)}
            %/yr ({measure.value.reference.source}), prorated over{" "}
            {measure.value.window_days} days.
          </p>
        </div>
      )}

      {!measure.available && (
        <p className="text-muted-foreground px-6 text-xs">
          Needs two portfolio snapshots spanning the window.
        </p>
      )}
    </Card>
  );
}
function Row({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

/* ───────────────────────────── win rate ─────────────────────────────── */

/**
 * Win rate, with its denominator.
 *
 * `decided` is rendered beside the percentage on purpose: a rate computed over
 * three trades and one computed over three hundred look identical otherwise,
 * and the first one means nothing.
 */
export function WinRateWidget({ sectorId }: WidgetProps) {
  const title = "Win Rate";
  const state = usePortfolioAnalytics(sectorId);
  if (sectorId === null) return <NeedsSector title={title} />;

  return (
    <DataSurface state={state} loading={<Loading />} className="h-full">
      {(data) => <WinRateCard data={data} />}
    </DataSurface>
  );
}

function WinRateCard({ data }: { data: PortfolioAnalytics }) {
  const title = "Win Rate";
  const allTime = data.winRateWindows.allTime;
  const window30d = data.winRateWindows.d30;

  return (
    <WidgetShell title={`${title} · all time`} icon={Activity} testId="widget-win-rate"
      footer={
        <div className="flex flex-col gap-0.5">
          <span>
            30 days:{" "}
            <MeasureValue
              measure={window30d}
              format={(win) => `${Math.round(win.rate * 100)}% of ${win.decided}`}
            />
          </span>
          {allTime.available && allTime.value.breakeven > 0 && (
            <span>
              {allTime.value.breakeven} breakeven — counted in neither
            </span>
          )}
        </div>
      }
    >
      <CardTitle className="text-2xl font-semibold tabular-nums">
        <MeasureValue
          measure={allTime}
          format={(win) => `${Math.round(win.rate * 100)}%`}
        />
      </CardTitle>
      {/*
        When the figure is missing, the SUBTITLE says why in words rather than
        repeating the em dash. A card showing "—" above "—" looks broken even
        though it is behaving correctly; one dash is honesty, two stacked is a
        rendering bug to anyone reading it.
      */}
      <CardDescription>
        {allTime.available
          ? `${allTime.value.wins} of ${allTime.value.decided} decided trade${
              allTime.value.decided === 1 ? "" : "s"
            }`
          : "no closed trades yet"}
      </CardDescription>
    </WidgetShell>
  );
}
/* ───────────────────────────── drawdown ─────────────────────────────── */

/**
 * Max drawdown over two windows.
 *
 * Drawdown is the number that decides whether a strategy is survivable, so it
 * gets both windows rather than a headline — 7 days says what just happened,
 * 30 says whether it is normal.
 */
export function DrawdownWidget({ sectorId }: WidgetProps) {
  const title = "Max Drawdown";
  const state = usePortfolioAnalytics(sectorId);
  if (sectorId === null) return <NeedsSector title={title} />;

  return (
    <DataSurface state={state} loading={<Loading />} className="h-full">
      {(data) => <DrawdownCard data={data} />}
    </DataSurface>
  );
}

function DrawdownCard({ data }: { data: PortfolioAnalytics }) {
  const title = "Max Drawdown";
  const format = (window: DrawdownWindow) =>
    `${window.max_drawdown_pct.toFixed(1)}%`;

  return (
    <WidgetShell
      title={title}
      icon={TrendingDown}
      testId="widget-drawdown"
      footer={
        <span>
          Peak-to-trough on the equity curve. Deeper is worse.
        </span>
      }
    >
      {/* Window label first, so the number is never an unlabelled dash. */}
      <CardTitle className="flex items-baseline gap-2 text-2xl font-semibold tabular-nums">
        <MeasureValue measure={data.drawdown.window30d} format={format} />
        <span className="text-muted-foreground text-xs font-normal">
          over 30 days
        </span>
      </CardTitle>
      <CardDescription>
        {data.drawdown.window7d.available ? (
          <>
            7 days:{" "}
            <MeasureValue measure={data.drawdown.window7d} format={format} />
          </>
        ) : (
          "not enough equity history yet"
        )}
      </CardDescription>
    </WidgetShell>
  );
}
/* ──────────────────────────── per pair ──────────────────────────────── */

/**
 * Per-pair breakdown.
 *
 * The one card that answers "which pair is actually doing this to me". Sorted
 * by activity rather than P&L, because a pair with unmeasurable realized P&L
 * still matters and would sort to the bottom of a P&L ordering forever.
 */
export function PerPairWidget({ sectorId }: WidgetProps) {
  const title = "Per Pair";
  const state = usePortfolioAnalytics(sectorId);
  if (sectorId === null) return <NeedsSector title={title} />;

  return (
    <DataSurface state={state} loading={<Loading />} className="h-full">
      {(data) => <PerPairCard data={data} />}
    </DataSurface>
  );
}

function PerPairCard({ data }: { data: PortfolioAnalytics }) {
  const { currency } = useFormat();
  const title = "Per Pair";
  const pairs: PairBreakdown[] = [...data.perPair].sort(
    (a, b) => b.trades_total - a.trades_total
  );

  return (
    <Card
      className="@container/card h-full gap-2 overflow-hidden py-4"
      data-testid="widget-per-pair"
    >
      <CardHeader>
        <CardDescription className="flex items-center gap-1.5">
          <Layers className="size-3.5" /> {title}
        </CardDescription>
      </CardHeader>

      <div className="min-h-0 flex-1 overflow-auto px-6">
        {pairs.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            No pair has traded yet in this sector.
          </p>
        ) : (
          <table className="w-full text-xs">
            <thead className="text-muted-foreground">
              <tr className="text-left">
                <th className="pb-1 font-medium">pair</th>
                <th className="pb-1 font-medium">trades</th>
                <th className="pb-1 font-medium">open</th>
                <th className="pb-1 text-right font-medium">realized</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {pairs.map((pair) => (
                <tr key={pair.trading_pair} className="border-t">
                  <td className="py-1">{pair.trading_pair}</td>
                  <td className="py-1">{pair.trades_total}</td>
                  <td className="py-1">{pair.positions_open}</td>
                  <td className="py-1 text-right">
                    <MeasureValue
                      measure={pair.realized_pnl}
                      format={currency}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {pairs.length > 0 && (
          <IncompleteNote measure={data.pnl.realizedAllTime} />
        )}
      </div>
    </Card>
  );
}
/* ─────────────────────── sector realized P&L ────────────────────────── */

/**
 * Realized P&L for the whole sector, by window — and the per-orb split that
 * does not exist yet.
 *
 * ── WHY A CARD THAT IS PARTLY EMPTY IS THE RIGHT THING TO SHIP ────────────
 * A is building a per-orb → per-sector unified P&L aggregation (thread-authored
 * counters, host aggregation by sector/orb/date). It is not on the wire: I
 * checked, and `/api/portfolio/analytics/:id` carries sector totals but no orb
 * dimension. The brief's instruction for exactly this case is "ship the surface
 * behind its unavailable reason code, not a mock", which is the same ruling
 * that produced the Open Risk card.
 *
 * So the windows render — they are real, and since A's R9 they are computed
 * from FILLS rather than parsed out of agent prose — and the orb breakdown says
 * plainly that it is not derivable yet. A mocked breakdown would be worse than
 * nothing: it would be the only per-orb number on the dashboard, and it would
 * be invented.
 */
export function SectorPnlWidget({ sectorId }: WidgetProps) {
  const title = "Realized P&L · by window";
  const state = usePortfolioAnalytics(sectorId);
  if (sectorId === null) return <NeedsSector title={title} />;

  return (
    <DataSurface state={state} loading={<Loading />} className="h-full">
      {(data) => <SectorPnlCard data={data} />}
    </DataSurface>
  );
}

function SectorPnlCard({ data }: { data: PortfolioAnalytics }) {
  const { currency } = useFormat();
  const windows: Array<[string, typeof data.pnl.realizedDay]> = [
    ["Today", data.pnl.realizedDay],
    ["7 days", data.pnl.realizedWeek],
    ["30 days", data.pnl.realizedMonth],
    ["All time", data.pnl.realizedAllTime],
  ];

  return (
    <WidgetShell
      title="Realized P&L"
      icon={Layers}
      testId="widget-sector-pnl"
      footer={
        <span data-testid="per-orb-unavailable">
          Per-orb attribution not derivable yet — the unified P&amp;L aggregation
          is not on the wire.
        </span>
      }
    >
      <div className="flex flex-col gap-1 text-sm">
        {windows.map(([label, measure]) => (
          <Row
            key={label}
            label={label}
            value={<MeasureValue measure={measure} format={currency} />}
          />
        ))}
      </div>
      <IncompleteNote measure={data.pnl.realizedAllTime} />
    </WidgetShell>
  );
}

/* ───────────────────────────── open risk ────────────────────────────── */

/**
 * Open risk.
 *
 * Currently always unavailable, and that is the honest state: A's service
 * reported `no_entry_price_recorded` — a code A RETIRED in R19, because the
 * fills fold now computes entry price. What is still missing is a STOP, which
 * is why the reason is `no_stop_reference` and why the copy below changed: it
 * claimed trades record no entry price, and that stopped being true. The
 * card exists anyway — the number a trader most wants before adding size
 * should be visibly missing rather than absent from the dashboard entirely.
 */
export function OpenRiskWidget({ sectorId }: WidgetProps) {
  const title = "Open Risk";
  const state = usePortfolioAnalytics(sectorId);
  if (sectorId === null) return <NeedsSector title={title} />;

  return (
    <DataSurface state={state} loading={<Loading />} className="h-full">
      {(data) => <OpenRiskCard data={data} />}
    </DataSurface>
  );
}

function OpenRiskCard({ data }: { data: PortfolioAnalytics }) {
  const { currency } = useFormat();
  const title = "Open Risk";
  return (
    <WidgetShell
      title={title}
      icon={Activity}
      testId="widget-open-risk"
      footer={
        <span>
          {data.openRisk.available
            ? "Total risk across open positions."
            : "Not derivable: positions record no stop reference."}
        </span>
      }
    >
      <CardTitle className="text-2xl font-semibold tabular-nums">
        <MeasureValue measure={data.openRisk} format={currency} />
      </CardTitle>
      <CardDescription>
        {/* A count is always knowable, so this line never becomes a dash. */}
        <Badge variant="outline" className="text-[10px]">
          {data.activeTrades} open position
          {data.activeTrades === 1 ? "" : "s"}
        </Badge>
      </CardDescription>
    </WidgetShell>
  );
}
export type { InflationComparison, WinRate };
