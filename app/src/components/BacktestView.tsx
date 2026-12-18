import { RefreshCw } from "lucide-react";
import type { BacktestFill, BacktestResponse, CheckStrategyResult, SweepRow, TimeHorizonDays, TradeExplanation } from "../types";
import { ReplaySummary, TradesList } from "./ResultsDeck";
import { Diagnostics, OrdersTable, ReportSection, StressTable, SweepTable } from "./ReplayReport";
import { Segmented, timeAgo, useNow } from "./ui";

/**
 * The Backtest page: the strategy replayed on past real prices, with the whole report laid out on the page (no modal).
 * Summary and chart beside every trade, then the stress test and the parameter sweep, every order, and the
 * diagnostics. The window (7/30/90 days) and "replay again" sit above. Nothing shows before the replay answers.
 */
export function BacktestView(props: {
  backtest: BacktestResponse | null;
  check: CheckStrategyResult | null;
  loading: boolean;
  error: string | null;
  at: number | null;
  days: TimeHorizonDays;
  base: string;
  stepless: boolean;
  onChangeDays: (d: TimeHorizonDays) => void;
  onReplay: () => void;
  onApplySweep: (row: SweepRow) => void;
  onExplain: (fill: BacktestFill) => Promise<TradeExplanation | null>;
}) {
  const now = useNow();
  const { backtest } = props;
  // a kept replay can be behind: how many candles have closed since its last one (refresh replays on them)
  const bars = backtest?.bars ?? [];
  const step = bars.length > 1 ? bars[bars.length - 1]!.at - bars[bars.length - 2]!.at : 0;
  const newer = step > 0 ? Math.max(0, Math.floor((now - (bars[bars.length - 1]!.at + step)) / step)) : 0;
  return (
    <div className="absolute inset-0 flex flex-col pt-[56px]">
      <div className="absolute right-0 top-0 flex items-center gap-2">
        {(() => {
          const replayNote =
            !props.stepless && !props.loading && backtest && props.at
              ? `Replayed ${timeAgo(props.at, now)}${newer > 0 ? ` · ${newer} newer ${newer === 1 ? "candle" : "candles"} since` : ""}`
              : "";
          return (
            <span className="truncate text-[11.5px] text-[var(--agx-ink-3)]" title={replayNote || undefined}>
              {replayNote}
            </span>
          );
        })()}
        <Segmented value={props.days} options={[7, 30, 90] as TimeHorizonDays[]} suffix="d" onChange={props.onChangeDays} />
        <button
          type="button"
          aria-label="Replay again"
          title="Replay again"
          onClick={props.onReplay}
          disabled={props.loading || props.stepless}
          className="agx-pill flex h-9 w-9 items-center justify-center rounded-[10px] text-[var(--agx-ink-2)] disabled:opacity-40"
        >
          <RefreshCw className={`h-4 w-4 ${props.loading ? "animate-spin" : ""}`} />
        </button>
      </div>
      {props.stepless ? (
        <div className="agx-tile flex flex-1 items-center justify-center rounded-[20px] p-6 text-[13.5px] text-[var(--agx-ink-3)]">Add a first step on the Full tree, then replay it on past prices.</div>
      ) : !backtest && !props.loading && !props.error ? (
        <div className="agx-tile flex flex-1 flex-col items-center justify-center gap-3 rounded-[20px] p-6 text-center">
          <p className="text-[13.5px] text-[var(--agx-ink-2)]">Test these rules on the last {props.days} days of real prices.</p>
          <button type="button" onClick={props.onReplay} className="agx-pill-dark inline-flex h-9 items-center gap-1.5 rounded-[10px] px-4 text-[13px] font-medium">
            <RefreshCw className="h-3.5 w-3.5" /> Run {props.days}d backtest
          </button>
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-2">
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <section className="agx-tile rounded-[20px] p-5">
              <h2 className="mb-2 text-[13px] font-medium text-[var(--agx-ink)]">Last {props.days} days</h2>
              <ReplaySummary backtest={backtest} loading={props.loading} error={props.error} days={props.days} base={props.base} chartHeight={260} />
            </section>
            {/* as tall as the summary beside it; its list scrolls inside */}
            <section className="agx-tile relative min-h-[260px] rounded-[20px]">
              <div className="absolute inset-0 flex flex-col p-5 pb-0">
              <h2 className="mb-2 text-[13px] font-medium text-[var(--agx-ink)]">
                Trades {backtest ? <span className="font-normal tabular-nums text-[var(--agx-ink-3)]">{backtest.fills.length}</span> : null}
              </h2>
              <div className="agx-tile-scroll -mx-5 min-h-0 flex-1 overflow-y-auto px-5 pb-5">
                <TradesList backtest={backtest} days={props.days} base={props.base} onExplain={props.onExplain} />
              </div>
              </div>
            </section>
          </div>
          {backtest && (
            <>
              <div className="grid gap-3 min-[1500px]:grid-cols-2">
                <ReportSection title="Stress test" note="The same replay with higher fees and slippage.">
                  <StressTable backtest={backtest} />
                </ReportSection>
                <ReportSection title="Parameter sweep" note="Nearby values for the same rule, replayed on the same prices.">
                  <SweepTable backtest={backtest} onApply={props.onApplySweep} />
                </ReportSection>
              </div>
              <ReportSection title="Every order" note="Each fill in the replay, with its fee and what it made or lost.">
                <OrdersTable backtest={backtest} />
              </ReportSection>
              <ReportSection title="Diagnostics" note="The rule check, warnings, and where the prices came from.">
                <Diagnostics backtest={backtest} check={props.check} />
              </ReportSection>
            </>
          )}
        </div>
      )}
    </div>
  );
}
