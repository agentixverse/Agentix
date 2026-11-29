import * as React from "react";
import { createPortal } from "react-dom";
import { Link } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  Braces,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Flame,
  GitCompare,
  OctagonX,
  Rocket,
  ShieldAlert,
  SlidersHorizontal,
  UploadCloud,
  X,
} from "lucide-react";

import { getApiErrorMessage } from "@/api/client";
import {
  approveDeploymentRequest,
  approveUpgradeRequest,
  asUndeployQuestion,
  compareDeploymentRequest,
  createDeploymentRequest,
  holdUpgradeRequest,
  undeployDeploymentRequest,
  type HostDeployment,
} from "@/api/hooks/use-deployments";
import {
  acceptBalancesRequest,
  issueDismissRequest,
  type IssueRow,
} from "@/api/hooks/use-issues";
import type { SectorKill } from "@/api/hooks/use-orbs";
import { createTemplateRequest, type CheckAnswer } from "@/api/hooks/use-templates";
import type { TestView } from "@/api/hooks/use-tests";
import type { Orb } from "@/types/orb";
import type { UndeployRefusal } from "@/types/deployment";
import { cn } from "@/utils";

import { buildKillScope, buildTradePayload, liftSectorKillRequest, raiseSectorKillRequest } from "./api-extra";
import { primaryBarInterval, primaryOrbCapability, walkStrategyTree, type BuilderNav, type StrategyDoc } from "./types";

export type LiveModalKind = null | "checks" | "json" | "fidelity" | "sweep" | "compare" | "deploy" | "upgrade" | "undeploy" | "kill" | "issues";

const MODAL_EASE = [0.23, 1, 0.32, 1] as const;

function ModalShell({
  open,
  onClose,
  widthClass = "w-[640px] max-w-[calc(100vw-2rem)]",
  children,
}: {
  open: boolean;
  onClose: () => void;
  widthClass?: string;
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
          className="fixed inset-0 z-[2000] grid place-items-center bg-black/50 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: MODAL_EASE }}
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.97 }}
            transition={{ duration: 0.2, ease: MODAL_EASE }}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "flex max-h-[85vh] flex-col overflow-hidden rounded-2xl bg-card ring-1 ring-inset ring-border shadow-2xl",
              widthClass,
            )}
          >
            {children}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

export function LiveOverlays({
  modal,
  onClose,
  doc,
  nav,
  check,
  testView,
  sectorId,
  versionId,
  deployment,
  orbs,
  selectedOrbId,
  kills,
  issues,
  onRefreshLive,
  onDeployed,
}: {
  modal: LiveModalKind;
  onClose: () => void;
  doc: StrategyDoc;
  nav: BuilderNav;
  check: CheckAnswer | null;
  testView: TestView | null;
  sectorId?: number;
  versionId?: number;
  deployment: HostDeployment | null;
  orbs: Orb[];
  selectedOrbId?: number;
  kills: SectorKill[];
  issues: IssueRow[];
  onRefreshLive: () => void;
  onDeployed: (d: HostDeployment) => void;
}) {
  return (
    <>
      <ChecksModal open={modal === "checks"} onClose={onClose} doc={doc} check={check} nav={nav} />
      <JsonModal open={modal === "json"} onClose={onClose} doc={doc} />
      <FidelityModal open={modal === "fidelity"} onClose={onClose} testView={testView} />
      <SweepModal open={modal === "sweep"} onClose={onClose} testView={testView} />
      <CompareModal open={modal === "compare"} onClose={onClose} deployment={deployment} />
      <DeployModal
        open={modal === "deploy"}
        onClose={onClose}
        doc={doc}
        check={check}
        versionId={versionId}
        orbs={orbs}
        selectedOrbId={selectedOrbId}
        onDeployed={onDeployed}
      />
      <UpgradeModal open={modal === "upgrade"} onClose={onClose} deployment={deployment} onRefreshLive={onRefreshLive} />
      <UndeployModal open={modal === "undeploy"} onClose={onClose} deployment={deployment} onRefreshLive={onRefreshLive} />
      <KillModal open={modal === "kill"} onClose={onClose} sectorId={sectorId} deployment={deployment} selectedOrbId={selectedOrbId} kills={kills} onRefreshLive={onRefreshLive} />
      <IssuesModal open={modal === "issues"} onClose={onClose} issues={issues} onRefreshLive={onRefreshLive} />
    </>
  );
}

function ChecksModal({ open, onClose, doc, check, nav }: { open: boolean; onClose: () => void; doc: StrategyDoc; check: CheckAnswer | null; nav: BuilderNav }) {
  const flat = React.useMemo(() => walkStrategyTree(doc.tree), [doc.tree]);
  const refusals = check?.refusals ?? [];
  return (
    <ModalShell open={open} onClose={onClose}>
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <ShieldAlert className="size-4 text-primary" />
        <span className="font-outfit text-sm font-semibold">Live composer check</span>
        <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          POST /templates/check
        </span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-2.5 overflow-y-auto p-5 text-[13px]">
        {check?.passed ? (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-4 py-3 text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="size-4 shrink-0" />
            All schema, stop qualification, and installed surface checks passed.
          </div>
        ) : refusals.length === 0 ? (
          <p className="text-muted-foreground">Waiting for check response…</p>
        ) : (
          refusals.map((r, idx) => {
            const target = flat.find((p) => p.number === r.block || p.pointer === r.pointer);
            return (
              <button
                key={`${r.code}-${idx}`}
                type="button"
                onClick={() => {
                  if (target) nav.go({ block: target.id, tab: "details", source: undefined, mission: undefined });
                  onClose();
                }}
                className="flex w-full items-start gap-3 rounded-xl border border-red-500/40 bg-red-500/[0.04] p-3.5 text-left transition-colors hover:bg-muted/50"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-500" />
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    {r.block ? <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px]">{r.block}</span> : null}
                    <span className="font-mono text-[11.5px] font-semibold">{r.code}</span>
                    {target ? <span className="ml-auto text-[11px] text-primary">Jump to block →</span> : null}
                  </div>
                  <p className="mt-1 text-[12px] text-muted-foreground">{r.reason}</p>
                </div>
              </button>
            );
          })
        )}
      </div>
    </ModalShell>
  );
}

function formatCostValue(key: string, val: unknown): string | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  if (key.endsWith("_bps")) return `${val.toLocaleString()} bps`;
  if (key.endsWith("_ms")) return `${val.toLocaleString()} ms`;
  return val.toLocaleString();
}

function FidelityModal({ open, onClose, testView }: { open: boolean; onClose: () => void; testView: TestView | null }) {
  const report = (testView?.report ?? null) as Record<string, unknown> | null;
  const gaps = Array.isArray(report?.fidelity_gaps) ? (report.fidelity_gaps as string[]) : [];
  const costSources = (report?.cost_sources && typeof report.cost_sources === "object" ? report.cost_sources : {}) as Record<string, string>;
  const costs = (report?.costs && typeof report.costs === "object" ? report.costs : {}) as Record<string, unknown>;
  const costKeys = Array.from(new Set([...Object.keys(costSources), ...Object.keys(costs)]));
  return (
    <ModalShell open={open} onClose={onClose}>
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <AlertTriangle className="size-4 text-amber-500" />
        <span className="font-outfit text-sm font-semibold">Studio fidelity gaps &amp; cost sources</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-4 overflow-y-auto p-5 text-[13px]">
        {!report ? (
          <p className="text-muted-foreground">Run a Studio test to inspect its reported fidelity gaps and cost sources.</p>
        ) : (
          <>
            <div>
              <div className="mb-2 text-[11px] font-semibold text-muted-foreground uppercase">Fidelity gaps ({gaps.length})</div>
              {gaps.length === 0 ? (
                <p className="text-[12px] text-muted-foreground">None reported.</p>
              ) : (
                <ul className="space-y-1.5">
                  {gaps.map((g, i) => (
                    <li key={i} className="rounded-xl border border-amber-500/35 bg-amber-500/[0.05] px-3 py-2 text-[12.5px]">
                      {g}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <div className="mb-2 text-[11px] font-semibold text-muted-foreground uppercase">Cost assumptions & sources</div>
              <div className="divide-y rounded-xl border">
                {costKeys.length === 0 ? (
                  <div className="px-3.5 py-2 text-[12px] text-muted-foreground">No cost source breakdown in this report.</div>
                ) : (
                  costKeys.map((k) => {
                    const formatted = formatCostValue(k, costs[k]);
                    const source = costSources[k];
                    return (
                      <div key={k} className="flex items-center justify-between gap-3 px-3.5 py-2 text-[12.5px]">
                        <span className="font-mono font-medium">{k}</span>
                        <div className="flex items-center gap-2 text-right">
                          {formatted ? <span className="font-mono font-semibold tabular-nums">{formatted}</span> : null}
                          {source ? <span className="text-muted-foreground">· {String(source)}</span> : null}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </ModalShell>
  );
}

function SweepModal({ open, onClose, testView }: { open: boolean; onClose: () => void; testView: TestView | null }) {
  const report = (testView?.report ?? null) as Record<string, unknown> | null;
  const ranked = Array.isArray(report?.ranked) ? (report.ranked as Record<string, unknown>[]) : [];
  return (
    <ModalShell open={open} onClose={onClose}>
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <SlidersHorizontal className="size-4 text-primary" />
        <span className="font-outfit text-sm font-semibold">Parameter sweep results</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="overflow-y-auto p-5 text-[13px]">
        {ranked.length === 0 ? (
          <p className="text-muted-foreground">No ranked sweep runs in the current test report. Launch a test with parameter `sweep` ranges via `POST /tests`.</p>
        ) : (
          <pre className="rounded-xl border bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">{JSON.stringify(ranked.slice(0, 20), null, 2)}</pre>
        )}
      </div>
    </ModalShell>
  );
}

function CompareModal({ open, onClose, deployment }: { open: boolean; onClose: () => void; deployment: HostDeployment | null }) {
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<unknown>(null);
  const [error, setError] = React.useState<string | null>(null);

  const runCompare = async () => {
    if (!deployment) return;
    setBusy(true);
    setError(null);
    try {
      const to = Date.now();
      const from = to - 7 * 24 * 3_600_000;
      const res = await compareDeploymentRequest(deployment.id, { from, to });
      setResult(res);
    } catch (err) {
      setError(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose}>
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <GitCompare className="size-4 text-primary" />
        <span className="font-outfit text-sm font-semibold">Scout comparison</span>
        <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          POST /deployments/:id/compare
        </span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-3 overflow-y-auto p-5 text-[13px]">
        {!deployment ? (
          <p className="text-muted-foreground">Deploy this strategy first to compare recorded scout decisions against a `scout_pass` baseline.</p>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Deployment #{deployment.id} · last 7 days</span>
              <button
                type="button"
                disabled={busy}
                onClick={runCompare}
                className="rounded-lg bg-primary px-3 py-1.5 text-[12px] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-40"
              >
                {busy ? "Running…" : "Run comparison"}
              </button>
            </div>
            {error ? <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-[12px] text-red-600 dark:text-red-300">{error}</div> : null}
            {result ? <pre className="rounded-xl border bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">{JSON.stringify(result, null, 2)}</pre> : null}
          </>
        )}
      </div>
    </ModalShell>
  );
}

function DeployModal({
  open,
  onClose,
  doc,
  check,
  versionId,
  orbs,
  selectedOrbId,
  onDeployed,
}: {
  open: boolean;
  onClose: () => void;
  doc: StrategyDoc;
  check: CheckAnswer | null;
  versionId?: number;
  orbs: Orb[];
  selectedOrbId?: number;
  onDeployed: (d: HostDeployment) => void;
}) {
  const [orbId, setOrbId] = React.useState<number>(selectedOrbId ?? orbs[0]?.id ?? 0);
  const [secondaryOrbId, setSecondaryOrbId] = React.useState<number>(0);
  const [pending, setPending] = React.useState<HostDeployment | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) {
      setPending(null);
      setError(null);
    }
  }, [open]);

  React.useEffect(() => {
    if (selectedOrbId) setOrbId(selectedOrbId);
    else if (orbs[0]?.id && !orbId) setOrbId(orbs[0].id);
  }, [selectedOrbId, orbs, orbId]);

  const orb = orbs.find((o) => o.id === orbId);
  const secondaryOrb = secondaryOrbId ? orbs.find((o) => o.id === secondaryOrbId) : undefined;
  const orbNotReady = orb && (orb.state !== "connected" || !!orb.last_error);
  const secondaryOrbs = orbs.filter((o) => o.id !== orbId);

  const ensureVersionId = async (): Promise<number> => {
    if (versionId) return versionId;
    const saved = await createTemplateRequest({ name: doc.name, file: doc });
    return saved.version_id;
  };

  const handleCreate = async () => {
    if (!orbId) return;
    setBusy(true);
    setError(null);
    try {
      const resolvedVersionId = await ensureVersionId();
      const trade = primaryOrbCapability(doc);
      const created = await createDeploymentRequest({
        command_id: `dep:${crypto.randomUUID()}`,
        version_id: resolvedVersionId,
        orb_id: orbId,
        interval: primaryBarInterval(doc),
        trade: trade ? buildTradePayload(trade) : undefined,
        file: JSON.stringify(doc),
      });
      setPending(created);
    } catch (err) {
      setError(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };

  const handleLaunchFreestyle = async () => {
    if (!orbId) return;
    setBusy(true);
    setError(null);
    try {
      const resolvedVersionId = await ensureVersionId();
      const trade = primaryOrbCapability(doc);
      const targetOrbIds = secondaryOrbId && secondaryOrbId !== orbId ? [orbId, secondaryOrbId] : [orbId];
      let firstApproved: HostDeployment | null = null;
      for (const targetOrb of targetOrbIds) {
        const created = await createDeploymentRequest({
          command_id: `dep:${crypto.randomUUID()}`,
          version_id: resolvedVersionId,
          orb_id: targetOrb,
          interval: primaryBarInterval(doc),
          trade: trade ? buildTradePayload(trade) : undefined,
          file: JSON.stringify(doc),
        });
        const approved = await approveDeploymentRequest(created.id, created.values_hash);
        if (!firstApproved) firstApproved = approved;
      }
      if (firstApproved) {
        onDeployed(firstApproved);
        setPending(null);
        onClose();
      }
    } catch (err) {
      setError(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const approved = await approveDeploymentRequest(pending.id, pending.values_hash);
      onDeployed(approved);
      setPending(null);
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[520px] max-w-[calc(100vw-2rem)]">
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <Rocket className="size-4 text-primary" />
        <span className="font-outfit text-sm font-semibold">Deploy &amp; approve strategy</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-3.5 p-5 text-[13px]">
        {/* Pre-Deploy Protection Posture Banner */}
        {(check?.protection?.length || check?.warnings?.length) ? (
          <div className="space-y-2" data-testid="pre-deploy-protection-banner">
            {(check?.protection ?? []).map((p) => {
              const isVenue = p.survives_offline;
              const isNone = p.posture === "none";
              return (
                <div
                  key={`${p.entry_block}-${p.via}`}
                  className={cn(
                    "rounded-xl border p-3 text-[12px]",
                    isNone
                      ? "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300"
                      : isVenue
                        ? "border-emerald-500/35 bg-emerald-500/[0.07] text-emerald-800 dark:text-emerald-200"
                        : "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200",
                  )}
                >
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span>
                      {isNone
                        ? `Entry ${p.entry_block} (${p.via}): Unprotected`
                        : isVenue
                          ? `Entry ${p.entry_block} (${p.via}): Venue-held stop · survives offline`
                          : `Entry ${p.entry_block} (${p.via}): Harness-managed exit only · Agentix must stay online`}
                    </span>
                    <span className="rounded px-1.5 py-0.5 font-mono text-[10px] uppercase bg-background/60">
                      {p.posture.replace(/_/g, " ")}
                    </span>
                  </div>
                  {p.venue_stop_block ? (
                    <div className="mt-1 text-[11px] opacity-85">
                      Venue stop block <code className="font-mono">{p.venue_stop_block}</code>
                      {p.venue_stop_updates_on ? ` · trails on ${p.venue_stop_updates_on}` : ""}
                      {p.harness_exit_blocks?.length ? ` · + ${p.harness_exit_blocks.length} harness exit(s)` : ""}
                    </div>
                  ) : null}
                </div>
              );
            })}
            {(check?.warnings ?? []).map((w, idx) => (
              <div
                key={`${w.code}-${idx}`}
                className={cn(
                  "flex items-start gap-2 rounded-xl border p-2.5 text-[11.5px]",
                  w.severity === "warning"
                    ? "border-amber-500/35 bg-amber-500/[0.08] text-amber-800 dark:text-amber-200"
                    : "border-border bg-muted/40 text-muted-foreground",
                )}
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <div>
                  <span className="font-mono text-[10.5px] font-semibold">{w.code}</span>
                  {w.block ? <span className="ml-1 font-mono text-[10.5px] opacity-75">({w.block})</span> : null}
                  <div className="mt-0.5">{w.reason}</div>
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {!pending ? (
          <>
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-muted-foreground uppercase">Primary orb</span>
              <select
                value={orbId}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setOrbId(next);
                  if (secondaryOrbId === next) setSecondaryOrbId(0);
                }}
                className="w-full rounded-lg border bg-background px-2.5 py-2 text-[12.5px] font-medium outline-none"
                data-testid="deploy-primary-orb-select"
              >
                {orbs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({o.network} · {o.state})
                  </option>
                ))}
              </select>
            </label>
            {secondaryOrbs.length > 0 ? (
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-muted-foreground uppercase">Secondary orb (optional — multi-orb)</span>
                <select
                  value={secondaryOrbId}
                  onChange={(e) => setSecondaryOrbId(Number(e.target.value))}
                  className="w-full rounded-lg border bg-background px-2.5 py-2 text-[12.5px] font-medium outline-none"
                  data-testid="deploy-secondary-orb-select"
                >
                  <option value={0}>None (single orb)</option>
                  {secondaryOrbs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} ({o.network} · {o.state})
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {secondaryOrb ? (
              <div className="rounded-xl border border-primary/25 bg-primary/5 p-2.5 text-[12px] text-muted-foreground">
                Multi-orb launch: will deploy across <b>{orb?.name}</b> and <b>{secondaryOrb.name}</b>.
              </div>
            ) : null}
            {orbNotReady && orb ? (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-[12px] text-amber-800 dark:text-amber-200">
                Orb <b>{orb.name}</b> is currently <b>{orb.state}</b>.{" "}
                <Link to="/observatory/orbs/$orbId" params={{ orbId: String(orb.id) }} className="inline-flex items-center gap-1 font-semibold text-primary underline">
                  Connect orb / set API keys <ExternalLink className="size-3" />
                </Link>
              </div>
            ) : null}
            {!versionId ? (
              <div className="rounded-xl border border-border bg-muted/40 p-2.5 text-[12px] text-muted-foreground">
                Draft strategy will be saved automatically on launch.
              </div>
            ) : null}
            {error ? <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-[12px] text-red-600 dark:text-red-300">{error}</div> : null}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={onClose} className="rounded-xl border border-border/80 bg-card px-3.5 py-2 text-xs font-medium transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.97]">
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !orbId}
                onClick={handleCreate}
                className="rounded-xl border border-border/80 bg-card px-3.5 py-2 text-xs font-medium transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.97] disabled:opacity-40"
              >
                {busy ? "Staging…" : "Stage for approval"}
              </button>
              <button
                type="button"
                disabled={busy || !orbId}
                onClick={handleLaunchFreestyle}
                className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),0_6px_16px_-6px_oklch(0.64_0.17_36/0.45)] transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] disabled:opacity-40"
                data-testid="deploy-launch-freestyle-submit"
              >
                {busy ? "Deploying…" : secondaryOrb ? "Deploy across 2 orbs" : "Deploy & approve"}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="rounded-xl border bg-muted/30 p-3.5 text-[12.5px]">
              <div className="font-semibold">Deployment #{pending.id} awaiting approval</div>
              <div className="mt-1 font-mono text-[11px] text-muted-foreground break-all">values_hash: {pending.values_hash}</div>
              <div className="mt-1 text-[12px] text-muted-foreground">Interval: {pending.interval} · Orb #{pending.orb_id}</div>
            </div>
            {error ? <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-[12px] text-red-600 dark:text-red-300">{error}</div> : null}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPending(null)} className="rounded-xl border border-border/80 bg-card px-3.5 py-2 text-xs font-medium transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.97]">
                Back
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleApprove}
                className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),0_6px_16px_-6px_oklch(0.64_0.17_36/0.45)] transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] disabled:opacity-40"
              >
                {busy ? "Approving…" : "Approve & go live"}
              </button>
            </div>
          </>
        )}
      </div>
    </ModalShell>
  );
}

function UpgradeModal({ open, onClose, deployment, onRefreshLive }: { open: boolean; onClose: () => void; deployment: HostDeployment | null; onRefreshLive: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const handleUpgrade = async () => {
    if (!deployment) return;
    setBusy(true);
    setError(null);
    try {
      const held = await holdUpgradeRequest(deployment.id, deployment.upgrade?.version);
      const hash = held.pending_upgrade?.hash ?? held.values_hash;
      await approveUpgradeRequest(deployment.id, hash);
      onRefreshLive();
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[480px] max-w-[calc(100vw-2rem)]">
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <UploadCloud className="size-4 text-primary" />
        <span className="font-outfit text-sm font-semibold">Upgrade live deployment #{deployment?.id}</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-3 p-5 text-[13px]">
        <p className="text-muted-foreground">
          Hold and approve upgrade to version <b>{deployment?.upgrade?.version ?? "latest"}</b> (`POST /deployments/:id/upgrade` + `upgrade/approve`).
        </p>
        {error ? <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-[12px] text-destructive">{error}</div> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-xl border border-border/80 bg-card px-3.5 py-2 text-xs font-medium transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.97]">
            Cancel
          </button>
          <button type="button" disabled={busy} onClick={handleUpgrade} className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),0_6px_16px_-6px_oklch(0.64_0.17_36/0.45)] transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] disabled:opacity-40">
            {busy ? "Upgrading…" : "Approve live upgrade"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

function UndeployModal({ open, onClose, deployment, onRefreshLive }: { open: boolean; onClose: () => void; deployment: HostDeployment | null; onRefreshLive: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [question, setQuestion] = React.useState<UndeployRefusal | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const attempt = async (close?: boolean) => {
    if (!deployment) return;
    setBusy(true);
    setError(null);
    try {
      await undeployDeploymentRequest(deployment.id, close);
      setQuestion(null);
      onRefreshLive();
      onClose();
    } catch (err) {
      const q = asUndeployQuestion(err);
      if (q) setQuestion(q);
      else setError(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[480px] max-w-[calc(100vw-2rem)]">
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <span className="font-outfit text-sm font-semibold">Undeploy deployment #{deployment?.id}</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-3 p-5 text-[13px]">
        {question ? (
          <>
            <p className="text-foreground">{question.message}</p>
            <div className="grid grid-cols-2 gap-2.5">
              <button type="button" disabled={busy} onClick={() => attempt(false)} className="rounded-xl border border-border/80 bg-card p-3 text-left transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.97]">
                <div className="font-semibold">Keep managed</div>
                <div className="mt-0.5 text-[11.5px] text-muted-foreground">Stop exploring; existing stops stay active.</div>
              </button>
              <button type="button" disabled={busy} onClick={() => attempt(true)} className="rounded-xl border border-destructive/40 bg-destructive/[0.04] p-3 text-left transition-[background-color,transform] duration-150 hover:bg-destructive/[0.08] active:scale-[0.97]">
                <div className="font-semibold text-destructive">Close now</div>
                <div className="mt-0.5 text-[11.5px] text-muted-foreground">Close open missions and stop deployment.</div>
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="text-muted-foreground">Stop new explorations for deployment #{deployment?.id}. If positions are open, the host will ask how to handle them.</p>
            {error ? <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-[12px] text-destructive">{error}</div> : null}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className="rounded-xl border border-border/80 bg-card px-3.5 py-2 text-xs font-medium transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.97]">
                Cancel
              </button>
              <button type="button" disabled={busy || !deployment} onClick={() => attempt(undefined)} className="rounded-xl bg-destructive px-4 py-2 text-xs font-semibold text-destructive-foreground transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] disabled:opacity-40">
                {busy ? "Stopping…" : "Undeploy"}
              </button>
            </div>
          </>
        )}
      </div>
    </ModalShell>
  );
}

function KillModal({
  open,
  onClose,
  sectorId,
  deployment,
  selectedOrbId,
  kills,
  onRefreshLive,
}: {
  open: boolean;
  onClose: () => void;
  sectorId?: number;
  deployment: HostDeployment | null;
  selectedOrbId?: number;
  kills: SectorKill[];
  onRefreshLive: () => void;
}) {
  const [scopeKind, setScopeKind] = React.useState<"sector" | "orb" | "strategy">(deployment ? "strategy" : "sector");
  const [level, setLevel] = React.useState<"reduce" | "flatten">("reduce");
  const [why, setWhy] = React.useState("Manual operator halt");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleRaise = async () => {
    if (!sectorId) return;
    setBusy(true);
    setError(null);
    try {
      const scope = buildKillScope(scopeKind, { sectorId, orbId: selectedOrbId, deploymentId: deployment?.id });
      await raiseSectorKillRequest(sectorId, { scope, level, why: why.trim() || "Manual kill" });
      onRefreshLive();
    } catch (err) {
      setError(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };

  const handleLift = async (id: string) => {
    if (!sectorId) return;
    setBusy(true);
    try {
      await liftSectorKillRequest(sectorId, id);
      onRefreshLive();
    } catch (err) {
      setError(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[540px] max-w-[calc(100vw-2rem)]">
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <OctagonX className="size-4 text-destructive" />
        <span className="font-outfit text-sm font-semibold">Kill switch &amp; standing kills</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-4 overflow-y-auto p-5 text-[13px]">
        <div className="space-y-3 rounded-xl border border-red-500/30 bg-red-500/[0.03] p-3.5">
          <div className="grid grid-cols-2 gap-2 text-[12px]">
            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-muted-foreground uppercase">Scope</span>
              <select value={scopeKind} onChange={(e) => setScopeKind(e.target.value as typeof scopeKind)} className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-medium">
                {deployment ? <option value="strategy">Strategy / Deployment #{deployment.id}</option> : null}
                {selectedOrbId ? <option value="orb">Orb #{selectedOrbId}</option> : null}
                <option value="sector">Whole sector</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-semibold text-muted-foreground uppercase">Level</span>
              <select value={level} onChange={(e) => setLevel(e.target.value as typeof level)} className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-medium">
                <option value="reduce">Reduce (no new entries)</option>
                <option value="flatten">Flatten (close all open)</option>
              </select>
            </label>
          </div>
          <input value={why} onChange={(e) => setWhy(e.target.value)} className="w-full rounded-lg border bg-background px-3 py-1.5 text-[12.5px] outline-none focus:border-red-500" />
          {error ? <div className="text-[12px] text-red-600">{error}</div> : null}
          <button
            type="button"
            disabled={busy || !sectorId}
            onClick={handleRaise}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-[13px] font-semibold text-white hover:opacity-90 disabled:opacity-40"
          >
            <Flame className="size-4" /> Raise {level} kill
          </button>
        </div>

        {kills.length > 0 ? (
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-muted-foreground uppercase">Standing kills ({kills.length})</div>
            {kills.map((k) => (
              <div key={k.id} className="flex items-center justify-between rounded-xl border border-red-500/40 bg-red-500/[0.06] px-3 py-2 text-[12px]">
                <div>
                  <span className="font-semibold">{k.scope.kind} · {k.level}</span>
                  <div className="text-muted-foreground">{k.why}</div>
                </div>
                <button type="button" disabled={busy} onClick={() => handleLift(k.id)} className="rounded-lg border bg-card px-2.5 py-1 font-semibold hover:bg-muted">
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

function IssuesModal({ open, onClose, issues, onRefreshLive }: { open: boolean; onClose: () => void; issues: IssueRow[]; onRefreshLive: () => void }) {
  const [busyId, setBusyId] = React.useState<number | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const act = async (issueId: number, fn: () => Promise<unknown>) => {
    setBusyId(issueId);
    setError(null);
    try {
      await fn();
      onRefreshLive();
    } catch (err) {
      setError(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose}>
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <AlertTriangle className="size-4 text-amber-500" />
        <span className="font-outfit text-sm font-semibold">Open sector issues ({issues.length})</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-3 overflow-y-auto p-5 text-[13px]">
        {error ? <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-[12px] text-red-600">{error}</div> : null}
        {issues.length === 0 ? (
          <p className="text-muted-foreground">No open reconciliation issues in this sector.</p>
        ) : (
          issues.map((it) => (
            <div key={it.id} className="rounded-xl border p-3.5">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10.5px] text-muted-foreground">#{it.id} · {it.kind}</span>
                {it.orb_id ? <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">orb #{it.orb_id}</span> : null}
              </div>
              <p className="mt-1 text-[12.5px]">{it.summary}</p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {it.orb_id && it.kind.includes("balance") ? (
                  <button
                    type="button"
                    disabled={busyId === it.id}
                    onClick={() => act(it.id, () => acceptBalancesRequest(it.orb_id!))}
                    className="rounded-lg bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground"
                  >
                    Accept balances
                  </button>
                ) : null}
                {it.orb_id && it.kind.includes("foreign") ? (
                  <Link
                    to="/issues/$id"
                    params={{ id: String(it.id) }}
                    onClick={onClose}
                    className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-semibold hover:bg-muted"
                  >
                    <ExternalLink className="size-3" /> Review &amp; adopt / outside care
                  </Link>
                ) : null}
                <button
                  type="button"
                  disabled={busyId === it.id}
                  onClick={() => act(it.id, () => issueDismissRequest(it.id))}
                  className="rounded-lg border px-2.5 py-1 text-[12px] font-semibold text-muted-foreground hover:bg-muted"
                >
                  Dismiss
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </ModalShell>
  );
}

function JsonModal({ open, onClose, doc }: { open: boolean; onClose: () => void; doc: StrategyDoc }) {
  const [copied, setCopied] = React.useState(false);
  const formatted = React.useMemo(() => JSON.stringify(doc, null, 2), [doc]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard restrictions
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[720px] max-w-[calc(100vw-2rem)]">
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <Braces className="size-4 text-muted-foreground" />
        <span className="font-outfit text-sm font-semibold">Strategy JSON</span>
        <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          agentix: 2 · {doc.name}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-border/80 bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.96]"
        >
          {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5 text-muted-foreground" />}
          {copied ? "Copied" : "Copy JSON"}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label="close"
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-zinc-950 p-5 font-mono text-[11.5px] leading-relaxed text-zinc-200">
        <pre>{formatted}</pre>
      </div>
    </ModalShell>
  );
}
