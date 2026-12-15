import { AlertTriangle, CheckCircle2, Sparkles } from "lucide-react";
import type { BacktestResponse, CheckStrategyResult, SweepRow } from "../types";
import { formatDateTime, formatHoldMs, formatPct, formatPrice, formatSignedUsd, formatUsd } from "../utils/format";

/**
 * The full replay report, as sections laid out on the Backtest page (it used to be a modal, ReportSheet):
 * every order, the stress test, the parameter sweep and the diagnostics. Every number comes from the replay response.
 */

const th = "whitespace-nowrap px-2.5 py-2 text-[11px] font-medium text-[var(--agx-ink-3)]";
const td = "px-2.5 py-2.5";
const signTone = (n: number) => (n >= 0 ? "var(--agx-positive)" : "var(--agx-negative)");

export function ReportSection({ title, note, children, className = "" }: { title: string; note?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`agx-tile flex min-w-0 flex-col rounded-[20px] p-5 ${className}`}>
      <h2 className="text-[13px] font-medium text-[var(--agx-ink)]">{title}</h2>
      {note && <p className="mt-0.5 text-[12px] text-[var(--agx-ink-3)]">{note}</p>}
      {/* grows to the tile's bottom, so a table's sideways scrollbar always runs along that edge */}
      <div className="mt-3 flex flex-1 flex-col">{children}</div>
    </section>
  );
}

export function OrdersTable({ backtest }: { backtest: BacktestResponse }) {
  if (backtest.fills.length === 0) return <p className="text-[13px] text-[var(--agx-ink-3)]">No orders filled in this window.</p>;
  return (
    <div className="agx-tile-scroll -mx-5 -mb-5 flex-1 overflow-x-auto px-5 pb-5">
      <table className="w-full text-left text-[12.5px] tabular-nums">
        <thead>
          <tr className="border-b border-[var(--agx-hairline)]">
            {["Time", "Side", "Price", "Amount", "Fee", "P&L", "Hold", "Why"].map((h) => (
              <th key={h} className={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--agx-hairline)]">
          {backtest.fills.map((f) => (
            <tr key={f.id}>
              <td className={`${td} whitespace-nowrap text-[var(--agx-ink-2)]`}>{formatDateTime(f.at)}</td>
              <td className={td}>
                <span className="rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium" style={{ background: f.side === "buy" ? "var(--agx-positive-soft)" : "var(--agx-negative-soft)", color: signTone(f.side === "buy" ? 1 : -1) }}>
                  {f.side === "buy" ? "Buy" : "Sell"}
                </span>
              </td>
              <td className={`${td} text-[var(--agx-ink)]`}>{formatPrice(f.price)}</td>
              <td className={td}>{formatUsd(f.quoteUsd)}</td>
              <td className={`${td} text-[var(--agx-ink-2)]`}>{formatUsd(f.feeUsd)}</td>
              <td className={td} style={{ color: f.pnlUsd === undefined ? "var(--agx-ink-3)" : signTone(f.pnlUsd) }}>
                {f.pnlUsd !== undefined ? formatSignedUsd(f.pnlUsd) : "—"}
              </td>
              <td className={`${td} text-[var(--agx-ink-2)]`}>{formatHoldMs(f.holdMs)}</td>
              <td className={`${td} text-[var(--agx-ink-2)]`}>{f.reason ?? f.exitCause ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StressTable({ backtest }: { backtest: BacktestResponse }) {
  const rows = backtest.stress ?? [];
  if (rows.length === 0) return <p className="text-[13px] text-[var(--agx-ink-3)]">No stress rows in this replay.</p>;
  return (
    <div className="agx-tile-scroll -mx-5 -mb-5 flex-1 overflow-x-auto px-5 pb-5">
      <table className="w-full text-left text-[12.5px] tabular-nums">
        <thead>
          <tr className="border-b border-[var(--agx-hairline)]">
            {["Costs", "Return", "Vs base", "Biggest drop", "Fees"].map((h) => (
              <th key={h} className={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--agx-hairline)]">
          {rows.map((r) => (
            <tr key={r.label}>
              <td className={`${td} whitespace-nowrap text-[var(--agx-ink)]`}>
                {r.feeBps ?? "—"} bps fee · {r.slippageBps ?? "—"} bps slip
              </td>
              <td className={td} style={{ color: signTone(r.totalReturnPct) }}>
                {formatPct(r.totalReturnPct)}
              </td>
              <td className={`${td} text-[var(--agx-ink-2)]`}>{r.deltaReturnPct !== undefined ? formatPct(r.deltaReturnPct) : "—"}</td>
              <td className={`${td} text-[var(--agx-ink-2)]`}>{r.maxDrawdownPct !== undefined ? `-${Math.abs(r.maxDrawdownPct).toFixed(2)}%` : "—"}</td>
              <td className={td}>{formatUsd(r.feesUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SweepTable({ backtest, onApply }: { backtest: BacktestResponse; onApply: (row: SweepRow) => void }) {
  const rows = backtest.sweep;
  if (!rows) return <p className="text-[13px] text-[var(--agx-ink-3)]">Replaying nearby values…</p>;
  if (rows.length === 0) return <p className="text-[13px] text-[var(--agx-ink-3)]">This strategy has no number the sweep knows how to vary.</p>;
  return (
    <div className="agx-tile-scroll -mx-5 -mb-5 flex-1 overflow-x-auto px-5 pb-5">
      <table className="w-full text-left text-[12.5px] tabular-nums">
        <thead>
          <tr className="border-b border-[var(--agx-hairline)]">
            {["Setting", "Return", "Biggest drop", "Winning", "Trades", ""].map((h, i) => (
              <th key={i} className={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--agx-hairline)]">
          {rows.map((r) => (
            <tr key={r.label} className={r.isCurrent ? "bg-black/[0.035]" : ""}>
              <td className={`${td} whitespace-nowrap font-mono-code text-[12px] text-[var(--agx-ink)]`}>{r.label}</td>
              <td className={td} style={{ color: signTone(r.totalReturnPct) }}>
                {formatPct(r.totalReturnPct)}
              </td>
              <td className={`${td} text-[var(--agx-ink-2)]`}>-{Math.abs(r.maxDrawdownPct).toFixed(2)}%</td>
              <td className={`${td} text-[var(--agx-ink-2)]`}>{r.winRatePct !== undefined ? `${r.winRatePct.toFixed(0)}%` : "—"}</td>
              <td className={td}>{r.trades}</td>
              <td className={`${td} text-right`}>
                {r.isCurrent ? (
                  <span className="text-[11.5px] text-[var(--agx-ink-3)]">Current</span>
                ) : r.paramKey && r.paramValue !== undefined ? (
                  <button type="button" onClick={() => onApply(r)} className="agx-pill inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium text-[var(--agx-ink)]">
                    <Sparkles className="h-3 w-3" /> Use
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Diagnostics({ backtest, check }: { backtest: BacktestResponse; check: CheckStrategyResult | null }) {
  const refusals = [...(check?.refusals ?? []), ...(backtest.refusals ?? [])];
  const warnings = [...(check?.warnings ?? []).map((w) => w.reason), ...(backtest.warnings ?? []).map((w) => (typeof w === "string" ? w : w.reason))];
  const pool = backtest.pool;
  const facts = [
    ["Pool", pool?.name],
    ["Source", pool?.source],
    ["Exchange", pool?.dex],
    ["Pool address", pool?.poolAddress ?? pool?.address],
  ].filter(([, v]) => v) as [string, string][];
  return (
    <div className="space-y-4 text-[12.5px]">
      <p className="flex items-center gap-2 text-[var(--agx-ink)]">
        {refusals.length > 0 ? <AlertTriangle className="h-4 w-4 text-[var(--agx-negative)]" /> : check ? <CheckCircle2 className="h-4 w-4 text-[var(--agx-positive)]" /> : null}
        {refusals.length > 0 ? `The rule check found ${refusals.length} ${refusals.length === 1 ? "problem" : "problems"}` : check ? "The rule check passed" : "The rule check hasn't run for this version yet."}
      </p>
      {refusals.length > 0 && (
        <ul className="space-y-1.5">
          {refusals.map((r, i) => (
            <li key={i} className="rounded-[8px] bg-[var(--agx-negative-soft)] px-3 py-2 text-[var(--agx-negative)]">
              {r.reason}
            </li>
          ))}
        </ul>
      )}
      {warnings.length > 0 && (
        <ul className="space-y-1.5">
          {warnings.map((w, i) => (
            <li key={i} className="rounded-[8px] bg-[var(--agx-warning-soft)] px-3 py-2 text-[var(--agx-ink)]">
              {w}
            </li>
          ))}
        </ul>
      )}
      {facts.length > 0 && (
        <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
          {facts.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="inline text-[var(--agx-ink-3)]">{k}: </dt>
              <dd className={`inline break-all text-[var(--agx-ink)] ${k === "Pool address" ? "font-mono-code text-[11.5px]" : ""}`}>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {(backtest.fidelityGaps ?? []).length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-[var(--agx-ink-2)]">
          {(backtest.fidelityGaps ?? []).map((g, i) => (
            <li key={i}>{typeof g === "string" ? g : (g.detail ?? g.description ?? g.title)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
