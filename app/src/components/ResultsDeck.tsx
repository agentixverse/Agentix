import { useState } from "react";
import { Area, AreaChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowUpRight, Loader2 } from "lucide-react";
import type { BacktestFill, BacktestResponse, TradeExplanation } from "../types";
import { formatPct, formatPrice, formatShortDate, formatUsd } from "../utils/format";
import { clockTime } from "./ui";

interface ResultsDeckProps {
  backtest: BacktestResponse | null;
  loading: boolean;
  error: string | null;
  days: number;
  base: string;
  onOpenReport: () => void;
  onExplain: (fill: BacktestFill) => Promise<TradeExplanation | null>;
}

/** Replay summary for the side panel. Every number comes from the replay response; nothing shows before it arrives. */
export function ReplaySummary({ backtest, loading, error, days, base, onOpenReport, chartHeight = 120 }: Omit<ResultsDeckProps, "onExplain"> & { chartHeight?: number }) {
  if (error && !backtest) return <p className="text-[13px] leading-relaxed text-[var(--agx-negative)]">Replay failed: {error}</p>;
  if (!backtest && !loading) return <p className="text-[13px] text-[var(--agx-ink-3)]">Not replayed yet.</p>;
  if (!backtest) {
    return (
      <p className="flex items-center gap-2 text-[13px] text-[var(--agx-ink-2)]">
        <Loader2 className="h-4 w-4 animate-spin" /> Replaying the last {days} days of real prices…
      </p>
    );
  }
  const s = backtest.summary;
  const hold = s.benchmarkReturnPct ?? backtest.benchmark?.totalReturnPct;
  // what "just holding" holds: the benchmark the replay names (the pair's base, or SOL when the host had to use it)
  const held = backtest.benchmark?.symbol ?? base;
  const chart = backtest.equityCurve.map((p) => ({ at: p.at, strategy: p.returnPct, hold: p.benchmarkReturnPct }));
  const closed = s.roundTrips ?? 0;
  return (
    <div className={`transition-opacity ${loading ? "opacity-55" : ""}`}>
      <p className="text-[12px] leading-relaxed text-[var(--agx-ink-3)]">
        {backtest.bars.length} real candles up to {clockTime(backtest.bars.at(-1)?.at)} · {formatUsd(s.startingCapitalUsd)} paper · fees included
      </p>
      <div className="mt-3 flex items-end gap-5">
        <div>
          <div className="text-[12px] text-[var(--agx-ink-3)]">This strategy</div>
          <div className="text-[30px] leading-none tracking-[-0.03em] tabular-nums" style={{ color: tone(s.totalReturnPct) }}>
            {formatPct(s.totalReturnPct)}
          </div>
        </div>
        {hold !== undefined && (
          <div className="pb-0.5">
            <div className="text-[12px] text-[var(--agx-ink-3)]">Holding {held}</div>
            <div className="text-[16px] leading-none tabular-nums text-[var(--agx-ink-2)]">{formatPct(hold)}</div>
          </div>
        )}
      </div>
      {chart.length > 1 && (
        <div className="mt-3" style={{ height: chartHeight }}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chart} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="agx-eq" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#191718" stopOpacity={0.14} />
                  <stop offset="100%" stopColor="#191718" stopOpacity={0} />
                </linearGradient>
              </defs>
              <XAxis dataKey="at" hide />
              <YAxis hide domain={["auto", "auto"]} />
              <Tooltip
                contentStyle={{ borderRadius: 10, border: "none", fontSize: 12, boxShadow: "var(--agx-shadow-soft)" }}
                labelFormatter={(v) => formatShortDate(Number(v))}
                formatter={(v, name) => [formatPct(Number(v)), name === "strategy" ? "Strategy" : `Hold ${held}`]}
              />
              <Line type="monotone" dataKey="hold" stroke="rgba(25,23,24,0.3)" strokeDasharray="3 3" dot={false} strokeWidth={1} isAnimationActive={false} />
              <Area type="monotone" dataKey="strategy" stroke="#191718" fill="url(#agx-eq)" strokeWidth={1.4} dot={false} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Tile label="Closed trades" value={String(closed)} note={`${backtest.fills.length} orders filled`} />
        <Tile label="Winning" value={closed > 0 ? `${Math.round(s.winRatePct)}%` : "—"} note={closed > 0 ? `of ${closed} closed` : "None closed"} />
        <Tile label="Biggest drop" value={formatPct(-Math.abs(s.maxDrawdownPct))} note="Peak to low" />
        <Tile label="Fees" value={`$${s.feesUsd.toFixed(2)}`} note="Simulated" />
      </div>
      <button type="button" onClick={onOpenReport} className="mt-3 inline-flex items-center gap-1 text-[12.5px] text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]">
        Full replay report <ArrowUpRight className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function TradesList({ backtest, days, base, onExplain }: Pick<ResultsDeckProps, "backtest" | "days" | "base" | "onExplain">) {
  if (!backtest) return <p className="text-[13px] text-[var(--agx-ink-3)]">Trades appear once the replay finishes.</p>;
  if (backtest.fills.length === 0) {
    return (
      <p className="text-[13px] leading-relaxed text-[var(--agx-ink-2)]">
        No trades in the last {days} days. Try a longer window or loosen the buy rule.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-[var(--agx-hairline)]">
      {[...backtest.fills].reverse().map((f) => (
        <TradeRow key={f.id} fill={f} base={base} onExplain={onExplain} />
      ))}
    </ul>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-[12px] bg-black/[0.035] px-3 py-2.5">
      <div className="text-[11.5px] text-[var(--agx-ink-3)]">{label}</div>
      <div className="mt-0.5 text-[17px] leading-tight tabular-nums text-[var(--agx-ink)]">{value}</div>
      <div className="text-[11px] text-[var(--agx-ink-3)]">{note}</div>
    </div>
  );
}

function TradeRow({ fill, base, onExplain }: { fill: BacktestFill; base: string; onExplain: ResultsDeckProps["onExplain"] }) {
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState<TradeExplanation | null>(null);
  const [loading, setLoading] = useState(false);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && !why && !loading) {
      setLoading(true);
      setWhy(await onExplain(fill));
      setLoading(false);
    }
  };

  return (
    <li className="py-2.5">
      <button type="button" onClick={toggle} className="flex w-full items-center justify-between gap-2 text-left">
        <span className="text-[13px] text-[var(--agx-ink)]">
          {fill.side === "buy" ? "Bought" : "Sold"} {base} at {formatPrice(fill.price)}
          <span className="ml-2 text-[12px] text-[var(--agx-ink-3)]">{clockTime(fill.at)}</span>
        </span>
        {fill.side === "sell" && fill.pnlPct !== undefined ? (
          <span className="text-[12.5px] font-medium tabular-nums" style={{ color: tone(fill.pnlPct) }}>
            {formatPct(fill.pnlPct)}
          </span>
        ) : (
          <span className="text-[12px] text-[var(--agx-ink-3)]">{open ? "Hide" : "Why?"}</span>
        )}
      </button>
      {open && (
        <div className="mt-1.5 rounded-[10px] bg-black/[0.04] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--agx-ink-2)]">
          {loading ? "Explaining this trade…" : why?.summary ?? fill.reason ?? "No explanation available."}
        </div>
      )}
    </li>
  );
}

function tone(n: number): string {
  if (n > 0.005) return "var(--agx-positive)";
  if (n < -0.005) return "var(--agx-negative)";
  return "var(--agx-ink)";
}
