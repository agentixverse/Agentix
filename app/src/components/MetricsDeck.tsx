import type { BacktestFill, BacktestResponse, PaperOrb, ReportTab } from "../types";
import { formatPct, formatUsd } from "../utils/format";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { TendencySparkline } from "./TendencySparkline";

interface MetricsDeckProps {
  backtest: BacktestResponse | null;
  orb: PaperOrb | null;
  pairLabel: string;
  loading?: boolean;
  onOpenReportTab: (tab: ReportTab) => void;
  onOpenWallet: () => void;
  onSelectFill: (fill: BacktestFill) => void;
}

interface MetricTileProps {
  title: string;
  badge: string;
  badgeTone?: "neutral" | "positive" | "negative" | "warning";
  caption: string;
  value: string;
  sparkValues: number[];
  onClick: () => void;
}

function MetricTile({
  title,
  badge,
  badgeTone = "neutral",
  caption,
  value,
  sparkValues,
  onClick,
}: MetricTileProps) {
  const badgeStyle =
    badgeTone === "positive"
      ? { background: "var(--agx-positive-soft)", color: "var(--agx-positive)" }
      : badgeTone === "negative"
        ? { background: "var(--agx-negative-soft)", color: "var(--agx-negative)" }
        : badgeTone === "warning"
          ? { background: "var(--agx-warning-soft)", color: "var(--agx-warning)" }
          : { background: "rgba(255,255,255,0.68)", color: "var(--agx-ink-2)" };

  return (
    <button
      type="button"
      onClick={onClick}
      className="agx-tile agx-tile-interactive flex flex-col justify-between rounded-[14px] p-4.5 text-left min-h-[110px]"
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-[13.5px] font-medium tracking-[-0.01em] text-[var(--agx-ink)]">
          {title}
        </span>
        <span
          className="rounded-[6px] px-2 py-0.5 text-[11px] font-medium tabular-nums"
          style={badgeStyle}
        >
          {badge}
        </span>
      </div>

      <div className="mt-4 flex items-end justify-between gap-3">
        <div>
          <div className="text-[11px] text-[var(--agx-ink-3)]">{caption}</div>
          <div className="mt-0.5 text-[27px] font-light leading-none tracking-[-0.03em] text-[var(--agx-ink)] tabular-nums">
            {value}
          </div>
        </div>

        <div className="flex flex-col items-end">
          <span className="mb-1 text-[10.5px] text-[var(--agx-ink-3)]">Tendency</span>
          <TendencySparkline values={sparkValues} width={74} height={22} />
        </div>
      </div>
    </button>
  );
}

export function MetricsDeck({
  backtest,
  orb,
  pairLabel,
  loading = false,
  onOpenReportTab,
  onOpenWallet,
  onSelectFill,
}: MetricsDeckProps) {
  const s = backtest?.summary;
  const equitySeries = (backtest?.equityCurve ?? []).map((p) => p.equityUsd);
  const drawdownSeries = (backtest?.equityCurve ?? []).map((p) => -(p.drawdownPct ?? 0));
  const priceSeries = (backtest?.bars ?? []).map((b) => b.close);
  const fillPnlSeries = (() => {
    let running = 0;
    const out = [0];
    for (const f of backtest?.fills ?? []) {
      if (f.pnlUsd !== undefined) {
        running += f.pnlUsd;
        out.push(running);
      }
    }
    return out.length >= 2 ? out : equitySeries;
  })();
  const stressSeries = (backtest?.stress ?? []).map((r) => r.totalReturnPct);

  const equityUsd = orb?.statement?.equityUsd ?? orb?.statement?.cashUsdc ?? orb?.startingUsdc ?? 10_000;
  const reconStatus = orb?.reconciliation?.status;
  const reconBadge =
    reconStatus === "matched"
      ? "Matched"
      : reconStatus === "mismatch"
        ? "Mismatch"
        : orb?.status === "connected"
          ? "Connected"
          : orb?.status ?? "Paper";
  const reconTone =
    reconStatus === "matched"
      ? "positive"
      : reconStatus === "mismatch"
        ? "negative"
        : "neutral";

  const returnPct = s?.totalReturnPct;
  const alphaPct = s?.alphaPct;
  const winRate = s?.winRatePct;
  const trades = s?.roundTrips ?? s?.trades ?? 0;

  return (
    <section aria-label="Performance & Paper Metrics" className="grid grid-cols-1 gap-3 lg:grid-cols-12">
      {/* Left Wide Heatmap Tile */}
      <div className="lg:col-span-5">
        <ActivityHeatmap
          bars={backtest?.bars ?? []}
          fills={backtest?.fills ?? []}
          pairLabel={pairLabel}
          loading={loading}
          onExpandReport={() => onOpenReportTab("Overview")}
          onSelectFill={onSelectFill}
        />
      </div>

      {/* Right 2x3 Matte KPI Bento Tiles */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:col-span-7">
        <MetricTile
          title="Net Return"
          badge={alphaPct !== undefined ? `vs SOL ${formatPct(alphaPct, true, 1)}` : "Replay"}
          badgeTone={returnPct !== undefined ? (returnPct >= 0 ? "positive" : "negative") : "neutral"}
          caption="Strategy"
          value={returnPct !== undefined ? formatPct(returnPct) : "—"}
          sparkValues={equitySeries}
          onClick={() => onOpenReportTab("Overview")}
        />

        <MetricTile
          title="Win Rate"
          badge={`${trades} trade${trades === 1 ? "" : "s"}`}
          badgeTone={winRate !== undefined && winRate >= 50 ? "positive" : "neutral"}
          caption="Closed trips"
          value={winRate !== undefined ? `${winRate.toFixed(1)}%` : "—"}
          sparkValues={fillPnlSeries}
          onClick={() => onOpenReportTab("Fills")}
        />

        <MetricTile
          title="Max Drawdown"
          badge={s?.profitFactor !== undefined ? `PF ${s.profitFactor.toFixed(2)}` : "Risk"}
          badgeTone={s && s.maxDrawdownPct > 15 ? "warning" : "neutral"}
          caption="Peak to trough"
          value={s ? `-${Math.abs(s.maxDrawdownPct).toFixed(2)}%` : "—"}
          sparkValues={drawdownSeries}
          onClick={() => onOpenReportTab("Overview")}
        />

        <MetricTile
          title="Paper Equity"
          badge={reconBadge}
          badgeTone={reconTone}
          caption={orb?.name ?? "Paper Orb"}
          value={formatUsd(equityUsd, 2)}
          sparkValues={priceSeries}
          onClick={onOpenWallet}
        />

        <MetricTile
          title="Total Fees"
          badge="30bp / 10bp"
          badgeTone="neutral"
          caption="Simulated costs"
          value={s ? formatUsd(s.feesUsd, 2) : "—"}
          sparkValues={stressSeries.length >= 2 ? stressSeries : equitySeries}
          onClick={() => onOpenReportTab("Stress test")}
        />

        <MetricTile
          title="Diagnostics"
          badge={
            (backtest?.refusals?.length ?? 0) > 0
              ? `${backtest!.refusals!.length} refusal`
              : `${backtest?.warnings?.length ?? 0} warn`
          }
          badgeTone={
            (backtest?.refusals?.length ?? 0) > 0
              ? "negative"
              : (backtest?.warnings?.length ?? 0) > 0
                ? "warning"
                : "positive"
          }
          caption="Composer & Tape"
          value={`${backtest?.bars.length ?? 0} bars`}
          sparkValues={priceSeries}
          onClick={() => onOpenReportTab("Diagnostics")}
        />
      </div>
    </section>
  );
}
