import * as React from "react";
import { createPortal } from "react-dom";
import { Link } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Rocket,
  ShieldAlert,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";

import { getApiErrorMessage } from "@/api/client";
import {
  approveDeploymentRequest,
  approveUpgradeRequest,
  asUndeployQuestion,
  createDeploymentRequest,
  holdUpgradeRequest,
  undeployDeploymentRequest,
  type HostDeployment,
} from "@/api/hooks/use-deployments";
import { asStaleApprovalConflict, useWiringPreview, type WiringDiff } from "@/api/hooks/use-wiring";
import { WiringDiffView, WiringInspector } from "./wiring-inspector";
import {
  acceptBalancesRequest,
  issueDismissRequest,
  type IssueRow,
} from "@/api/hooks/use-issues";
import { createTemplateRequest, deleteTemplateRequest, type CheckAnswer } from "@/api/hooks/use-templates";
import { describeProtectionPosture } from "@/strategies/strategy-metrics";
import type { TestView } from "@/api/hooks/use-tests";
import type { Orb } from "@/types/orb";
import { orbFitsThread, orbsForStrategy } from "./orb-fit";
import type { UndeployRefusal } from "@/types/deployment";
import { cn } from "@/utils";

import { buildTradePayload } from "./api-extra";
import { orbHandlesOfDoc, primaryBarInterval, primaryOrbCapability, walkStrategyTree, type BuilderNav, type StrategyDoc } from "./types";

export type LiveModalKind = null | "checks" | "fidelity" | "deploy" | "upgrade" | "undeploy" | "delete" | "issues";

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
  templateId,
  versionId,
  deployment,
  orbs,
  selectedOrbId,
  issues,
  onRefreshLive,
  onDeployed,
  onDeleted,
}: {
  modal: LiveModalKind;
  onClose: () => void;
  doc: StrategyDoc;
  nav: BuilderNav;
  check: CheckAnswer | null;
  testView: TestView | null;
  sectorId?: number;
  templateId?: number;
  versionId?: number;
  deployment: HostDeployment | null;
  orbs: Orb[];
  selectedOrbId?: number;
  issues: IssueRow[];
  onRefreshLive: () => void;
  onDeployed: (d: HostDeployment) => void;
  onDeleted?: () => void;
}) {
  return (
    <>
      <ChecksModal open={modal === "checks"} onClose={onClose} doc={doc} check={check} nav={nav} />
      <FidelityModal open={modal === "fidelity"} onClose={onClose} testView={testView} />
      <DeployModal
        open={modal === "deploy"}
        onClose={onClose}
        doc={doc}
        check={check}
        sectorId={sectorId}
        versionId={versionId}
        orbs={orbs}
        selectedOrbId={selectedOrbId}
        onDeployed={onDeployed}
      />
      <UpgradeModal open={modal === "upgrade"} onClose={onClose} deployment={deployment} onRefreshLive={onRefreshLive} />
      <UndeployModal open={modal === "undeploy"} onClose={onClose} deployment={deployment} onRefreshLive={onRefreshLive} />
      <DeleteStrategyModal
        open={modal === "delete"}
        onClose={onClose}
        name={doc.name}
        templateId={templateId}
        deployment={deployment}
        onDeleted={onDeleted}
      />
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
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground relative after:absolute after:-inset-2 after:content-['']" aria-label="close">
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
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground relative after:absolute after:-inset-2 after:content-['']" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-4 overflow-y-auto p-5 text-[13px]">
        {!report ? (
          <p className="text-muted-foreground">Run a Studio test to inspect its reported fidelity gaps and cost sources.</p>
        ) : (
          <>
            <div>
              <div className="mb-2 text-xs font-medium text-muted-foreground">Fidelity gaps ({gaps.length})</div>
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
              <div className="mb-2 text-xs font-medium text-muted-foreground">Cost assumptions & sources</div>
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

function DeployModal({
  open,
  onClose,
  doc,
  check,
  sectorId,
  versionId,
  orbs,
  selectedOrbId,
  onDeployed,
}: {
  open: boolean;
  onClose: () => void;
  doc: StrategyDoc;
  check: CheckAnswer | null;
  sectorId?: number;
  versionId?: number;
  orbs: Orb[];
  selectedOrbId?: number;
  onDeployed: (d: HostDeployment) => void;
}) {
  // Every `orb` handle in `doc.uses` binds to an orb in the current sector on that handle's network thread.
  const orbHandles = React.useMemo(() => orbHandlesOfDoc(doc), [doc]);
  const primaryHandle = orbHandles[0]?.handle ?? "main";
  const fittingByHandle = React.useMemo(() => {
    const map: Record<string, Orb[]> = {};
    for (const { handle, network } of orbHandles) {
      map[handle] = orbs.filter((o) => orbFitsThread(o, network));
    }
    return map;
  }, [orbs, orbHandles]);
  const fitting = React.useMemo(() => orbsForStrategy(orbs, doc), [orbs, doc]);
  const missingHandles = React.useMemo(
    () => orbHandles.filter((h) => (fittingByHandle[h.handle]?.length ?? 0) === 0),
    [orbHandles, fittingByHandle],
  );
  const network = primaryOrbCapability(doc)?.thread || undefined;
  const [laneOrbs, setLaneOrbs] = React.useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    for (const { handle } of orbHandles) {
      const candidates = fittingByHandle[handle] ?? [];
      if (handle === primaryHandle && selectedOrbId && candidates.some((o) => o.id === selectedOrbId)) {
        initial[handle] = selectedOrbId;
      } else {
        initial[handle] = candidates[0]?.id ?? 0;
      }
    }
    return initial;
  });
  const orbId = laneOrbs[primaryHandle] ?? 0;
  const setOrbId = (next: number) => setLaneOrbs((prev) => ({ ...prev, [primaryHandle]: next }));
  const [secondaryOrbId, setSecondaryOrbId] = React.useState<number>(0);
  const [pending, setPending] = React.useState<HostDeployment | null>(null);
  const [approveDiff, setApproveDiff] = React.useState<WiringDiff | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) {
      setPending(null);
      setApproveDiff(null);
      setError(null);
    }
  }, [open]);

  React.useEffect(() => {
    setLaneOrbs((prev) => {
      const next: Record<string, number> = {};
      let changed = false;
      for (const { handle } of orbHandles) {
        const candidates = fittingByHandle[handle] ?? [];
        const current = prev[handle];
        if (handle === primaryHandle && selectedOrbId && candidates.some((o) => o.id === selectedOrbId) && !current) {
          next[handle] = selectedOrbId;
        } else if (current && candidates.some((o) => o.id === current)) {
          next[handle] = current;
        } else {
          next[handle] = candidates[0]?.id ?? 0;
        }
        if (next[handle] !== prev[handle]) changed = true;
      }
      if (Object.keys(prev).length !== Object.keys(next).length) changed = true;
      return changed ? next : prev;
    });
  }, [selectedOrbId, orbHandles, fittingByHandle, primaryHandle]);

  const isDataOnly = orbHandles.length === 0;
  const allHandlesBound = isDataOnly
    ? Boolean(sectorId || orbId)
    : orbHandles.every((h) => Boolean(laneOrbs[h.handle]));
  const orb = orbs.find((o) => o.id === orbId);
  const secondaryOrb = secondaryOrbId ? orbs.find((o) => o.id === secondaryOrbId) : undefined;
  const orbNotReady = orb && (orb.state !== "connected" || !!orb.last_error);
  const secondaryOrbs = !isDataOnly && orbHandles.length <= 1 ? fitting.filter((o) => o.id !== orbId) : [];

  const ensureVersionId = async (): Promise<number> => {
    if (versionId) return versionId;
    const saved = await createTemplateRequest({ name: doc.name, file: doc });
    return saved.version_id;
  };

  const buildLanesPayload = (overridePrimary?: number): Record<string, number> | undefined => {
    if (isDataOnly) return undefined;
    const out: Record<string, number> = {};
    for (const { handle } of orbHandles) {
      const chosen = handle === primaryHandle && overridePrimary !== undefined ? overridePrimary : laneOrbs[handle];
      if (chosen) out[handle] = chosen;
    }
    return out;
  };

  const previewInput = React.useMemo(
    () => ({
      file: JSON.stringify(doc),
      version_id: versionId,
      sector_id: sectorId,
      orb_id: isDataOnly ? undefined : (orbId || undefined),
      lanes: buildLanesPayload(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc, versionId, sectorId, isDataOnly, orbId, laneOrbs, orbHandles, primaryHandle],
  );
  const previewQuery = useWiringPreview(previewInput, open && !pending);
  const preview = previewQuery.data ?? null;
  const previewBlocked = preview !== null && !preview.ready_to_deploy;

  const handleCreate = async () => {
    if (!allHandlesBound) return;
    setBusy(true);
    setError(null);
    try {
      const resolvedVersionId = await ensureVersionId();
      const trade = primaryOrbCapability(doc);
      const created = await createDeploymentRequest({
        command_id: `dep:${crypto.randomUUID()}`,
        version_id: resolvedVersionId,
        sector_id: sectorId,
        orb_id: isDataOnly ? undefined : (orbId || undefined),
        lanes: buildLanesPayload(),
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
    if (!allHandlesBound) return;
    setBusy(true);
    setError(null);
    try {
      const resolvedVersionId = await ensureVersionId();
      const trade = primaryOrbCapability(doc);
      const targetOrbIds = isDataOnly
        ? [0]
        : orbHandles.length <= 1 && secondaryOrbId && secondaryOrbId !== orbId ? [orbId, secondaryOrbId] : [orbId];
      let firstApproved: HostDeployment | null = null;
      for (const targetOrb of targetOrbIds) {
        const created = await createDeploymentRequest({
          command_id: `dep:${crypto.randomUUID()}`,
          version_id: resolvedVersionId,
          sector_id: sectorId,
          orb_id: isDataOnly ? undefined : (targetOrb || undefined),
          lanes: buildLanesPayload(targetOrb),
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
      setApproveDiff(null);
      onClose();
    } catch (err) {
      const conflict = asStaleApprovalConflict(err);
      if (conflict) {
        if (conflict.fresh) setPending(conflict.fresh);
        setApproveDiff(conflict.diff ?? null);
        setError(conflict.error);
      } else {
        setError(getApiErrorMessage(err, "Request failed"));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[520px] max-w-[calc(100vw-2rem)]">
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <Rocket className="size-4 text-primary" />
        <span className="font-outfit text-sm font-semibold">Deploy &amp; approve strategy</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground relative after:absolute after:-inset-2 after:content-['']" aria-label="close">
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
                  <div className="font-semibold">
                    Entry {p.entry_block}
                    {p.via ? ` (${p.via})` : ""}
                  </div>
                  <p className="mt-1 text-[11.5px] leading-snug opacity-90">
                    {describeProtectionPosture(p.posture)}
                  </p>
                  {p.venue_stop_block ? (
                    <div className="mt-1 text-[11px] opacity-80">
                      Exchange stop block <code className="font-mono">{p.venue_stop_block}</code>
                      {p.venue_stop_updates_on ? ` · trails on ${p.venue_stop_updates_on}` : ""}
                      {p.harness_exit_blocks?.length ? ` · + ${p.harness_exit_blocks.length} strategy exit(s)` : ""}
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
        {!pending && !isDataOnly && (missingHandles.length > 0 || fitting.length === 0) ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.08] p-3 text-[12.5px] text-amber-700 dark:text-amber-300" data-testid="deploy-no-fitting-orb">
            {missingHandles.length > 0 ? (
              <>
                This strategy needs an orb on{" "}
                <b>{missingHandles.map((h) => `${h.network} (${h.handle})`).join(", ")}</b>, and this sector has none yet.{" "}
              </>
            ) : (
              <>This strategy trades on <b>{network ?? "its venue"}</b>, and this sector has no {network ?? ""} orb yet.{" "}</>
            )}
            <Link to="/observatory/orbs" className="font-semibold text-primary underline">
              Create one
            </Link>
            , then deploy.
          </div>
        ) : null}
        {!pending && (isDataOnly || (missingHandles.length === 0 && fitting.length > 0)) ? (
          <>
            {isDataOnly ? (
              <div className="rounded-xl border border-border bg-muted/40 p-2.5 text-[12px] text-muted-foreground">
                Data-only strategy: binds to this sector&apos;s installed data threads (no orb required).
              </div>
            ) : orbHandles.length > 1 ? (
              <div className="space-y-2.5" data-testid="deploy-handle-orb-picks">
                {orbHandles.map(({ handle, network: handleNet }) => {
                  const candidates = fittingByHandle[handle] ?? [];
                  const chosen = laneOrbs[handle] ?? 0;
                  return (
                    <label key={handle} className="block space-y-1">
                      <span className="text-xs font-medium text-muted-foreground">
                        {handle} <span className="font-mono text-[11px] opacity-80">({handleNet})</span>
                      </span>
                      <select
                        value={chosen}
                        onChange={(e) => {
                          const next = Number(e.target.value);
                          setLaneOrbs((prev) => ({ ...prev, [handle]: next }));
                        }}
                        className="w-full rounded-lg border bg-background px-2.5 py-2 text-[12.5px] font-medium outline-none"
                        data-testid={handle === primaryHandle ? "deploy-primary-orb-select" : `deploy-orb-select-${handle}`}
                      >
                        {candidates.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name} ({o.network} · {o.state})
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
            ) : (
              <label className="block space-y-1">
                <span className="text-xs font-medium text-muted-foreground">Primary orb</span>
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
                  {fitting.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} ({o.network} · {o.state})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {secondaryOrbs.length > 0 ? (
              <label className="block space-y-1">
                <span className="text-xs font-medium text-muted-foreground">Secondary orb (optional — multi-orb)</span>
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
            {preview ? (
              <div className="space-y-2" data-testid="deploy-wiring-preview">
                <WiringInspector wiring={preview.wiring} compact title="Wiring preview" />
                {preview.blockers.length > 0 ? (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 text-[12px] text-amber-800 dark:text-amber-200" data-testid="deploy-wiring-blockers">
                    <div className="font-semibold">Resolve before deploying:</div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {preview.blockers.map((b, i) => (
                        <li key={`${i}-${b}`}>{b}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}
            {error ? <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-[12px] text-red-600 dark:text-red-300">{error}</div> : null}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={onClose} className="rounded-xl border border-border/80 bg-card px-3.5 py-2 text-xs font-medium transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.97]">
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !allHandlesBound || previewBlocked}
                onClick={handleCreate}
                className="rounded-xl border border-border/80 bg-card px-3.5 py-2 text-xs font-medium transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.97] disabled:opacity-40"
              >
                {busy ? "Staging…" : "Stage for approval"}
              </button>
              <button
                type="button"
                disabled={busy || !allHandlesBound || previewBlocked}
                onClick={handleLaunchFreestyle}
                className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),0_6px_16px_-6px_oklch(0.64_0.17_36/0.45)] transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] disabled:opacity-40"
                data-testid="deploy-launch-freestyle-submit"
              >
                {busy ? "Deploying…" : secondaryOrb ? "Deploy across 2 orbs" : "Deploy & approve"}
              </button>
            </div>
          </>
        ) : pending ? (
          <>
            <div className="rounded-xl border bg-muted/30 p-3.5 text-[12.5px]">
              <div className="font-semibold">Deployment #{pending.id} awaiting approval</div>
              <div className="mt-1 font-mono text-[11px] text-muted-foreground break-all">values_hash: {pending.values_hash}</div>
              <div className="mt-1 text-[12px] text-muted-foreground">
                Interval: {pending.interval ?? "event-driven"}
                {pending.orb_id ? ` · Orb #${pending.orb_id}` : " · Data-only (no orb)"}
              </div>
              {pending.bindings && Object.keys(pending.bindings).length > 0 ? (
                <div className="mt-2 space-y-0.5 text-[11.5px] text-muted-foreground" data-testid="approval-bindings">
                  {Object.entries(pending.bindings).map(([handle, b]) => {
                    const boundOrb = b.orb_id != null ? orbs.find((o) => o.id === b.orb_id) : undefined;
                    return (
                      <div key={handle} className="font-mono">
                        {handle} →{" "}
                        {b.orb_id != null
                          ? boundOrb
                            ? `${boundOrb.name} (Orb #${boundOrb.id}, instance #${b.instance_id})`
                            : `Orb #${b.orb_id} (instance #${b.instance_id})`
                          : `${b.thread} (instance #${b.instance_id})`}
                      </div>
                    );
                  })}
                </div>
              ) : orbHandles.length > 0 ? (
                <div className="mt-2 space-y-0.5 text-[11.5px] text-muted-foreground">
                  {orbHandles.map(({ handle }) => {
                    const boundId = laneOrbs[handle];
                    const boundOrb = orbs.find((o) => o.id === boundId);
                    return (
                      <div key={handle} className="font-mono">
                        {handle} → {boundOrb ? `${boundOrb.name} (#${boundOrb.id})` : `Orb #${boundId}`}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
            {approveDiff ? <WiringDiffView diff={approveDiff} title="Wiring changed since preview — review again" /> : null}
            {pending.wiring ? <WiringInspector wiring={pending.wiring} compact title="Wiring to approve" /> : null}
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
        ) : null}
      </div>
    </ModalShell>
  );
}

function UpgradeModal({ open, onClose, deployment, onRefreshLive }: { open: boolean; onClose: () => void; deployment: HostDeployment | null; onRefreshLive: () => void }) {
  const [held, setHeld] = React.useState<HostDeployment | null>(null);
  const [conflictDiff, setConflictDiff] = React.useState<WiringDiff | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) {
      setHeld(deployment?.pending_upgrade ? deployment : null);
      setConflictDiff(null);
      setError(null);
    }
  }, [open, deployment]);

  const active = held ?? deployment;
  const pendingUpgrade = active?.pending_upgrade ?? null;
  const shownDiff = conflictDiff ?? pendingUpgrade?.diff ?? null;

  const handleStage = async () => {
    if (!deployment) return;
    setBusy(true);
    setError(null);
    try {
      const staged = await holdUpgradeRequest(deployment.id, deployment.upgrade?.version);
      setHeld(staged);
      setConflictDiff(null);
    } catch (err) {
      setError(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };

  const handleApproveUpgrade = async () => {
    if (!active) return;
    setBusy(true);
    setError(null);
    try {
      const hash = active.pending_upgrade?.hash ?? active.values_hash;
      await approveUpgradeRequest(active.id, hash);
      onRefreshLive();
      onClose();
    } catch (err) {
      const conflict = asStaleApprovalConflict(err);
      if (conflict) {
        if (conflict.fresh) setHeld(conflict.fresh);
        setConflictDiff(conflict.diff ?? null);
        setError(conflict.error);
      } else {
        setError(getApiErrorMessage(err, "Request failed"));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[540px] max-w-[calc(100vw-2rem)]">
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <UploadCloud className="size-4 text-primary" />
        <span className="font-outfit text-sm font-semibold">Upgrade live deployment #{deployment?.id}</span>
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground relative after:absolute after:-inset-2 after:content-['']" aria-label="close">
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-3 p-5 text-[13px]">
        <p className="text-muted-foreground">
          {pendingUpgrade
            ? <>Review wiring changes for version <b>{pendingUpgrade.version}</b> before approving.</>
            : <>Hold upgrade to version <b>{deployment?.upgrade?.version ?? "latest"}</b> to inspect wiring diff and approve.</>}
        </p>
        {shownDiff ? <WiringDiffView diff={shownDiff} title={conflictDiff ? "Upgrade changed since preview — review again" : "Upgrade wiring diff"} /> : null}
        {pendingUpgrade?.wiring ? <WiringInspector wiring={pendingUpgrade.wiring} compact title="Candidate wiring" /> : null}
        {error ? <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-[12px] text-destructive">{error}</div> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-xl border border-border/80 bg-card px-3.5 py-2 text-xs font-medium transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.97]">
            Cancel
          </button>
          {!pendingUpgrade ? (
            <button type="button" disabled={busy} onClick={handleStage} className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),0_6px_16px_-6px_oklch(0.64_0.17_36/0.45)] transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] disabled:opacity-40">
              {busy ? "Staging…" : "Review upgrade"}
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={handleApproveUpgrade} className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),0_6px_16px_-6px_oklch(0.64_0.17_36/0.45)] transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] disabled:opacity-40">
              {busy ? "Approving…" : "Approve live upgrade"}
            </button>
          )}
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
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground relative after:absolute after:-inset-2 after:content-['']" aria-label="close">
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

function DeleteStrategyModal({
  open,
  onClose,
  name,
  templateId,
  deployment,
  onDeleted,
}: {
  open: boolean;
  onClose: () => void;
  name: string;
  templateId?: number;
  deployment: HostDeployment | null;
  onDeleted?: () => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) setError(null);
  }, [open]);

  const confirm = async () => {
    if (!templateId) return;
    setBusy(true);
    setError(null);
    try {
      await deleteTemplateRequest(templateId);
      onClose();
      onDeleted?.();
    } catch (err) {
      setError(getApiErrorMessage(err, "Could not delete strategy"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} widthClass="w-[460px] max-w-[calc(100vw-2rem)]">
      <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3.5">
        <Trash2 className="size-4 text-destructive" />
        <span className="font-outfit text-sm font-semibold">Delete strategy</span>
        <button
          type="button"
          onClick={onClose}
          className="relative ml-auto rounded-md p-1 text-muted-foreground transition-colors after:absolute after:-inset-2 after:content-[''] hover:bg-muted hover:text-foreground"
          aria-label="close"
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="space-y-4 p-5 text-[13px]">
        <p className="text-muted-foreground">
          Remove <span className="font-medium text-foreground">{name}</span> from your strategies list. Past mission
          history stays readable.
        </p>
        {deployment ? (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-[12px] text-amber-700 dark:text-amber-300">
            Deployment #{deployment.id} ({deployment.state}) is still active. Undeploy it before deleting this
            strategy.
          </div>
        ) : null}
        {error ? (
          <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-[12px] text-destructive">
            {error}
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-border/80 bg-card px-3.5 py-2 text-xs font-medium transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.97]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !templateId || Boolean(deployment)}
            onClick={() => void confirm()}
            data-testid="confirm-delete-strategy"
            className="rounded-xl bg-destructive px-4 py-2 text-xs font-semibold text-destructive-foreground transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] disabled:opacity-40"
          >
            {busy ? "Deleting…" : "Delete strategy"}
          </button>
        </div>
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
        <button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground relative after:absolute after:-inset-2 after:content-['']" aria-label="close">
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
