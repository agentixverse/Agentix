import { RefreshCw } from "lucide-react";
import type { BacktestFill, BacktestResponse, TimeHorizonDays, TradeExplanation } from "../types";
import { ReplaySummary, TradesList } from "./ResultsDeck";
import { Segmented, timeAgo, useNow } from "./ui";

/**
 * The Backtest canvas tab: the strategy replayed on past real prices, at full size. The summary and its chart on
 * the left, every trade on the right; the window (7/30/90 days) and "replay again" sit above. Same numbers as before,
 * from the replay response; nothing shows before it arrives.
 */
export function BacktestView(props: {
  backtest: BacktestResponse | null;
  loading: boolean;
  error: string | null;
  at: number | null;
  days: TimeHorizonDays;
  base: string;
  stepless: boolean;
  onChangeDays: (d: TimeHorizonDays) => void;
  onReplay: () => void;
  onOpenReport: () => void;
  onExplain: (fill: BacktestFill) => Promise<TradeExplanation | null>;
}) {
  const now = useNow();
  const { backtest } = props;
  return (
    <div className="absolute inset-0 flex flex-col pt-[52px]">
      <div className="absolute right-0 top-0 flex items-center gap-2">
        <span className="truncate text-[11.5px] text-[var(--agx-ink-3)]">{!props.loading && props.at ? `Replayed ${timeAgo(props.at, now)}` : ""}</span>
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
      ) : (
        <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <section className="agx-tile flex min-h-0 flex-col rounded-[20px] p-5 pb-0">
            <h2 className="mb-2 text-[13px] font-medium text-[var(--agx-ink)]">Last {props.days} days</h2>
            <div className="agx-fade-y agx-tile-scroll -mx-5 min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              <ReplaySummary backtest={backtest} loading={props.loading} error={props.error} days={props.days} base={props.base} onOpenReport={props.onOpenReport} chartHeight={260} />
            </div>
          </section>
          <section className="agx-tile flex min-h-0 flex-col rounded-[20px] p-5 pb-0">
            <h2 className="mb-2 text-[13px] font-medium text-[var(--agx-ink)]">
              Trades {backtest ? <span className="font-normal tabular-nums text-[var(--agx-ink-3)]">{backtest.fills.length}</span> : null}
            </h2>
            <div className="agx-fade-y agx-tile-scroll -mx-5 min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              <TradesList backtest={backtest} days={props.days} base={props.base} onExplain={props.onExplain} />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
