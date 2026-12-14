import { ArrowUpRight, Sparkles } from "lucide-react";
import type { BacktestResponse, CheckStrategyResult, PaperOrb, SweepRow } from "../types";
import { formatPct } from "../utils/format";
import { TendencySparkline } from "./TendencySparkline";

interface InsightsCardProps {
  backtest: BacktestResponse | null;
  check: CheckStrategyResult | null;
  orb: PaperOrb | null;
  strategyTitle: string;
  onDismiss: () => void;
  onReview: () => void;
  onApplySweep?: (row: SweepRow) => void;
  onInspectReconciliation?: () => void;
}

/**
 * The single dramatic tangerine -> crimson -> plum floating Insights card,
 * strictly grounded in real backtest, sweep, Composer check, or reconciliation data.
 */
export function InsightsCard({
  backtest,
  check,
  orb,
  strategyTitle,
  onDismiss,
  onReview,
  onApplySweep,
  onInspectReconciliation,
}: InsightsCardProps) {
  const refusals = check?.refusals ?? [];
  const reconMismatch = orb?.reconciliation?.status === "mismatch";

  // Find strictly better parameter sweep candidate if available
  const bestSweep = (() => {
    const rows = backtest?.sweep ?? [];
    if (!rows.length || !backtest) return null;
    const currentReturn = backtest.summary.totalReturnPct;
    const sorted = [...rows]
      .filter((r) => !r.isCurrent && r.trades > 0 && r.paramKey && r.paramValue !== undefined)
      .sort((a, b) => b.totalReturnPct - a.totalReturnPct);
    const best = sorted[0];
    if (!best) return null;
    const gain = best.totalReturnPct - currentReturn;
    return gain > 0.25 ? { row: best, gain } : null;
  })();

  const sparkValues = (() => {
    const eq = backtest?.equityCurve ?? [];
    if (eq.length >= 2) return eq.map((p) => p.equityUsd);
    const bars = backtest?.bars ?? [];
    return bars.map((b) => b.close);
  })();

  let eyebrow = "Strategy return";
  let heroStat = backtest ? formatPct(backtest.summary.totalReturnPct) : "—";
  let heading = "Review strategy";
  let body = `Backtested ${backtest?.bars.length ?? 0} real Solana candles with ${backtest?.summary.roundTrips ?? backtest?.summary.trades ?? 0} trades and zero Composer refusals.`;
  let primaryLabel = "Review";
  let primaryAction = onReview;

  if (refusals.length > 0) {
    eyebrow = "Composer refusal";
    heroStat = `${refusals.length} issue${refusals.length > 1 ? "s" : ""}`;
    heading = "Fix before deploy";
    body = refusals[0]?.reason ?? "The strategy tree failed Composer safety checks.";
    primaryLabel = "Inspect";
    primaryAction = onReview;
  } else if (reconMismatch) {
    eyebrow = "Ledger reconciliation";
    heroStat = "Mismatch";
    heading = "Check paper ledger";
    body = orb?.reconciliation?.differences?.[0] ?? "Book holdings and Paper Orb statement differ.";
    primaryLabel = "Inspect";
    primaryAction = onInspectReconciliation ?? onReview;
  } else if (bestSweep && onApplySweep) {
    eyebrow = "Sweep upside";
    heroStat = formatPct(bestSweep.gain, true, 1);
    heading = "Refine threshold";
    body = `Setting ${bestSweep.row.paramKey} to ${bestSweep.row.paramValue} lifted return to ${formatPct(bestSweep.row.totalReturnPct)} across ${bestSweep.row.trades} trades.`;
    primaryLabel = "Apply";
    primaryAction = () => onApplySweep(bestSweep.row);
  } else if (backtest) {
    const alpha = backtest.summary.alphaPct;
    if (typeof alpha === "number" && Number.isFinite(alpha)) {
      eyebrow = "Alpha vs SOL";
      heroStat = formatPct(alpha, true, 1);
      heading = `Deploy ${strategyTitle}`;
      body = `Real replay hit ${backtest.summary.winRatePct.toFixed(0)}% win rate with ${formatPct(backtest.summary.maxDrawdownPct, false, 1)} max drawdown and venue+harness stop protection.`;
      primaryLabel = "Review";
      primaryAction = onReview;
    }
  }

  return (
    <aside
      aria-label="Strategy Insights"
      className="agx-insights-card agx-enter w-[258px] rounded-[20px] p-4.5 select-none"
    >
      <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-white/85">
        <Sparkles className="h-3.5 w-3.5 text-white/90" strokeWidth={1.7} />
        <span>Insights</span>
      </div>

      <div className="mt-4">
        <div className="text-[11px] font-normal text-white/75 tracking-[0.01em]">{eyebrow}</div>
        <div className="mt-1 flex items-center justify-between gap-2">
          <span className="text-[31px] font-light leading-none tracking-[-0.03em] text-white tabular-nums">
            {heroStat}
          </span>
          <TendencySparkline
            values={sparkValues}
            width={76}
            height={24}
            stroke="rgba(255,255,255,0.88)"
            dotFill="#ffffff"
          />
        </div>
      </div>

      <div className="mt-5">
        <div className="text-[15px] font-medium tracking-[-0.015em] text-white leading-snug">
          {heading}
        </div>
        <p className="mt-1.5 text-[12px] leading-[1.45] text-white/82">
          {body}
        </p>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onDismiss}
          className="h-9 rounded-[12px] bg-white/18 text-[12.5px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-white/26 active:scale-[0.96]"
        >
          Later
        </button>
        <button
          type="button"
          onClick={primaryAction}
          className="flex h-9 items-center justify-center gap-1 rounded-[12px] bg-white text-[12.5px] font-medium text-[#191718] shadow-sm transition-[background-color,transform] duration-150 hover:bg-white/92 active:scale-[0.96]"
        >
          <span>{primaryLabel}</span>
          <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.8} />
        </button>
      </div>
    </aside>
  );
}
