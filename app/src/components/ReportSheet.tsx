import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AlertTriangle, CheckCircle2, Sparkles, X } from "lucide-react";
import type {
  BacktestFill,
  BacktestResponse,
  CheckStrategyResult,
  ReportTab,
  SweepRow,
} from "../types";
import {
  formatDateTime,
  formatHoldMs,
  formatPct,
  formatPrice,
  formatShortDate,
  formatSignedUsd,
  formatUsd,
} from "../utils/format";

interface ReportSheetProps {
  tab: ReportTab;
  backtest: BacktestResponse | null;
  check: CheckStrategyResult | null;
  selectedFillId?: string;
  onChangeTab: (tab: ReportTab) => void;
  onSelectFill: (fill: BacktestFill) => void;
  onApplySweep: (row: SweepRow) => void;
  onClose: () => void;
}

const TABS: ReportTab[] = ["Overview", "Fills", "Stress test", "Parameter sweep", "Diagnostics"];

export function ReportSheet({
  tab,
  backtest,
  check,
  selectedFillId,
  onChangeTab,
  onSelectFill,
  onApplySweep,
  onClose,
}: ReportSheetProps) {
  const s = backtest?.summary;
  const chartData = (backtest?.equityCurve ?? []).map((pt) => ({
    at: pt.at,
    label: formatShortDate(pt.at),
    strategy: Number(pt.returnPct.toFixed(3)),
    benchmark: pt.benchmarkReturnPct !== undefined ? Number(pt.benchmarkReturnPct.toFixed(3)) : undefined,
    equity: pt.equityUsd,
  }));

  const refusals = [...(check?.refusals ?? []), ...(backtest?.refusals ?? [])];
  const warnings = [
    ...(check?.warnings ?? []).map((w) => w.reason),
    ...(backtest?.warnings ?? []).map((w) => (typeof w === "string" ? w : w.reason)),
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Backtest Report"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/25 p-3 backdrop-blur-[6px] sm:items-center sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="agx-sheet agx-enter flex max-h-[86vh] w-full max-w-[980px] flex-col rounded-[22px] overflow-hidden">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.07] px-6 py-4">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--agx-ink-3)]">
              Studio Replay Report · {backtest?.pool?.name ?? "Solana"} ({backtest?.pool?.source ?? "CoinGecko"})
            </div>
            <h2 className="mt-0.5 text-[21px] font-normal tracking-[-0.025em] text-[var(--agx-ink)]">
              Historical Backtest &amp; Diagnostics
            </h2>
          </div>

          <div className="flex items-center gap-2">
            {backtest?.hash && (
              <span className="font-mono-code hidden rounded-[7px] bg-black/[0.05] px-2.5 py-1 text-[11px] text-[var(--agx-ink-2)] sm:inline-block">
                hash {backtest.hash.slice(0, 12)}
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close report"
              className="agx-pill flex h-9 w-9 items-center justify-center rounded-[10px] text-[var(--agx-ink-2)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 5 Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-black/[0.07] px-6 py-2.5">
          {TABS.map((t) => {
            const active = tab === t;
            return (
              <button
                key={t}
                type="button"
                onClick={() => onChangeTab(t)}
                className={`whitespace-nowrap rounded-[8px] px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                  active
                    ? "bg-[var(--agx-ink)] text-white"
                    : "text-[var(--agx-ink-2)] hover:bg-black/[0.05] hover:text-[var(--agx-ink)]"
                }`}
              >
                {t}
                {t === "Fills" && backtest ? ` (${backtest.fills.length})` : ""}
                {t === "Diagnostics" && (refusals.length > 0 || warnings.length > 0)
                  ? ` (${refusals.length + warnings.length})`
                  : ""}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {!backtest ? (
            <div className="py-12 text-center text-[13px] text-[var(--agx-ink-2)]">
              No replay data available yet. Build or run a backtest first.
            </div>
          ) : tab === "Overview" ? (
            <div className="space-y-5">
              {/* Summary Ribbon */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-6">
                {[
                  { label: "Total Return", val: formatPct(s?.totalReturnPct) },
                  { label: "SOL Benchmark", val: formatPct(s?.benchmarkReturnPct) },
                  { label: "Max Drawdown", val: s ? `-${Math.abs(s.maxDrawdownPct).toFixed(2)}%` : "—" },
                  { label: "Win Rate", val: s ? `${s.winRatePct.toFixed(1)}%` : "—" },
                  { label: "Ending Equity", val: formatUsd(s?.endingEquityUsd) },
                  { label: "Total Fees", val: formatUsd(s?.feesUsd) },
                ].map((item) => (
                  <div key={item.label} className="rounded-[12px] bg-white/75 p-3">
                    <div className="text-[11px] text-[var(--agx-ink-3)]">{item.label}</div>
                    <div className="mt-1 text-[18px] font-medium tracking-[-0.02em] text-[var(--agx-ink)] tabular-nums">
                      {item.val}
                    </div>
                  </div>
                ))}
              </div>

              {/* Tufte Equity vs SOL Benchmark Chart */}
              <div className="rounded-[14px] bg-white/80 p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-medium text-[var(--agx-ink)]">
                      Cumulative Return (%) vs SOL Benchmark
                    </div>
                    <div className="text-[11.5px] text-[var(--agx-ink-3)]">
                      {backtest.bars.length} closed candles · solid obsidian = strategy · dashed warm grey = SOL/USD
                    </div>
                  </div>
                  <div className="flex items-center gap-4 text-[11.5px] text-[var(--agx-ink-2)]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-0.5 w-4 bg-[#191718]" /> Strategy
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-0.5 w-4 border-t border-dashed border-[#8a8486]" /> SOL/USD
                    </span>
                  </div>
                </div>

                <div className="h-[260px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                      <defs>
                        <linearGradient id="agxEqFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#191718" stopOpacity={0.14} />
                          <stop offset="100%" stopColor="#191718" stopOpacity={0.0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="2 4" stroke="rgba(25,23,24,0.08)" vertical={false} />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 11, fill: "#8a8486" }}
                        tickLine={false}
                        axisLine={{ stroke: "rgba(25,23,24,0.1)" }}
                        minTickGap={34}
                      />
                      <YAxis
                        tickFormatter={(v) => `${v}%`}
                        tick={{ fontSize: 11, fill: "#8a8486" }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          background: "#ffffff",
                          borderRadius: 10,
                          border: "1px solid rgba(25,23,24,0.08)",
                          boxShadow: "0 10px 26px -10px rgba(25,23,24,0.18)",
                          fontSize: 12,
                        }}
                        formatter={(val: unknown, name: unknown) => [
                          `${Number(val).toFixed(2)}%`,
                          name === "strategy" ? "Strategy" : "SOL Benchmark",
                        ]}
                      />
                      <Area
                        type="monotone"
                        dataKey="benchmark"
                        stroke="#8a8486"
                        strokeWidth={1.3}
                        strokeDasharray="4 4"
                        fill="none"
                        dot={false}
                      />
                      <Area
                        type="monotone"
                        dataKey="strategy"
                        stroke="#191718"
                        strokeWidth={2}
                        fill="url(#agxEqFill)"
                        dot={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          ) : tab === "Fills" ? (
            <div className="space-y-3">
              <div className="text-[12.5px] text-[var(--agx-ink-2)]">
                Click any fill to trace its exact Composer block and open the deterministic trade explanation.
              </div>
              {backtest.fills.length === 0 ? (
                <div className="rounded-[12px] bg-white/75 p-8 text-center text-[13px] text-[var(--agx-ink-2)]">
                  No fills triggered over this window. Try loosening the entry threshold inline on the Composer or widening to 30d / 90d.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-[12px] bg-white/80">
                  <table className="w-full text-left text-[12.5px] tabular-nums">
                    <thead>
                      <tr className="border-b border-black/[0.07] text-[11px] uppercase tracking-wider text-[var(--agx-ink-3)]">
                        <th className="px-3.5 py-2.5 font-medium">Time</th>
                        <th className="px-3.5 py-2.5 font-medium">Side</th>
                        <th className="px-3.5 py-2.5 font-medium">Price</th>
                        <th className="px-3.5 py-2.5 font-medium">Notional</th>
                        <th className="px-3.5 py-2.5 font-medium">Fee</th>
                        <th className="px-3.5 py-2.5 font-medium">PnL</th>
                        <th className="px-3.5 py-2.5 font-medium">Hold</th>
                        <th className="px-3.5 py-2.5 font-medium">Reason / Block</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.05]">
                      {backtest.fills.map((f) => {
                        const active = selectedFillId === f.id;
                        return (
                          <tr
                            key={f.id}
                            onClick={() => {
                              onSelectFill(f);
                              onClose();
                            }}
                            className={`cursor-pointer transition-colors ${
                              active ? "bg-black/[0.07]" : "hover:bg-black/[0.035]"
                            }`}
                          >
                            <td className="px-3.5 py-2.5 text-[var(--agx-ink-2)]">{formatDateTime(f.at)}</td>
                            <td className="px-3.5 py-2.5">
                              <span
                                className="inline-flex rounded-[6px] px-2 py-0.5 text-[11px] font-semibold uppercase"
                                style={{
                                  background:
                                    f.side === "buy" ? "var(--agx-positive-soft)" : "var(--agx-negative-soft)",
                                  color: f.side === "buy" ? "var(--agx-positive)" : "var(--agx-negative)",
                                }}
                              >
                                {f.side}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 font-medium">{formatPrice(f.price)}</td>
                            <td className="px-3.5 py-2.5">{formatUsd(f.quoteUsd)}</td>
                            <td className="px-3.5 py-2.5 text-[var(--agx-ink-2)]">{formatUsd(f.feeUsd)}</td>
                            <td
                              className="px-3.5 py-2.5 font-medium"
                              style={{
                                color:
                                  f.pnlUsd === undefined
                                    ? "var(--agx-ink-3)"
                                    : f.pnlUsd >= 0
                                      ? "var(--agx-positive)"
                                      : "var(--agx-negative)",
                              }}
                            >
                              {f.pnlUsd !== undefined ? formatSignedUsd(f.pnlUsd) : "—"}
                            </td>
                            <td className="px-3.5 py-2.5 text-[var(--agx-ink-2)]">{formatHoldMs(f.holdMs)}</td>
                            <td className="px-3.5 py-2.5 text-[var(--agx-ink-2)]">
                              <span>{f.reason ?? f.exitCause ?? "—"}</span>
                              {f.blockId && (
                                <span className="font-mono-code ml-1.5 text-[10.5px] text-[var(--agx-ink-3)]">
                                  #{f.blockId}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : tab === "Stress test" ? (
            <div className="space-y-3">
              <div className="text-[12.5px] text-[var(--agx-ink-2)]">
                Parallel Studio replays measuring how sensitive the strategy is to higher DEX fees and slippage.
              </div>
              <div className="overflow-x-auto rounded-[12px] bg-white/80">
                <table className="w-full text-left text-[12.5px] tabular-nums">
                  <thead>
                    <tr className="border-b border-black/[0.07] text-[11px] uppercase tracking-wider text-[var(--agx-ink-3)]">
                      <th className="px-4 py-2.5 font-medium">Scenario</th>
                      <th className="px-4 py-2.5 font-medium">Fee</th>
                      <th className="px-4 py-2.5 font-medium">Slippage</th>
                      <th className="px-4 py-2.5 font-medium">Net Return</th>
                      <th className="px-4 py-2.5 font-medium">Delta vs Base</th>
                      <th className="px-4 py-2.5 font-medium">Max Drawdown</th>
                      <th className="px-4 py-2.5 font-medium">Fees Paid</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05]">
                    {(backtest.stress ?? []).map((row) => (
                      <tr key={row.label}>
                        <td className="px-4 py-3 font-medium text-[var(--agx-ink)]">{row.label}</td>
                        <td className="px-4 py-3 text-[var(--agx-ink-2)]">{row.feeBps ?? 30} bps</td>
                        <td className="px-4 py-3 text-[var(--agx-ink-2)]">{row.slippageBps ?? 10} bps</td>
                        <td
                          className="px-4 py-3 font-medium"
                          style={{
                            color: row.totalReturnPct >= 0 ? "var(--agx-positive)" : "var(--agx-negative)",
                          }}
                        >
                          {formatPct(row.totalReturnPct)}
                        </td>
                        <td className="px-4 py-3 text-[var(--agx-ink-2)]">
                          {row.deltaReturnPct !== undefined ? formatPct(row.deltaReturnPct) : "0.00%"}
                        </td>
                        <td className="px-4 py-3 text-[var(--agx-ink-2)]">
                          {row.maxDrawdownPct !== undefined ? `-${Math.abs(row.maxDrawdownPct).toFixed(2)}%` : "—"}
                        </td>
                        <td className="px-4 py-3">{formatUsd(row.feesUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : tab === "Parameter sweep" ? (
            <div className="space-y-3">
              <div className="text-[12.5px] text-[var(--agx-ink-2)]">
                Adjacent valid parameter values replayed over the exact same closed candles. Apply any row directly to the Composer.
              </div>
              <div className="overflow-x-auto rounded-[12px] bg-white/80">
                <table className="w-full text-left text-[12.5px] tabular-nums">
                  <thead>
                    <tr className="border-b border-black/[0.07] text-[11px] uppercase tracking-wider text-[var(--agx-ink-3)]">
                      <th className="px-4 py-2.5 font-medium">Candidate</th>
                      <th className="px-4 py-2.5 font-medium">Net Return</th>
                      <th className="px-4 py-2.5 font-medium">Max Drawdown</th>
                      <th className="px-4 py-2.5 font-medium">Win Rate</th>
                      <th className="px-4 py-2.5 font-medium">Trades</th>
                      <th className="px-4 py-2.5 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05]">
                    {(backtest.sweep ?? []).map((row) => (
                      <tr key={row.label} className={row.isCurrent ? "bg-black/[0.04]" : ""}>
                        <td className="px-4 py-3 font-medium text-[var(--agx-ink)]">
                          <span>{row.label}</span>
                          {row.isCurrent && (
                            <span className="ml-2 rounded-[5px] bg-[var(--agx-ink)] px-1.5 py-0.5 text-[10px] font-medium text-white">
                              Current
                            </span>
                          )}
                        </td>
                        <td
                          className="px-4 py-3 font-medium"
                          style={{
                            color: row.totalReturnPct >= 0 ? "var(--agx-positive)" : "var(--agx-negative)",
                          }}
                        >
                          {formatPct(row.totalReturnPct)}
                        </td>
                        <td className="px-4 py-3 text-[var(--agx-ink-2)]">-{Math.abs(row.maxDrawdownPct).toFixed(2)}%</td>
                        <td className="px-4 py-3 text-[var(--agx-ink-2)]">
                          {row.winRatePct !== undefined ? `${row.winRatePct.toFixed(1)}%` : "—"}
                        </td>
                        <td className="px-4 py-3">{row.trades}</td>
                        <td className="px-4 py-3 text-right">
                          {!row.isCurrent && row.paramKey && row.paramValue !== undefined ? (
                            <button
                              type="button"
                              onClick={() => {
                                onApplySweep(row);
                                onClose();
                              }}
                              className="agx-pill inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium text-[var(--agx-ink)]"
                            >
                              <Sparkles className="h-3 w-3" />
                              Apply
                            </button>
                          ) : (
                            <span className="text-[11px] text-[var(--agx-ink-3)]">Active</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            /* Diagnostics */
            <div className="space-y-4">
              {/* Composer Check */}
              <div className="rounded-[14px] bg-white/80 p-4">
                <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--agx-ink)]">
                  {refusals.length === 0 ? (
                    <CheckCircle2 className="h-4 w-4 text-[var(--agx-positive)]" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-[var(--agx-negative)]" />
                  )}
                  <span>
                    Composer WASM Check ({refusals.length === 0 ? "Passed · 0 refusals" : `${refusals.length} refusal(s)`})
                  </span>
                </div>
                {refusals.length > 0 && (
                  <ul className="mt-2.5 space-y-1.5 text-[12px] text-[var(--agx-negative)]">
                    {refusals.map((r, i) => (
                      <li key={i} className="rounded-[8px] bg-[var(--agx-negative-soft)] px-3 py-2">
                        <span className="font-mono-code font-semibold">{r.code}</span>
                        {r.block ? ` [${r.block}]` : ""}: {r.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Warnings */}
              {warnings.length > 0 && (
                <div className="rounded-[14px] bg-white/80 p-4">
                  <div className="text-[13px] font-medium text-[var(--agx-warning)]">
                    Market &amp; Strategy Warnings ({warnings.length})
                  </div>
                  <ul className="mt-2 space-y-1.5 text-[12px] text-[var(--agx-ink-2)]">
                    {warnings.map((w, i) => (
                      <li key={i} className="rounded-[8px] bg-[var(--agx-warning-soft)] px-3 py-2 text-[var(--agx-ink)]">
                        {w}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Fidelity Gaps */}
              <div className="rounded-[14px] bg-white/80 p-4">
                <div className="text-[13px] font-medium text-[var(--agx-ink)]">
                  Replay Fidelity &amp; Market Provenance
                </div>
                <div className="mt-2 grid grid-cols-1 gap-2 text-[12px] text-[var(--agx-ink-2)] sm:grid-cols-2">
                  <div>
                    <span className="text-[var(--agx-ink-3)]">Pool:</span>{" "}
                    <span className="font-medium text-[var(--agx-ink)]">{backtest.pool?.name ?? "—"}</span>
                  </div>
                  <div>
                    <span className="text-[var(--agx-ink-3)]">Source:</span>{" "}
                    <span className="font-medium text-[var(--agx-ink)]">{backtest.pool?.source ?? "—"}</span>
                  </div>
                  <div>
                    <span className="text-[var(--agx-ink-3)]">DEX:</span>{" "}
                    <span className="font-medium text-[var(--agx-ink)]">{backtest.pool?.dex ?? "—"}</span>
                  </div>
                  <div>
                    <span className="text-[var(--agx-ink-3)]">Pool Address:</span>{" "}
                    <span className="font-mono-code text-[11px] text-[var(--agx-ink)]">
                      {backtest.pool?.poolAddress ?? backtest.pool?.address ?? "—"}
                    </span>
                  </div>
                </div>
                <ul className="mt-3 list-disc space-y-1 pl-5 text-[12px] text-[var(--agx-ink-2)]">
                  {(backtest.fidelityGaps ?? []).map((g, i) => (
                    <li key={i}>{typeof g === "string" ? g : g.detail ?? g.description ?? g.title}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
