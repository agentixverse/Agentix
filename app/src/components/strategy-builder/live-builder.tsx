import * as React from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Code2,
  ExternalLink,
  GitCompare,
  OctagonX,
  Pause,
  Play,
  PlugZap,
  PowerOff,
  Rocket,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  UploadCloud,
} from "lucide-react";

import { getApiErrorMessage } from "@/api/client";
import { useDeployments, type HostDeployment } from "@/api/hooks/use-deployments";
import { useSectorIssues } from "@/api/hooks/use-issues";
import { useOrbs, useSectorKills } from "@/api/hooks/use-orbs";
import { useSectors } from "@/api/hooks/use-sectors";
import { checkTemplate, createTemplateRequest, useTemplates, type CheckAnswer } from "@/api/hooks/use-templates";
import { cancelTest, journalPage, launchTest, listTests, readTest, type JournalRow, type TestView } from "@/api/hooks/use-tests";
import { useThreads } from "@/api/hooks/use-threads";
import { useMissions } from "@/api/hooks/use-trades";
import { useSectorStore } from "@/stores/sector-store";
import { cn } from "@/utils";

import { buildTradePayload, liftSectorKillRequest, pauseDeploymentRequest, resumeDeploymentRequest } from "./api-extra";
import { LiveChart } from "./live-chart";
import { LiveDetailsPanel } from "./live-details";
import { LiveFlow } from "./live-flow";
import { LiveOverlays, type LiveModalKind } from "./live-overlays";
import {
  connectionKind,
  createStarterStrategy,
  parseStrategyDoc,
  primaryBarInterval,
  primaryTradeConnection,
  updateNodeInDoc,
  type BuilderMode,
  type BuilderNav,
  type StrategyDoc,
} from "./types";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

export function LiveStrategyBuilder({
  templateKey,
  isNew = false,
  nav,
}: {
  templateKey?: string;
  isNew?: boolean;
  nav: BuilderNav;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const mode: BuilderMode = nav.search.mode ?? "build";
  const { activeSectorId } = useSectorStore();
  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data : [];
  const sectorId = activeSectorId ?? sectors[0]?.id;

  const templatesState = useTemplates(sectorId);
  const deploymentsState = useDeployments(sectorId);
  const orbsState = useOrbs(sectorId);
  const threadsState = useThreads();
  const killsState = useSectorKills(sectorId);
  const issuesState = useSectorIssues(sectorId);
  const allMissionsState = useMissions();

  const templates = templatesState.status === "ready" ? templatesState.data : [];
  const deployments = deploymentsState.status === "ready" ? deploymentsState.data : [];
  const orbs = orbsState.status === "ready" ? orbsState.data : [];
  const threads = threadsState.status === "ready" ? threadsState.data : [];
  const kills = killsState.status === "ready" ? killsState.data : [];
  const issues = issuesState.status === "ready" ? issuesState.data : [];
  const missions = React.useMemo(() => {
    const rows = allMissionsState.status === "ready" ? allMissionsState.data : [];
    const filtered = sectorId !== undefined ? rows.filter((m) => m.sector_id === sectorId) : rows;
    return [...filtered].sort((a, b) => b.id - a.id);
  }, [allMissionsState, sectorId]);

  const matchedTemplate = React.useMemo(() => {
    if (isNew || !templateKey) return null;
    return (
      templates.find((t) => String(t.template_id) === templateKey || t.name === templateKey || t.hash === templateKey) ??
      null
    );
  }, [isNew, templateKey, templates]);

  const activeDeployment = React.useMemo<HostDeployment | null>(() => {
    if (nav.search.deployment) {
      return deployments.find((d) => d.id === nav.search.deployment) ?? null;
    }
    if (!matchedTemplate) return null;
    return deployments.find((d) => d.state !== "stopped") ?? deployments[0] ?? null;
  }, [deployments, matchedTemplate, nav.search.deployment]);

  const [doc, setDoc] = React.useState<StrategyDoc>(() => createStarterStrategy("new-spot-strategy"));
  const [hydratedKey, setHydratedKey] = React.useState<string | null>(null);
  const [savedVersionId, setSavedVersionId] = React.useState<number | undefined>(undefined);
  const [selectedOrbId, setSelectedOrbId] = React.useState<number | undefined>(undefined);
  const [check, setCheck] = React.useState<CheckAnswer | null>(null);
  const [checking, setChecking] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [statusMsg, setStatusMsg] = React.useState<string | null>(null);
  const [modal, setModal] = React.useState<LiveModalKind>(null);
  const [testView, setTestView] = React.useState<TestView | null>(null);
  const [testError, setTestError] = React.useState<string | null>(null);
  const [journal, setJournal] = React.useState<JournalRow[]>([]);
  const [scoutPass, setScoutPass] = React.useState(true);
  const loadedTestVersionRef = React.useRef<number | null>(null);

  // Hydrate `doc` once from the matched template or starter for `/new`
  React.useEffect(() => {
    const key = isNew ? `new:${orbs[0]?.id ?? 0}:${threads.length}` : matchedTemplate ? `tpl:${matchedTemplate.template_id}:${matchedTemplate.hash}` : null;
    if (!key || key === hydratedKey) return;
    if (isNew) {
      setDoc(createStarterStrategy("new-spot-strategy", orbs[0], threads));
    } else if (matchedTemplate) {
      setDoc(parseStrategyDoc(matchedTemplate.file, matchedTemplate.name));
    }
    setHydratedKey(key);
  }, [isNew, matchedTemplate, orbs, threads, hydratedKey]);

  React.useEffect(() => {
    if (activeDeployment?.orb_id && !selectedOrbId) setSelectedOrbId(activeDeployment.orb_id);
    else if (orbs[0]?.id && !selectedOrbId) setSelectedOrbId(orbs[0].id);
  }, [activeDeployment, orbs, selectedOrbId]);

  // Debounced live `POST /templates/check` whenever `doc` changes
  React.useEffect(() => {
    let cancelled = false;
    setChecking(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await checkTemplate(doc);
        if (!cancelled) setCheck(res);
      } catch (err) {
        if (!cancelled) {
          setCheck({ passed: false, refusals: [{ block: null, pointer: "", code: "check.error", reason: getApiErrorMessage(err, "Request failed") }] });
        }
      } finally {
        if (!cancelled) setChecking(false);
      }
    }, 260);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [doc]);

  // Fetch sector journal for Activity & Mission timeline
  React.useEffect(() => {
    if (!sectorId) return;
    let cancelled = false;
    journalPage(sectorId, 0)
      .then((rows) => {
        if (!cancelled) setJournal(rows);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sectorId, mode]);

  // Load latest saved test for this version on mount/refresh (restores report & resumes polling if running)
  const effectiveVersionId = savedVersionId ?? activeDeployment?.version_id ?? null;
  React.useEffect(() => {
    if (!effectiveVersionId || loadedTestVersionRef.current === effectiveVersionId) return;
    loadedTestVersionRef.current = effectiveVersionId;
    let cancelled = false;
    listTests({ version_id: effectiveVersionId, limit: 1 })
      .then((rows) => {
        if (!cancelled && rows[0]) {
          setTestView((prev) => prev ?? rows[0]!);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [effectiveVersionId]);

  // Poll active test run while queued/running
  React.useEffect(() => {
    if (!testView || (testView.state !== "queued" && testView.state !== "running")) return;
    const id = window.setInterval(async () => {
      try {
        const next = await readTest(testView.id);
        setTestView(next);
      } catch {
        // ignore transient poll error
      }
    }, 1200);
    return () => window.clearInterval(id);
  }, [testView]);

  const refreshLive = React.useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["templates"] });
    void qc.invalidateQueries({ queryKey: ["deployments"] });
    void qc.invalidateQueries({ queryKey: ["orbs"] });
    void qc.invalidateQueries({ queryKey: ["issues"] });
    if (sectorId) {
      void journalPage(sectorId, 0).then(setJournal).catch(() => {});
    }
  }, [qc, sectorId]);

  const handleSave = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const saved = await createTemplateRequest({ name: doc.name, file: doc });
      setSavedVersionId(saved.version_id);
      setStatusMsg(`Saved template #${saved.id} (v${saved.version_id} · ${saved.state})`);
      refreshLive();
      if (isNew) {
        void navigate({ to: "/observatory/strategies/$id", params: { id: String(saved.id) }, search: nav.search });
      }
    } catch (err) {
      setStatusMsg(getApiErrorMessage(err, "Request failed"));
    } finally {
      setSaving(false);
    }
  };

  const handleRunTest = async () => {
    setTestError(null);
    try {
      let versionId = savedVersionId ?? activeDeployment?.version_id;
      if (!versionId) {
        const saved = await createTemplateRequest({ name: doc.name, file: doc });
        versionId = saved.version_id;
        setSavedVersionId(saved.version_id);
        refreshLive();
      }
      const tradeConn = primaryTradeConnection(doc);
      const to = Date.now();
      const from = to - 7 * 24 * 3_600_000;
      const fallbackTradeThread =
        threads.find((t) => t.state === "installed" && Boolean((t.capabilities as Record<string, unknown> | undefined)?.trade))?.name ?? "";
      const started = await launchTest({
        command_id: `tst:${crypto.randomUUID()}`,
        version_id: versionId,
        thread: tradeConn?.thread || fallbackTradeThread,
        interval: primaryBarInterval(doc),
        from,
        to,
        orb_id: selectedOrbId,
        ...(scoutPass ? { scout_pass: true } : { deployment_id: activeDeployment?.id, scout_pass: false }),
        trade: buildTradePayload(tradeConn),
      });
      setTestView(started);
      if (mode !== "test") nav.go({ mode: "test" });
    } catch (err) {
      setTestError(getApiErrorMessage(err, "Request failed"));
    }
  };

  const handleCancelTest = async () => {
    if (!testView) return;
    try {
      const cancelled = await cancelTest(testView.id);
      setTestView(cancelled);
    } catch (err) {
      setTestError(getApiErrorMessage(err, "Request failed"));
    }
  };

  const handlePauseToggle = async () => {
    if (!activeDeployment) return;
    try {
      if (activeDeployment.state === "paused") await resumeDeploymentRequest(activeDeployment.id);
      else await pauseDeploymentRequest(activeDeployment.id);
      refreshLive();
    } catch (err) {
      setStatusMsg(getApiErrorMessage(err, "Request failed"));
    }
  };

  const selectedOrb = orbs.find((o) => o.id === selectedOrbId) ?? orbs[0];
  const orbNeedsConnect = selectedOrb && (selectedOrb.state !== "connected" || !!selectedOrb.last_error);
  const refusals = check?.refusals ?? [];
  const panelOpen = nav.search.block != null || nav.search.mission != null || nav.search.source != null;
  const connKeys = Object.keys(doc.connections);

  // Compute honest KPIs directly from TestView.report.fills / realized (never fake numbers)
  const report = (testView?.report ?? null) as Record<string, unknown> | null;
  const testKpis = React.useMemo(() => {
    type FillRow = {
      mission?: number;
      side?: string;
      qty?: { amount?: string; decimals?: number };
      price?: string | number;
      pnl?: { amount?: string; asset?: string; decimals?: number };
    };
    const rawFills = Array.isArray(report?.fills) ? (report.fills as FillRow[]) : [];
    const entryNotionalByMission = new Map<number, number>();
    const closedTrades: Array<{ pnl: number; pct: number | null; notional: number }> = [];
    for (const f of rawFills) {
      const price = typeof f.price === "number" ? f.price : Number(f.price ?? 0);
      const qty = f.qty?.amount ? Number(f.qty.amount) / 10 ** (f.qty.decimals ?? 0) : 0;
      const notional = Number.isFinite(price * qty) ? Math.abs(price * qty) : 0;
      if (f.pnl && f.pnl.amount !== undefined) {
        const pnl = Number(f.pnl.amount) / 10 ** (f.pnl.decimals ?? 0);
        if (Number.isFinite(pnl)) {
          const base = (f.mission !== undefined ? entryNotionalByMission.get(f.mission) : undefined) ?? notional;
          const pct = base > 0 ? (pnl / base) * 100 : null;
          closedTrades.push({ pnl, pct, notional: base });
        }
      } else if (f.mission !== undefined && notional > 0) {
        entryNotionalByMission.set(f.mission, (entryNotionalByMission.get(f.mission) ?? 0) + notional);
      }
    }
    if (closedTrades.length === 0) {
      return {
        trades: report ? 0 : null,
        winRate: "—",
        avgPnl: "—",
        maxDd: "—",
      };
    }
    const wins = closedTrades.filter((t) => t.pnl > 0).length;
    const winRate = `${Math.round((wins / closedTrades.length) * 100)}%`;
    const pctTrades = closedTrades.filter((t) => t.pct !== null);
    const avgUsd = closedTrades.reduce((s, t) => s + t.pnl, 0) / closedTrades.length;
    const avgPnl =
      pctTrades.length > 0
        ? (() => {
            const avgPct = pctTrades.reduce((s, t) => s + (t.pct ?? 0), 0) / pctTrades.length;
            return `${avgPct >= 0 ? "+" : ""}${avgPct.toFixed(2)}%`;
          })()
        : `${avgUsd >= 0 ? "+" : "-"}$${Math.abs(avgUsd).toFixed(2)}`;
    // Peak-to-trough drawdown across realized equity curve normalized by capital at risk
    const maxNotional = closedTrades.reduce((m, t) => Math.max(m, t.notional), 0);
    const baseEquity = maxNotional > 0 ? maxNotional : 1;
    let cum = 0;
    let peak = 0;
    let maxDdPct = 0;
    for (const t of closedTrades) {
      cum += t.pnl;
      if (cum > peak) peak = cum;
      const dd = peak - cum;
      const denom = baseEquity + peak;
      if (denom > 0) {
        const pct = (dd / denom) * 100;
        if (pct > maxDdPct) maxDdPct = pct;
      }
    }
    return {
      trades: closedTrades.length,
      winRate,
      avgPnl,
      maxDd: maxDdPct > 0 ? `-${maxDdPct.toFixed(1)}%` : "0.0%",
    };
  }, [report]);
  const reportTrades = testKpis.trades;
  const reportWinRate = testKpis.winRate;
  const reportAvgPnl = testKpis.avgPnl;
  const reportMaxDd = testKpis.maxDd;
  const fidelityCount = Array.isArray(report?.fidelity_gaps) ? report.fidelity_gaps.length : 0;

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-[calc(100svh-4rem)] min-h-[660px] flex-col overflow-hidden bg-background text-foreground" data-testid="live-strategy-builder">
        {/* Top bar */}
        <div className="flex shrink-0 items-center gap-2 px-4 pt-2.5 pb-2">
          <Link
            to="/observatory/strategies"
            className="grid size-8 place-items-center rounded-lg border bg-card transition-[background-color,transform] duration-150 hover:bg-muted active:scale-[0.96]"
            aria-label="Back to strategies"
          >
            <ArrowLeft className="size-4" />
          </Link>
          <div className="min-w-0">
            <div className="text-[11px] text-muted-foreground">Strategies {sectors.find((s) => s.id === sectorId)?.name ? `/ ${sectors.find((s) => s.id === sectorId)?.name}` : ""}</div>
            <h1 className="truncate font-outfit text-lg leading-tight font-semibold">{doc.name}</h1>
          </div>

          <span className="rounded-full border px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
            {activeDeployment ? `dep #${activeDeployment.id} · ${activeDeployment.state}` : matchedTemplate ? `tpl #${matchedTemplate.template_id}` : "unsaved"}
          </span>

          {activeDeployment?.upgrade ? (
            <button
              type="button"
              onClick={() => setModal("upgrade")}
              className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/15 active:scale-[0.97]"
            >
              <UploadCloud className="size-3" /> Upgrade v{activeDeployment.upgrade.version}
            </button>
          ) : null}

          <div className="mx-auto flex rounded-xl border bg-muted/60 p-1" role="tablist">
            {(["build", "test"] as BuilderMode[]).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => nav.go({ mode: m, mission: undefined })}
                className={cn(
                  "relative rounded-lg px-4 py-1 text-[13px] font-semibold capitalize transition-colors duration-150",
                  mode === m ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode === m ? (
                  <motion.span
                    layoutId="live-mode-pill"
                    className="absolute inset-0 rounded-lg bg-card shadow-sm"
                    transition={{ type: "spring", visualDuration: 0.22, bounce: 0.12 }}
                  />
                ) : null}
                <span className="relative flex items-center gap-1.5">
                  {m === "live" ? <span className="size-1.5 rounded-full bg-emerald-500 motion-safe:animate-pulse" /> : null}
                  {m}
                </span>
              </button>
            ))}
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[12px] text-muted-foreground">
            <Code2 className="size-3.5" /> Dev
            <button
              type="button"
              role="switch"
              aria-checked={!!nav.search.dev}
              onClick={() => nav.go({ dev: nav.search.dev ? undefined : true })}
              className={cn("relative h-5 w-9 rounded-full transition-colors duration-150", nav.search.dev ? "bg-primary" : "bg-muted-foreground/30")}
            >
              <span
                className={cn(
                  "absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  nav.search.dev && "translate-x-4",
                )}
              />
            </button>
          </label>

          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="flex items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1.5 text-[12.5px] font-semibold transition-[background-color,transform] duration-150 hover:bg-muted active:scale-[0.97] disabled:opacity-40"
          >
            <Save className="size-3.5" /> {saving ? "Saving…" : "Save"}
          </button>

          <button
            type="button"
            onClick={() => setModal("deploy")}
            className="flex items-center gap-1.5 rounded-lg border border-primary/35 bg-primary/10 px-3 py-1.5 text-[12.5px] font-semibold text-primary transition-[background-color,transform] duration-150 hover:bg-primary/15 active:scale-[0.97]"
            data-testid="launch-freestyle-button"
          >
            <Rocket className="size-3.5" /> Launch / Deploy
          </button>

          {activeDeployment ? (
            <>
              <button
                type="button"
                onClick={handlePauseToggle}
                className="flex items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1.5 text-[12.5px] font-semibold hover:bg-muted active:scale-[0.97]"
              >
                {activeDeployment.state === "paused" ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                {activeDeployment.state === "paused" ? "Resume" : "Pause"}
              </button>
              <button
                type="button"
                onClick={() => setModal("undeploy")}
                className="flex items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1.5 text-[12.5px] font-semibold text-muted-foreground hover:bg-muted hover:text-foreground active:scale-[0.97]"
              >
                <PowerOff className="size-3.5" /> Undeploy
              </button>
            </>
          ) : null}

          <button
            type="button"
            onClick={() => setModal("kill")}
            className="flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-[12.5px] font-semibold text-white shadow-sm transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97]"
          >
            <OctagonX className="size-3.5" /> Kill{kills.length ? ` (${kills.length})` : ""}
          </button>
        </div>

        {/* Risk & check strip */}
        <div className="mx-3 mb-2 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border bg-card px-3.5 py-1.5 text-[12px]">
          <button
            type="button"
            onClick={() => setModal("checks")}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-muted",
              check && !check.passed ? "text-red-600 dark:text-red-400" : "text-foreground",
            )}
          >
            {checking ? (
              <span className="text-muted-foreground">Checking strategy…</span>
            ) : check?.passed ? (
              <>
                <CheckCircle2 className="size-3.5 text-emerald-500" />
                <span>Composer & surface checks passed</span>
              </>
            ) : (
              <>
                <AlertTriangle className="size-3.5 text-red-500" />
                <b className="tabular-nums">{refusals.length} check refusal{refusals.length === 1 ? "" : "s"}</b> · inspect
              </>
            )}
          </button>

          <span className="flex items-center gap-1.5 text-muted-foreground">
            <PlugZap className="size-3.5 text-emerald-500" /> {connKeys.length} connection{connKeys.length === 1 ? "" : "s"}
          </span>

          {orbNeedsConnect && selectedOrb ? (
            <Link
              to="/observatory/orbs/$orbId"
              params={{ orbId: String(selectedOrb.id) }}
              className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11.5px] font-semibold text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
            >
              Orb &ldquo;{selectedOrb.name}&rdquo; ({selectedOrb.state}) — Connect & add keys <ExternalLink className="size-3" />
            </Link>
          ) : null}

          {statusMsg ? <span className="text-[11.5px] text-primary">{statusMsg}</span> : null}

          <button
            type="button"
            onClick={() => setModal("issues")}
            className={cn(
              "ml-auto inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11.5px] font-semibold transition-colors hover:bg-muted",
              issues.length > 0 ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" : "text-muted-foreground",
            )}
          >
            <ShieldAlert className="size-3.5" />
            <span className="tabular-nums">{issues.length}</span> open issue{issues.length === 1 ? "" : "s"}
          </button>
        </div>

        {/* Standing kills banner */}
        {kills.length > 0 && sectorId ? (
          <div className="mx-3 mb-2 flex shrink-0 items-center gap-3 rounded-xl border border-red-500/50 bg-red-500/10 px-3.5 py-1.5 text-[12px] text-red-700 dark:text-red-300">
            <OctagonX className="size-4 shrink-0 text-red-500" />
            <span className="font-semibold">
              Standing kill ({kills[0]!.scope.kind} · {kills[0]!.level}): {kills[0]!.why}
            </span>
            <button
              type="button"
              onClick={async () => {
                await liftSectorKillRequest(sectorId, kills[0]!.id);
                refreshLive();
              }}
              className="ml-auto rounded-md border border-red-500/40 bg-background px-2 py-0.5 text-[11.5px] font-semibold text-foreground hover:bg-muted"
            >
              Lift kill
            </button>
          </div>
        ) : null}

        {/* Test mode Studio toolbar */}
        {mode === "test" ? (
          <div className="mx-3 mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded-xl border bg-card px-3.5 py-1.5 text-[12px]">
            <span className="font-semibold text-muted-foreground">Studio</span>
            {testView?.state === "queued" || testView?.state === "running" ? (
              <button
                type="button"
                onClick={handleCancelTest}
                className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11.5px] font-semibold text-red-600"
              >
                <Square className="size-3" /> Cancel #{testView.id}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleRunTest}
                className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-0.5 text-[11.5px] font-semibold text-primary-foreground hover:opacity-90 active:scale-[0.97]"
              >
                <Play className="size-3" /> Run test (7d)
              </button>
            )}
            {testView ? <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">#{testView.id} · {testView.state}</span> : null}
            <div className="inline-flex items-center rounded-md border bg-muted/50 p-0.5 text-[11px]" role="group" aria-label="Scout replay mode">
              <button
                type="button"
                onClick={() => setScoutPass(true)}
                data-testid="scout-mode-pass"
                className={cn(
                  "rounded px-2 py-0.5 font-semibold transition-colors",
                  scoutPass ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                Scout: Pass
              </button>
              <button
                type="button"
                onClick={() => setScoutPass(false)}
                data-testid="scout-mode-recorded"
                className={cn(
                  "rounded px-2 py-0.5 font-semibold transition-colors",
                  !scoutPass ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                Scout: Recorded
              </button>
            </div>
            {testError ? <span className="text-[11.5px] text-red-500">{testError}</span> : null}
            <div className="ml-auto flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setModal("fidelity")}
                className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11.5px] font-semibold text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
              >
                <AlertTriangle className="size-3" /> {fidelityCount} fidelity gaps & costs
              </button>
              <button
                type="button"
                onClick={() => setModal("sweep")}
                className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-[11.5px] font-semibold hover:bg-muted"
              >
                <SlidersHorizontal className="size-3" /> Sweep
              </button>
              <button
                type="button"
                onClick={() => setModal("compare")}
                className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-[11.5px] font-semibold hover:bg-muted"
              >
                <GitCompare className="size-3" /> Compare scout
              </button>
            </div>
          </div>
        ) : null}

        {/* Main 2-or-3 column workspace */}
        <div className={cn("grid min-h-0 flex-1 gap-3 px-3 pb-2.5", mode === "live" ? "grid-cols-[208px_minmax(0,1fr)_340px]" : "grid-cols-[minmax(0,1fr)_340px]")}>
          <AnimatePresence initial={false}>
            {mode === "live" ? (
              <motion.aside
                key="live-missions-aside"
                initial={{ opacity: 0, x: -12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                transition={{ duration: 0.16, ease: EASE_OUT }}
                className="min-h-0 overflow-hidden rounded-2xl border bg-card"
              >
                <div className="flex h-full flex-col">
                  <div className="flex items-center justify-between border-b px-4 py-3">
                    <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Missions</span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">{missions.length}</span>
                  </div>
                  <div className="flex-1 space-y-1 overflow-y-auto p-2">
                    {missions.length === 0 ? (
                      <div className="p-3 text-[12px] text-muted-foreground">No live missions in this sector yet.</div>
                    ) : (
                      missions.map((m) => {
                        const orbName = orbs.find((o) => o.id === m.orb_id)?.name;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => nav.go({ mission: m.id, block: undefined, source: undefined })}
                            className={cn(
                              "w-full rounded-xl px-3 py-2 text-left transition-colors",
                              nav.search.mission === m.id ? "bg-primary/10 ring-1 ring-primary/40" : "hover:bg-muted",
                            )}
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-outfit text-sm font-semibold tabular-nums">#{m.id}</span>
                              <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">{m.state}</span>
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                              {orbName ? orbName : m.orb_id ? `Orb #${m.orb_id}` : `Sector #${m.sector_id}`}
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              </motion.aside>
            ) : null}
          </AnimatePresence>

          <main className="flex min-h-0 flex-col gap-2.5">
            <section className="relative min-h-[260px] flex-1 overflow-hidden rounded-2xl border bg-card">
              <LiveFlow doc={doc} mode={mode} nav={nav} check={check} missions={missions} testView={testView} />
              <div className="pointer-events-none absolute top-3 left-3 rounded-lg border bg-background/90 px-2.5 py-1 text-[11.5px] text-muted-foreground shadow-sm backdrop-blur">
                {mode === "build"
                  ? "Build: click any card to edit CEL formulas, spot order types, or connections."
                  : mode === "test"
                    ? "Test: real Studio replay via POST /tests against closed venue bars."
                    : "Live: real deployments, missions, kills, and reconciliation issues."}
              </div>
              {mode !== "live" ? (
                <div className="absolute bottom-2.5 left-3 z-10 flex max-w-[calc(100%-3.5rem)] items-center gap-1 overflow-x-auto rounded-xl border bg-background/92 px-2 py-1 whitespace-nowrap shadow-sm backdrop-blur">
                  <span className="mr-1 shrink-0 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">Connections</span>
                  {connKeys.map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => nav.go({ source: k, block: undefined, mission: undefined })}
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium transition-colors",
                        nav.search.source === k ? "border-sky-500/60 bg-sky-500/15 text-sky-600 dark:text-sky-300" : "border-border bg-muted/60 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span className="size-1.5 rounded-full bg-sky-500" />
                      {k}
                      <span className="text-[9.5px] opacity-60">({connectionKind(doc.connections[k]!)})</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </section>

            <LiveChart
              doc={doc}
              mode={mode}
              testView={testView}
              missions={missions}
              onRunTest={handleRunTest}
              onStopLevelDrag={(blockId, nextPrice) => {
                const rounded = nextPrice.toFixed(2);
                setDoc((cur) =>
                  updateNodeInDoc(cur, blockId, (n) => {
                    const f = { ...(n.fields ?? {}) };
                    if (f.type === "oco" && f.stop_loss && typeof f.stop_loss === "object") {
                      f.stop_loss = { ...(f.stop_loss as Record<string, unknown>), trigger_price: rounded };
                    } else {
                      f.trigger_price = rounded;
                    }
                    return { ...n, fields: f };
                  }),
                );
              }}
            />
          </main>

          <aside className={cn("min-h-0 overflow-hidden rounded-2xl border bg-card transition-shadow duration-150", panelOpen && "shadow-xl ring-1 ring-primary/20")}>
            <LiveDetailsPanel
              doc={doc}
              onChangeDoc={setDoc}
              mode={mode}
              nav={nav}
              check={check}
              sectorId={sectorId}
              templateId={matchedTemplate?.template_id}
              deployment={activeDeployment}
              orbs={orbs}
              selectedOrbId={selectedOrbId}
              onSelectOrb={setSelectedOrbId}
              threads={threads}
              missions={missions}
              journal={journal}
              onRefreshLive={refreshLive}
            />
          </aside>
        </div>

        {/* KPI tiles (honest real values or `—`) */}
        <div className="grid shrink-0 grid-cols-4 gap-3 px-3 pb-2.5">
          {[
            { label: "Win rate", value: reportWinRate, tag: mode === "live" ? "live" : "test" },
            { label: mode === "live" ? "Live missions" : "Test trades", value: mode === "live" ? String(missions.length) : reportTrades != null ? String(reportTrades) : "—", tag: mode === "live" ? "live" : "test" },
            { label: "Avg P&L / trade", value: reportAvgPnl, tag: "test" },
            { label: "Max drawdown", value: reportMaxDd, tag: "test" },
          ].map((t) => (
            <div key={t.label} className="rounded-2xl border bg-card px-4 py-2.5">
              <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
                {t.label}
                <span className="rounded bg-muted px-1.5 text-[10px]">{t.tag}</span>
              </div>
              <div className="mt-1 font-outfit text-[22px] leading-none font-medium tracking-tight tabular-nums">{t.value}</div>
            </div>
          ))}
        </div>

        <LiveOverlays
          modal={modal}
          onClose={() => setModal(null)}
          doc={doc}
          nav={nav}
          check={check}
          testView={testView}
          sectorId={sectorId}
          versionId={savedVersionId ?? activeDeployment?.version_id}
          deployment={activeDeployment}
          orbs={orbs}
          selectedOrbId={selectedOrbId}
          kills={kills}
          issues={issues}
          onRefreshLive={refreshLive}
          onDeployed={(d) => {
            refreshLive();
            nav.go({ mode: "live", deployment: d.id });
          }}
        />
      </div>
    </MotionConfig>
  );
}
