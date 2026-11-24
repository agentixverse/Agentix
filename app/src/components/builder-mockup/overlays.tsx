import * as React from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Check, CheckCircle2, Flame, GitCompare, OctagonX, ShieldAlert, SlidersHorizontal, Sparkles, UploadCloud, X } from "lucide-react";

import { cn } from "@/utils";

import {
  COST_SOURCES,
  POLICY_LIMITS,
  SCOUT_COMPARE,
  SWEEP_RESULTS,
  checkStrategy,
  fidelityGapsOf,
  maxLossOfOrb,
  stopPrice,
  testStats,
} from "./data";
import { useBuilder, useNav } from "./state";

const MODAL_EASE = [0.23, 1, 0.32, 1] as const;

function ModalShell({
  open,
  onClose,
  widthClass = "max-w-[680px] w-[calc(100vw-2rem)]",
  testId,
  children,
}: {
  open: boolean;
  onClose: () => void;
  widthClass?: string;
  testId?: string;
  children: React.ReactNode;
}) {
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-[2000] grid place-items-center bg-black/45 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: MODAL_EASE }}
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.2, ease: MODAL_EASE }}
            onClick={(e) => e.stopPropagation()}
            className={cn("max-h-[85vh] overflow-hidden rounded-2xl border bg-card shadow-2xl flex flex-col", widthClass)}
            data-testid={testId}
          >
            {children}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

// ── Review Dialog (Template v7 → v8 proposal, separate from live deployment upgrade) ────────────

export function ReviewDialog() {
  const reviewing = useBuilder((s) => s.reviewing);
  const setReviewing = useBuilder((s) => s.setReviewing);
  const setInsight = useBuilder((s) => s.setInsight);
  const approveTemplateProposal = useBuilder((s) => s.approveTemplateProposal);
  const templateVersion = useBuilder((s) => s.templateVersion);
  const p = useBuilder((s) => s.params);
  const before = { ...p, stopAtr: 2 };
  const after = { ...p, stopAtr: 2.5 };
  const sb = testStats(before);
  const sa = testStats(after);
  const nextV = templateVersion + 1;

  const rows: [string, string, string][] = [
    ["Stop", `2.0 × ATR → $${stopPrice(before).toFixed(2)}`, `2.5 × ATR → $${stopPrice(after).toFixed(2)}`],
    ["Win rate (test)", `${sb.winRate}%`, `${sa.winRate}%`],
    ["Avg P&L per trade", `+${sb.avgPnl}%`, `+${sa.avgPnl}%`],
    ["Max drawdown", `${sb.maxDd}%`, `${sa.maxDd}%`],
    ["Max loss per trade", `≈${maxLossOfOrb(before).toFixed(1)}% of orb`, `≈${maxLossOfOrb(after).toFixed(1)}% of orb`],
  ];

  return (
    <ModalShell open={reviewing} onClose={() => setReviewing(false)} widthClass="w-[720px] max-w-[calc(100vw-2rem)]" testId="review-dialog">
      <div className="flex items-center gap-2 border-b px-5 py-3.5">
        <Sparkles className="size-4 text-primary" />
        <span className="font-semibold">Review proposal: widen the stop</span>
        <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">saves template v{nextV} · live stays on v{templateVersion} until upgraded</span>
        <button type="button" onClick={() => setReviewing(false)} className="ml-auto rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.95]" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="grid grid-cols-2 gap-4 p-5">
        <DiffCard label="Before" tone="before" text={<>Stop <b>2.0 ×</b> ATR under the dip's low: sell held at <b className="tabular-nums">${stopPrice(before).toFixed(2)}</b></>} />
        <DiffCard label="After" tone="after" text={<>Stop <b>2.5 ×</b> ATR under the dip's low: sell held at <b className="tabular-nums">${stopPrice(after).toFixed(2)}</b></>} />
      </div>
      <table className="mx-5 mb-4 w-[calc(100%-2.5rem)] text-[13px]">
        <tbody>
          {rows.map(([k, b, a]) => (
            <tr key={k} className="border-t">
              <td className="py-2 text-muted-foreground">{k}</td>
              <td className="py-2 text-red-500/90 tabular-nums line-through decoration-red-500/40">{b}</td>
              <td className="py-2 font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">{a}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-center gap-2 border-t bg-muted/40 px-5 py-3">
        <span className="text-[12px] text-muted-foreground">Same 6 months of bars. Live deployment upgrades separately.</span>
        <button
          type="button"
          onClick={() => (setReviewing(false), setInsight("later"))}
          className="ml-auto rounded-lg border bg-card px-3 py-1.5 text-[13px] font-semibold transition-[background-color,transform] duration-150 hover:bg-muted/80 active:scale-[0.97]"
        >
          Not now
        </button>
        <button
          type="button"
          data-testid="review-apply"
          onClick={approveTemplateProposal}
          className="rounded-lg bg-primary px-3 py-1.5 text-[13px] font-semibold text-primary-foreground transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97]"
        >
          Approve template v{nextV}
        </button>
      </div>
    </ModalShell>
  );
}

function DiffCard({ label, tone, text }: { label: string; tone: "before" | "after"; text: React.ReactNode }) {
  return (
    <div className={cn("rounded-xl border-2 p-4", tone === "before" ? "border-red-500/30 bg-red-500/[0.04]" : "border-emerald-500/40 bg-emerald-500/[0.05]")}>
      <div className={cn("mb-2 text-[11px] font-semibold tracking-wider uppercase", tone === "before" ? "text-red-500" : "text-emerald-600 dark:text-emerald-400")}>{label}</div>
      <div className="mb-1 text-[11px] text-muted-foreground">1.5·1 Stop / Order</div>
      <p className="text-[14px] leading-relaxed">{text}</p>
    </div>
  );
}

// ── All Studio & Live Safety Modals / Drawers ───────────────────────────────────────────────────

export function BuilderOverlays() {
  const drawer = useBuilder((s) => s.drawer);
  const setDrawer = useBuilder((s) => s.setDrawer);
  const close = React.useCallback(() => setDrawer(null), [setDrawer]);

  return (
    <>
      <ChecksModal open={drawer === "checks"} onClose={close} />
      <FidelityModal open={drawer === "fidelity"} onClose={close} />
      <SweepModal open={drawer === "sweep"} onClose={close} />
      <CompareModal open={drawer === "compare"} onClose={close} />
      <IssuesModal open={drawer === "issues"} onClose={close} />
      <KillModal open={drawer === "kill"} onClose={close} />
      <UndeployModal open={drawer === "undeploy"} onClose={close} />
      <UpgradeModal open={drawer === "upgrade"} onClose={close} />
    </>
  );
}

function ChecksModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = useBuilder((s) => s.params);
  const { go } = useNav();
  const refusals = checkStrategy(p);
  return (
    <ModalShell open={open} onClose={onClose} testId="checks-modal">
      <div className="flex items-center gap-2 border-b px-5 py-3.5">
        <ShieldAlert className="size-4 text-primary" />
        <span className="font-semibold">Composer & door checks (`POST /templates/check`)</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-2.5 overflow-y-auto p-5 text-[13px]">
        {refusals.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-4 py-3 text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="size-4 shrink-0" />
            All schema, stop qualification (overview rule 12 / 9.4f), surface capability, and open-value checks passed. Ready to deploy.
          </div>
        ) : (
          refusals.map((r) => (
            <button
              key={r.code}
              type="button"
              onClick={() => {
                if (r.block) go({ block: r.block, tab: "details", source: undefined, mission: undefined });
                onClose();
              }}
              className={cn(
                "flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-colors hover:bg-muted/50",
                r.severity === "error" ? "border-red-500/40 bg-red-500/[0.04]" : "border-amber-500/40 bg-amber-500/[0.04]",
              )}
            >
              <AlertTriangle className={cn("mt-0.5 size-4 shrink-0", r.severity === "error" ? "text-red-500" : "text-amber-500")} />
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  {r.number ? <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px]">{r.number}</span> : null}
                  <span className="font-mono text-[11.5px] font-semibold">{r.code}</span>
                  <span className="ml-auto text-[11px] text-primary">Jump to block →</span>
                </div>
                <p className="mt-1 text-[12.5px] text-muted-foreground">{r.reason}</p>
              </div>
            </button>
          ))
        )}
      </div>
    </ModalShell>
  );
}

function FidelityModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = useBuilder((s) => s.params);
  const gaps = fidelityGapsOf(p);
  return (
    <ModalShell open={open} onClose={onClose} testId="fidelity-modal">
      <div className="flex items-center gap-2 border-b px-5 py-3.5">
        <AlertTriangle className="size-4 text-amber-500" />
        <span className="font-semibold">Test fidelity gaps & cost sources</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-4 overflow-y-auto p-5 text-[13px]">
        <div>
          <div className="mb-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Fidelity gaps ({gaps.length})</div>
          <ul className="space-y-1.5">
            {gaps.map((g, i) => (
              <li
                key={i}
                className={cn(
                  "rounded-xl border px-3 py-2 text-[12.5px]",
                  g.kind === "disarmed" || g.kind === "warning" ? "border-amber-500/40 bg-amber-500/[0.06]" : "bg-muted/30",
                )}
              >
                {g.text}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <div className="mb-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Cost sources (FILLS_TO_MEASURE = 30)</div>
          <div className="divide-y rounded-xl border">
            {COST_SOURCES.map((c) => (
              <div key={c.name} className="flex items-center justify-between px-3.5 py-2 text-[12.5px]">
                <span className="font-mono font-medium">{c.name}</span>
                <span className="tabular-nums">{c.value}</span>
                <span className={cn("rounded-full px-2 py-0.5 text-[11px]", c.measured ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400" : "bg-amber-500/12 text-amber-600 dark:text-amber-300")}>
                  {c.source}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

function SweepModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const set = useBuilder((s) => s.set);
  return (
    <ModalShell open={open} onClose={onClose} testId="sweep-modal">
      <div className="flex items-center gap-2 border-b px-5 py-3.5">
        <SlidersHorizontal className="size-4 text-primary" />
        <span className="font-semibold">Parameter sweep (ranked · max 256 runs)</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="overflow-y-auto p-5 text-[13px]">
        <table className="w-full text-left text-[12.5px]">
          <thead className="text-[11px] text-muted-foreground uppercase">
            <tr>
              <th className="pb-2">#</th>
              <th className="pb-2">Stop</th>
              <th className="pb-2">RSI</th>
              <th className="pb-2">Target</th>
              <th className="pb-2">Win rate</th>
              <th className="pb-2">Avg P&L</th>
              <th className="pb-2">Max DD</th>
              <th className="pb-2" />
            </tr>
          </thead>
          <tbody className="divide-y">
            {SWEEP_RESULTS.map((r) => (
              <tr key={r.rank} className="hover:bg-muted/40">
                <td className="py-2 font-mono text-muted-foreground">{r.rank}</td>
                <td className="py-2 tabular-nums">{r.stopAtr.toFixed(1)}×</td>
                <td className="py-2 tabular-nums">&lt;{r.rsi}</td>
                <td className="py-2 tabular-nums">{r.targetAtr}×</td>
                <td className="py-2 font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">{r.winRate}%</td>
                <td className="py-2 tabular-nums">+{r.avgPnl}%</td>
                <td className="py-2 text-red-500 tabular-nums">{r.maxDd}%</td>
                <td className="py-2 text-right">
                  <button
                    type="button"
                    onClick={() => {
                      set("stopAtr", r.stopAtr);
                      set("rsi", r.rsi);
                      set("targetAtr", r.targetAtr);
                      onClose();
                    }}
                    className="rounded-md border bg-card px-2 py-1 text-[11px] font-semibold hover:border-primary hover:bg-muted active:scale-[0.97]"
                  >
                    Apply
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ModalShell>
  );
}

function CompareModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const c = SCOUT_COMPARE;
  const rows: [string, string, string][] = [
    ["Trades", String(c.withoutScout.trades), String(c.withScout.trades)],
    ["Win rate", `${c.withoutScout.winRate}%`, `${c.withScout.winRate}%`],
    ["Avg P&L / trade", `+${c.withoutScout.avgPnl}%`, `+${c.withScout.avgPnl}%`],
    ["Max drawdown", `${c.withoutScout.maxDd}%`, `${c.withScout.maxDd}%`],
    ["Avg size", c.withoutScout.avgSize, c.withScout.avgSize],
  ];
  return (
    <ModalShell open={open} onClose={onClose} testId="compare-modal">
      <div className="flex items-center gap-2 border-b px-5 py-3.5">
        <GitCompare className="size-4 text-primary" />
        <span className="font-semibold">Scout comparison (`POST /deployments/{c.deploymentId}/compare`)</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-4 p-5 text-[13px]">
        <p className="rounded-xl border border-primary/30 bg-primary/[0.05] px-3.5 py-2.5 text-[12.5px]">{c.verdict}</p>
        <table className="w-full text-[13px]">
          <thead className="text-left text-[11px] text-muted-foreground uppercase">
            <tr>
              <th className="pb-2">Metric ({c.bars.toLocaleString()} bars)</th>
              <th className="pb-2">Without scout (`scout_pass`)</th>
              <th className="pb-2">With recorded scout</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map(([k, wo, wi]) => (
              <tr key={k}>
                <td className="py-2 text-muted-foreground">{k}</td>
                <td className="py-2 tabular-nums">{wo}</td>
                <td className="py-2 font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">{wi}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ModalShell>
  );
}

function IssuesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const issues = useBuilder((s) => s.issues);
  const resolveIssue = useBuilder((s) => s.resolveIssue);
  return (
    <ModalShell open={open} onClose={onClose} testId="issues-modal">
      <div className="flex items-center gap-2 border-b px-5 py-3.5">
        <AlertTriangle className="size-4 text-amber-500" />
        <span className="font-semibold">Reconciliation & live issues</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-3 overflow-y-auto p-5 text-[13px]">
        {issues.map((it) => (
          <div key={it.id} className="rounded-xl border p-3.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10.5px] text-muted-foreground">#{it.id} · {it.at}</span>
              <span className="font-semibold">{it.title}</span>
              {it.resolved ? (
                <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                  <Check className="size-3" /> {it.resolved}
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-[12.5px] text-muted-foreground">{it.summary}</p>
            {!it.resolved ? (
              <div className="mt-2.5 flex flex-wrap gap-2">
                {it.kind === "foreign_position" ? (
                  <>
                    <button
                      type="button"
                      onClick={() => resolveIssue(it.id, "Adopted into mission")}
                      className="rounded-lg bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground active:scale-[0.97]"
                    >
                      Adopt position
                    </button>
                    <button
                      type="button"
                      onClick={() => resolveIssue(it.id, "Left outside care")}
                      className="rounded-lg border px-2.5 py-1 text-[12px] font-semibold hover:bg-muted active:scale-[0.97]"
                    >
                      Leave outside care
                    </button>
                  </>
                ) : null}
                {it.kind === "balance_drift" ? (
                  <button
                    type="button"
                    onClick={() => resolveIssue(it.id, "Balances accepted")}
                    className="rounded-lg bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground active:scale-[0.97]"
                  >
                    Accept balances
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => resolveIssue(it.id, "Dismissed")}
                  className="rounded-lg border px-2.5 py-1 text-[12px] font-semibold text-muted-foreground hover:bg-muted active:scale-[0.97]"
                >
                  Dismiss
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </ModalShell>
  );
}

function KillModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const kills = useBuilder((s) => s.kills);
  const raiseKill = useBuilder((s) => s.raiseKill);
  const liftKill = useBuilder((s) => s.liftKill);
  const [scope, setScope] = React.useState<"deployment" | "orb" | "sector">("deployment");
  const [mode, setMode] = React.useState<"reduce" | "flatten">("reduce");
  const [reason, setReason] = React.useState("Manual operator halt");

  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[540px] max-w-[calc(100vw-2rem)]" testId="kill-modal">
      <div className="flex items-center gap-2 border-b px-5 py-3.5">
        <OctagonX className="size-4 text-red-500" />
        <span className="font-semibold">Kill switch & standing kills</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-4 p-5 text-[13px]">
        <div className="grid grid-cols-2 gap-3 text-[12px]">
          <div className="rounded-xl border bg-muted/30 p-3">
            <div className="text-[10.5px] font-semibold text-muted-foreground uppercase">Tradespace max at risk</div>
            <div className="mt-1 font-outfit text-lg font-medium tabular-nums">
              ${POLICY_LIMITS.currentAtRiskUsd} / ${POLICY_LIMITS.tradespaceMaxAtRiskUsd.toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl border bg-muted/30 p-3">
            <div className="text-[10.5px] font-semibold text-muted-foreground uppercase">Sector reserve floor</div>
            <div className="mt-1 font-outfit text-lg font-medium tabular-nums">
              ${POLICY_LIMITS.orbFreeUsd.toLocaleString()} free (floor ${POLICY_LIMITS.sectorReserveFloorUsd.toLocaleString()})
            </div>
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-red-500/30 bg-red-500/[0.03] p-3.5">
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-[12px]">
              <span className="text-[11px] font-semibold text-muted-foreground uppercase">Scope</span>
              <select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-medium">
                <option value="deployment">This deployment</option>
                <option value="orb">Orb Main</option>
                <option value="sector">Main sector</option>
              </select>
            </label>
            <label className="space-y-1 text-[12px]">
              <span className="text-[11px] font-semibold text-muted-foreground uppercase">Effect</span>
              <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)} className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-medium">
                <option value="reduce">Reduce (no new entries)</option>
                <option value="flatten">Flatten (close all open)</option>
              </select>
            </label>
          </div>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full rounded-lg border bg-background px-3 py-1.5 text-[12.5px] outline-none focus:border-red-500"
            placeholder="Reason (logged in journal)…"
          />
          <button
            type="button"
            onClick={() => raiseKill({ scope, mode, reason: reason.trim() || "Manual kill" })}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-[13px] font-semibold text-white transition-[opacity,transform] hover:opacity-90 active:scale-[0.98]"
          >
            <Flame className="size-4" /> Raise {mode} kill on {scope}
          </button>
        </div>

        {kills.length > 0 ? (
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-muted-foreground uppercase">Standing kills ({kills.length})</div>
            {kills.map((k) => (
              <div key={k.id} className="flex items-center justify-between rounded-xl border border-red-500/40 bg-red-500/[0.06] px-3 py-2 text-[12px]">
                <div>
                  <span className="font-semibold capitalize">{k.scope} · {k.mode}</span>
                  <div className="text-muted-foreground">{k.reason} ({k.at})</div>
                </div>
                <button
                  type="button"
                  onClick={() => liftKill(k.id)}
                  className="rounded-lg border bg-card px-2.5 py-1 font-semibold hover:bg-muted active:scale-[0.97]"
                >
                  Lift kill
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </ModalShell>
  );
}

function UndeployModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const setDeploymentStatus = useBuilder((s) => s.setDeploymentStatus);
  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[460px] max-w-[calc(100vw-2rem)]" testId="undeploy-modal">
      <div className="flex items-center gap-2 border-b px-5 py-3.5">
        <span className="font-semibold">Undeploy SOL pullback</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-3 p-5 text-[13px]">
        <p className="text-muted-foreground">Mission #41 holds 2.5 SOL with a resting stop at the venue. Choose how to handle open positions (`POST /deployments/:id/undeploy`).</p>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => (setDeploymentStatus("undeployed"), onClose())}
            className="rounded-xl border p-3 text-left transition-colors hover:bg-muted active:scale-[0.98]"
          >
            <div className="font-semibold">Keep open positions</div>
            <div className="mt-0.5 text-[11.5px] text-muted-foreground">Stop exploring; existing resting stops stay active.</div>
          </button>
          <button
            type="button"
            onClick={() => (setDeploymentStatus("undeployed"), onClose())}
            className="rounded-xl border border-red-500/40 bg-red-500/[0.04] p-3 text-left transition-colors hover:bg-red-500/[0.08] active:scale-[0.98]"
          >
            <div className="font-semibold text-red-600 dark:text-red-400">Close & undeploy</div>
            <div className="mt-0.5 text-[11.5px] text-muted-foreground">Cancel stops and market-sell held positions.</div>
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

function UpgradeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const templateVersion = useBuilder((s) => s.templateVersion);
  const liveVersion = useBuilder((s) => s.liveVersion);
  const upgradeLiveDeployment = useBuilder((s) => s.upgradeLiveDeployment);
  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[480px] max-w-[calc(100vw-2rem)]" testId="upgrade-modal">
      <div className="flex items-center gap-2 border-b px-5 py-3.5">
        <UploadCloud className="size-4 text-primary" />
        <span className="font-semibold">Upgrade live deployment (v{liveVersion} → v{templateVersion})</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-3 p-5 text-[13px]">
        <p className="text-muted-foreground">
          Template v{templateVersion} is saved and checked. Upgrading (`POST /deployments/:id/upgrade/approve`) applies v{templateVersion} to new explorations without disrupting open mission #41.
        </p>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-lg border px-3 py-1.5 font-semibold hover:bg-muted active:scale-[0.97]">
            Hold on v{liveVersion}
          </button>
          <button
            type="button"
            onClick={upgradeLiveDeployment}
            className="rounded-lg bg-primary px-3 py-1.5 font-semibold text-primary-foreground hover:opacity-90 active:scale-[0.97]"
          >
            Approve live upgrade to v{templateVersion}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
