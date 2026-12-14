import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookmarkPlus,
  BookOpen,
  Code2,
  Cpu,
  Download,
  FolderClock,
  Home,
  Lightbulb,
  Plus,
  RefreshCw,
  Rocket,
  ShieldAlert,
  Sparkles,
  Wallet,
  X,
} from "lucide-react";
import { api } from "./api";
import { CodeInspectorSheet } from "./components/CodeInspectorSheet";
import { DeploymentsPanel } from "./components/DeploymentsPanel";
import { GuardrailsPanel } from "./components/GuardrailsPanel";
import { JournalPanel } from "./components/JournalPanel";
import { MetricsDeck } from "./components/MetricsDeck";
import { NewIdeaPanel } from "./components/NewIdeaPanel";
import { PaperWalletPanel } from "./components/PaperWalletPanel";
import { ReportSheet } from "./components/ReportSheet";
import { StrategyFlowCanvas } from "./components/StrategyFlowCanvas";
import { StrategyHistoryPanel } from "./components/StrategyHistoryPanel";
import { ThreadsPanel } from "./components/ThreadsPanel";
import type {
  AgentixStrategyFile,
  BacktestFill,
  BacktestResponse,
  BootstrapResponse,
  CheckStrategyResult,
  Deployment,
  Draft,
  JournalEntry,
  KillSwitch,
  PaperOrb,
  ReportTab,
  SavedStrategyRecord,
  SignalNodeData,
  StrategyTemplate,
  SweepRow,
  TimeHorizonDays,
  TradeExplanation,
  VisualGraph,
} from "./types";
import { formatUsd } from "./utils/format";

type PrimaryView = "composer" | "history" | "wallet" | "runtime" | "threads" | "guards" | "journal";

function titleFromStrategy(strategy: AgentixStrategyFile | null, graph: VisualGraph | null): string {
  if (!strategy) return "Agentix Studio";
  const sig = graph?.nodes.find((n) => n.kind === "signal")?.data as SignalNodeData | undefined;
  const cleanName = strategy.name
    .split("-")
    .map((w) => (w.length <= 3 ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1)))
    .join(" ");
  if (sig?.pairLabel && !cleanName.toUpperCase().includes(sig.pairLabel.split("/")[0]?.trim() ?? "")) {
    return `${sig.pairLabel.split("/")[0]?.trim()} · ${cleanName}`;
  }
  return cleanName;
}

export function App() {
  const [boot, setBoot] = useState<BootstrapResponse | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  // Active navigation & overlays
  const [view, setView] = useState<PrimaryView>("composer");
  const [showBuildModal, setShowBuildModal] = useState(false);
  const [showCodeModal, setShowCodeModal] = useState(false);
  const [reportTab, setReportTab] = useState<ReportTab | null>(null);
  const [showInsights, setShowInsights] = useState(true);

  // Composer strategy state
  const [strategy, setStrategy] = useState<AgentixStrategyFile | null>(null);
  const [visualGraph, setVisualGraph] = useState<VisualGraph | null>(null);
  const [check, setCheck] = useState<CheckStrategyResult | null>(null);
  const [days, setDays] = useState<TimeHorizonDays>(30);
  const [poolAddress, setPoolAddress] = useState<string | undefined>(undefined);

  // Authoring & Replay state (guarded against stale overlapping responses)
  const [authoring, setAuthoring] = useState(false);
  const [authorSteps, setAuthorSteps] = useState<string[]>([]);
  const [authorError, setAuthorError] = useState<string | null>(null);
  const [patching, setPatching] = useState(false);
  const [backtesting, setBacktesting] = useState(false);
  const [backtest, setBacktest] = useState<BacktestResponse | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);
  const replaySeqRef = useRef(0);

  // Selected fill & deterministic trade explanation
  const [selectedFill, setSelectedFill] = useState<BacktestFill | null>(null);
  const [fillExplanation, setFillExplanation] = useState<TradeExplanation | null>(null);
  const [explainingFill, setExplainingFill] = useState(false);

  // Strategy History (SQLite revisions + local session drafts — strictly separate from Journal)
  const [savedStrategies, setSavedStrategies] = useState<SavedStrategyRecord[]>([]);
  const [sessionDrafts, setSessionDrafts] = useState<Draft[]>([]);
  const [savingRevision, setSavingRevision] = useState(false);

  // Live Paper Orb, Deployments, Kills, Journal & SSE
  const [orbs, setOrbs] = useState<PaperOrb[]>([]);
  const [activeOrbId, setActiveOrbId] = useState<string>("");
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [kills, setKills] = useState<KillSwitch[]>([]);
  const [journalEntries, setJournalEntries] = useState<JournalEntry[]>([]);
  const [journalHasMore, setJournalHasMore] = useState(false);
  const [journalNextBefore, setJournalNextBefore] = useState<number | undefined>(undefined);
  const [loadingJournal, setLoadingJournal] = useState(false);
  const [loadingMoreJournal, setLoadingMoreJournal] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);

  const activeOrb = useMemo(
    () => orbs.find((o) => o.id === activeOrbId) ?? orbs[0] ?? null,
    [orbs, activeOrbId],
  );

  const signalData = useMemo(
    () => visualGraph?.nodes.find((n) => n.kind === "signal")?.data as SignalNodeData | undefined,
    [visualGraph],
  );

  const defaultPair: [string, string] = useMemo(() => {
    const p = signalData?.pair;
    if (Array.isArray(p) && p.length === 2 && p[0] && p[1]) return [p[0], p[1]];
    return ["spl:sol", "spl:usdc"];
  }, [signalData]);

  const defaultBaseSymbol = useMemo(() => {
    const raw = signalData?.pairLabel?.split("/")[0]?.trim();
    if (raw) return raw;
    return defaultPair[0].split(":").pop()?.toUpperCase() ?? "SOL";
  }, [signalData, defaultPair]);

  const matchingDeployment = useMemo(() => {
    if (!strategy) return null;
    return (
      deployments.find(
        (d) =>
          (d.strategyName === strategy.name || d.name === strategy.name) &&
          (!activeOrb || String(d.orbId) === String(activeOrb.id)) &&
          d.status !== "stopped",
      ) ?? null
    );
  }, [deployments, strategy, activeOrb]);

  // Run historical Studio backtest with race-free sequence guard
  const runBacktest = useCallback(
    async (
      targetStrategy: AgentixStrategyFile,
      horizon: TimeHorizonDays,
      poolAddr?: string,
    ) => {
      const seq = ++replaySeqRef.current;
      setBacktesting(true);
      setBannerError(null);
      try {
        const res = await api.backtest({
          strategy: targetStrategy,
          days: horizon,
          capitalUsdc: 10_000,
          feeBps: 30,
          slippageBps: 10,
          sweep: true,
          ...(poolAddr ? { poolAddress: poolAddr } : {}),
        });
        if (seq !== replaySeqRef.current) return;
        setBacktest(res);
        setSelectedFill(null);
        setFillExplanation(null);
      } catch (err) {
        if (seq !== replaySeqRef.current) return;
        setBannerError(err instanceof Error ? err.message : "Historical replay failed");
      } finally {
        if (seq === replaySeqRef.current) setBacktesting(false);
      }
    },
    [],
  );

  const loadJournal = useCallback(async () => {
    setLoadingJournal(true);
    try {
      const res = await api.journal(80);
      setJournalEntries(res.entries ?? []);
      setJournalHasMore(Boolean(res.hasMore));
      setJournalNextBefore(res.nextBefore);
    } catch {
      // ignore transient error
    } finally {
      setLoadingJournal(false);
    }
  }, []);

  const loadMoreJournal = useCallback(async () => {
    if (!journalNextBefore || loadingMoreJournal) return;
    setLoadingMoreJournal(true);
    try {
      const res = await api.journal(80, journalNextBefore);
      setJournalEntries((prev) => {
        const seen = new Set(prev.map((e) => e.seq));
        const extra = (res.entries ?? []).filter((e) => !seen.has(e.seq));
        return [...prev, ...extra];
      });
      setJournalHasMore(Boolean(res.hasMore));
      setJournalNextBefore(res.nextBefore);
    } finally {
      setLoadingMoreJournal(false);
    }
  }, [journalNextBefore, loadingMoreJournal]);

  const refreshBootstrap = useCallback(async () => {
    const data = await api.bootstrap();
    setBoot(data);
    setOrbs(data.orbs ?? []);
    setDeployments(data.deployments ?? []);
    setKills(data.kills ?? []);
    setSavedStrategies(data.strategies ?? []);
    setActiveOrbId((prev) =>
      prev && data.orbs.some((o) => o.id === prev) ? prev : data.defaultOrbId || data.orbs[0]?.id || "",
    );
    return data;
  }, []);

  // Initial boot: open directly into populated, editable Composer and run real replay
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await refreshBootstrap();
        if (cancelled) return;
        const starterStrategy = data.starter?.strategy ?? data.templates[0]?.strategy;
        const starterGraph = data.starter?.visualGraph ?? data.templates[0]?.visualGraph;
        if (starterStrategy && starterGraph) {
          setStrategy(starterStrategy);
          setVisualGraph(starterGraph);
          setCheck({ passed: true, refusals: [], warnings: [] });
          setSessionDrafts([
            {
              strategy: starterStrategy,
              visualGraph: starterGraph,
              label: starterStrategy.name,
              at: Date.now(),
              days: 30,
            },
          ]);
          void runBacktest(starterStrategy, 30);
        }
        void loadJournal();
      } catch (err) {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : "Failed to connect to Agentix host");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshBootstrap, runBacktest, loadJournal]);

  // Live SSE subscription (/api/stream)
  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type: string; data: any };
        if (msg.type === "orb" && msg.data?.id) {
          const updated = msg.data as PaperOrb;
          setOrbs((prev) => {
            const idx = prev.findIndex((o) => o.id === updated.id);
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = updated;
              return copy;
            }
            return [updated, ...prev];
          });
        } else if (msg.type === "deployment" && msg.data?.id) {
          const updated = msg.data as Deployment;
          setDeployments((prev) => {
            const without = prev.filter((d) => d.id !== updated.id);
            if (updated.status === "stopped") return without;
            return [updated, ...without];
          });
        } else if (msg.type === "kill") {
          const payload = msg.data as { action?: string; id?: string; kill?: KillSwitch; kills?: KillSwitch[] };
          if (Array.isArray(payload?.kills)) {
            setKills(payload.kills);
          } else if (payload?.action === "raised" && payload.kill) {
            setKills((prev) => [payload.kill!, ...prev.filter((k) => k.id !== payload.kill!.id)]);
          } else if (payload?.action === "lifted" && payload.id) {
            setKills((prev) => prev.filter((k) => k.id !== payload.id));
          }
        } else if (msg.type === "journal" && msg.data?.seq !== undefined) {
          const entry = msg.data as JournalEntry;
          setJournalEntries((prev) => {
            if (prev.some((e) => e.seq === entry.seq)) return prev;
            return [entry, ...prev];
          });
        }
      } catch {
        // ignore malformed stream frame
      }
    };
    return () => {
      es.close();
      setSseConnected(false);
    };
  }, []);

  const recordDraft = useCallback(
    (s: AgentixStrategyFile, g: VisualGraph, label: string, horizon: TimeHorizonDays) => {
      setSessionDrafts((prev) => [{ strategy: s, visualGraph: g, label, at: Date.now(), days: horizon }, ...prev].slice(0, 25));
    },
    [],
  );

  // Build Strategy handler (from New Idea modal)
  const handleBuildStrategy = async (opts: { prompt: string; refineCurrent: boolean; poolQuery?: string }) => {
    setAuthoring(true);
    setAuthorError(null);
    setAuthorSteps([
      "Resolving verified Solana pool via coingecko workerd sandbox",
      "Compiling deterministic agentix: 2 strategy tree",
      "Validating protection posture through composer.wasm",
      "Running historical replay across closed candles",
    ]);
    try {
      const res = await api.author({
        prompt: opts.prompt,
        ...(opts.refineCurrent && strategy ? { previousStrategy: strategy } : {}),
        days,
        ...(opts.poolQuery ? { poolQuery: opts.poolQuery } : {}),
      });
      setStrategy(res.strategy);
      setVisualGraph(res.visualGraph);
      setCheck(res.check ?? { passed: true, refusals: [], warnings: [] });
      const resolvedAddr = res.pool?.poolAddress ?? res.pool?.address;
      setPoolAddress(resolvedAddr);
      recordDraft(res.strategy, res.visualGraph, res.strategy.name, days);
      setShowBuildModal(false);
      setView("composer");
      setShowInsights(true);
      setBannerNotice(res.summary || `Built ${res.strategy.name}`);
      await runBacktest(res.strategy, days, resolvedAddr);
    } catch (err) {
      setAuthorError(err instanceof Error ? err.message : "Could not build strategy");
    } finally {
      setAuthoring(false);
    }
  };

  // Inline Composer field edit -> patch + re-replay immediately
  const handlePatchField = async (inputKey: string, value: number | string) => {
    if (!strategy) return;
    setPatching(true);
    setBannerError(null);
    try {
      const res = await api.patch({
        strategy,
        inputKey,
        value,
        meta: {
          latestPrice: backtest?.pool?.latestPrice,
          priceChangePct: backtest?.pool?.priceChangePct,
        },
      });
      setStrategy(res.strategy);
      setVisualGraph(res.visualGraph);
      setCheck(res.check ?? null);
      recordDraft(res.strategy, res.visualGraph, `${res.strategy.name} (${inputKey}=${value})`, days);
      await runBacktest(res.strategy, days, poolAddress);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Could not update parameter");
    } finally {
      setPatching(false);
    }
  };

  const handleApplySweep = (row: SweepRow) => {
    if (!row.paramKey || row.paramValue === undefined) return;
    void handlePatchField(row.paramKey, row.paramValue);
  };

  const handleLoadTemplate = (tpl: StrategyTemplate) => {
    setStrategy(tpl.strategy);
    setVisualGraph(tpl.visualGraph);
    setCheck({ passed: true, refusals: [], warnings: [] });
    setPoolAddress(undefined);
    recordDraft(tpl.strategy, tpl.visualGraph, tpl.displayName, days);
    setView("composer");
    setBannerNotice(`Loaded ${tpl.displayName}`);
    void runBacktest(tpl.strategy, days);
  };

  const handleRestoreStrategy = async (target: AgentixStrategyFile, label?: string) => {
    // Recompute visualGraph via lightweight patch or bootstrap fallback
    try {
      const res = await api.saveStrategy({ strategy: target, name: label ?? target.name });
      setStrategy(target);
      if (res.strategy.visualGraph) setVisualGraph(res.strategy.visualGraph);
      setSavedStrategies((prev) => [res.strategy, ...prev.filter((s) => s.id !== res.strategy.id)]);
      setPoolAddress(undefined);
      setView("composer");
      setBannerNotice(`Restored ${label ?? target.name} into Composer`);
      void runBacktest(target, days);
    } catch {
      setStrategy(target);
      setView("composer");
      void runBacktest(target, days);
    }
  };

  const handleSaveSnapshot = async (label?: string) => {
    if (!strategy || savingRevision) return;
    setSavingRevision(true);
    setBannerError(null);
    try {
      const res = await api.saveStrategy({
        strategy,
        name: label ?? strategy.name,
      });
      setSavedStrategies((prev) => [res.strategy, ...prev.filter((s) => s.id !== res.strategy.id)]);
      setBannerNotice(`Saved revision v${res.strategy.versionId} of ${res.strategy.name} to Strategy History.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Could not save revision");
    } finally {
      setSavingRevision(false);
    }
  };

  const handleChangeHorizon = (nextDays: TimeHorizonDays) => {
    setDays(nextDays);
    if (strategy) void runBacktest(strategy, nextDays, poolAddress);
  };

  const handleSelectFill = async (fill: BacktestFill) => {
    setSelectedFill(fill);
    setFillExplanation(null);
    setView("composer");
    if (!strategy) return;
    setExplainingFill(true);
    try {
      const exp = await api.explain({
        strategy,
        fill,
        context: {
          poolName: backtest?.pool?.name,
          interval: signalData?.interval,
        },
      });
      setFillExplanation(exp);
    } catch {
      // deterministic summary already displayed
    } finally {
      setExplainingFill(false);
    }
  };

  const handleExportJson = () => {
    if (!strategy) return;
    const blob = new Blob([JSON.stringify(strategy, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${strategy.name || "strategy"}.agentix.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Dock items matching the floating left icon rail in the references
  const navItems: { id: PrimaryView; label: string; icon: typeof Home; badge?: number }[] = [
    { id: "composer", label: "Composer", icon: Home },
    { id: "history", label: "Strategy History", icon: FolderClock, badge: savedStrategies.length || undefined },
    { id: "wallet", label: "Paper Wallet", icon: Wallet },
    { id: "runtime", label: "Deployments & Runtime", icon: Rocket, badge: deployments.length || undefined },
    { id: "threads", label: "Threads & Sandboxes", icon: Cpu },
    { id: "guards", label: "Guardrails & Kill Switch", icon: ShieldAlert, badge: kills.length || undefined },
    { id: "journal", label: "Execution Journal", icon: BookOpen },
  ];

  if (bootError) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="agx-sheet max-w-md rounded-[20px] p-6 text-center">
          <AlertTriangle className="mx-auto h-7 w-7 text-[var(--agx-negative)]" />
          <h1 className="mt-3 text-[20px] font-medium text-[var(--agx-ink)]">Agentix host unreachable</h1>
          <p className="mt-1.5 text-[13px] text-[var(--agx-ink-2)]">{bootError}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="agx-pill-dark mt-4 h-9 rounded-[10px] px-4 text-[13px] font-medium"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  const pageTitle = titleFromStrategy(strategy, visualGraph);
  const orbEquity = activeOrb?.statement?.equityUsd ?? activeOrb?.statement?.cashUsdc ?? activeOrb?.startingUsdc ?? 10_000;
  const reconStatus = activeOrb?.reconciliation?.status;

  return (
    <div className="relative min-h-screen w-full pb-10">
      {/* ─── FLOATING LEFT VERTICAL NAVIGATION DOCK (Reference Signature) ─── */}
      <nav
        aria-label="Workspace Navigation"
        className="fixed bottom-3 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-[16px] bg-white/75 p-1.5 shadow-lg backdrop-blur-xl lg:bottom-auto lg:left-4 lg:top-1/2 lg:translate-x-0 lg:-translate-y-1/2 lg:flex-col"
        style={{ border: "1px solid rgba(255,255,255,0.75)" }}
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = view === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setView(item.id)}
              title={item.label}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              className={`relative flex h-10 w-10 items-center justify-center rounded-[11px] transition-[background-color,color,transform] duration-150 active:scale-[0.96] ${
                active
                  ? "bg-[var(--agx-ink)] text-white shadow-sm"
                  : "text-[var(--agx-ink-2)] hover:bg-white hover:text-[var(--agx-ink)]"
              }`}
            >
              <Icon className="h-[17px] w-[17px]" strokeWidth={active ? 1.9 : 1.55} />
              {item.badge !== undefined && item.badge > 0 && (
                <span
                  className="pointer-events-none absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[9.5px] font-semibold tabular-nums"
                  style={{
                    background:
                      item.id === "guards"
                        ? "var(--agx-negative)"
                        : active
                          ? "#ffffff"
                          : "var(--agx-ink)",
                    color: item.id === "guards" ? "#ffffff" : active ? "var(--agx-ink)" : "#ffffff",
                  }}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}

        <div className="mx-0.5 h-5 w-px bg-black/10 lg:mx-0 lg:my-0.5 lg:h-px lg:w-5" />

        <button
          type="button"
          onClick={() => setShowBuildModal(true)}
          title="Build Strategy (New Idea)"
          aria-label="Build Strategy"
          className="flex h-10 w-10 items-center justify-center rounded-[11px] bg-white/80 text-[var(--agx-ink)] transition-[background-color,transform] duration-150 hover:bg-white active:scale-[0.96]"
        >
          <Plus className="h-[18px] w-[18px]" strokeWidth={1.8} />
        </button>
      </nav>

      {/* ─── MAIN ARCHITECTURAL WORKSPACE ─── */}
      <main className="mx-auto w-full max-w-[1400px] px-4 pt-5 pb-16 sm:px-6 lg:pl-20 lg:pr-8 lg:pt-7 lg:pb-8">
        {/* TOP HEADER ROW */}
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={() => setView("composer")}
              title="Back to Composer"
              aria-label="Agentix Composer Home"
              className="agx-pill flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-[var(--agx-ink)]"
            >
              {view === "composer" ? (
                <img src="/mark.svg" alt="Agentix" className="h-4 w-4" />
              ) : (
                <ArrowLeft className="h-4 w-4" strokeWidth={1.7} />
              )}
            </button>

            <div className="min-w-0">
              <h1 className="truncate text-[28px] font-normal leading-tight tracking-[-0.03em] text-[var(--agx-ink)] sm:text-[34px]">
                {pageTitle}
              </h1>
            </div>
          </div>

          {/* Right Selectors: Paper Orb Status + Horizon */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setView("wallet")}
              className="agx-pill inline-flex h-9 items-center gap-2 rounded-[10px] px-3 text-[12.5px] text-[var(--agx-ink)] tabular-nums"
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{
                  background:
                    reconStatus === "mismatch"
                      ? "var(--agx-negative)"
                      : reconStatus === "matched"
                        ? "var(--agx-positive)"
                        : "var(--agx-ink-3)",
                }}
              />
              <span className="font-medium">{activeOrb?.name ?? "Paper Orb"}</span>
              <span className="text-black/15">|</span>
              <span>{formatUsd(orbEquity, 0)}</span>
            </button>

            <div className="agx-pill inline-flex h-9 items-center gap-0.5 rounded-[10px] p-1">
              {([7, 30, 90] as TimeHorizonDays[]).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => handleChangeHorizon(d)}
                  className={`h-7 rounded-[7px] px-2.5 text-[12px] font-medium tabular-nums transition-colors ${
                    days === d
                      ? "bg-[var(--agx-ink)] text-white"
                      : "text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
                  }`}
                >
                  {d}d
                </button>
              ))}
            </div>
          </div>
        </header>

        {/* SECONDARY FROSTED ACTION TOOLBAR (mirrors reference File / Export / Share / Insights / Edit strip) */}
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowBuildModal(true)}
            className="agx-pill-dark inline-flex h-8.5 items-center gap-1.5 rounded-[9px] px-3.5 text-[12.5px] font-medium"
          >
            <Sparkles className="h-3.5 w-3.5" strokeWidth={1.8} />
            <span>Build Strategy</span>
          </button>

          <button
            type="button"
            disabled={savingRevision || !strategy}
            onClick={() => handleSaveSnapshot()}
            className="agx-pill inline-flex h-8.5 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-[var(--agx-ink)]"
          >
            <BookmarkPlus className="h-3.5 w-3.5 text-[var(--agx-ink-2)]" strokeWidth={1.6} />
            <span>{savingRevision ? "Saving..." : "Save Revision"}</span>
          </button>

          <button
            type="button"
            disabled={backtesting || !strategy}
            onClick={() => strategy && void runBacktest(strategy, days, poolAddress)}
            className="agx-pill inline-flex h-8.5 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-[var(--agx-ink)]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-[var(--agx-ink-2)] ${backtesting ? "animate-spin" : ""}`}
              strokeWidth={1.6}
            />
            <span>Replay</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setView("composer");
              setShowInsights((s) => !s);
            }}
            className={`inline-flex h-8.5 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] transition-colors ${
              showInsights && view === "composer"
                ? "bg-white text-[var(--agx-ink)] font-medium shadow-xs"
                : "agx-pill text-[var(--agx-ink)]"
            }`}
          >
            <Lightbulb className="h-3.5 w-3.5 text-[var(--agx-ink-2)]" strokeWidth={1.6} />
            <span>Get Insights</span>
          </button>

          <button
            type="button"
            onClick={() => setView("runtime")}
            className="agx-pill inline-flex h-8.5 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-[var(--agx-ink)]"
          >
            <Rocket className="h-3.5 w-3.5 text-[var(--agx-ink-2)]" strokeWidth={1.6} />
            <span>
              {deployments.some((d) => d.status === "live")
                ? `Paper Live (${deployments.filter((d) => d.status === "live").length})`
                : "Deploy"}
            </span>
          </button>

          <button
            type="button"
            disabled={!strategy}
            onClick={() => setShowCodeModal(true)}
            className="agx-pill inline-flex h-8.5 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-[var(--agx-ink)]"
          >
            <Code2 className="h-3.5 w-3.5 text-[var(--agx-ink-2)]" strokeWidth={1.6} />
            <span>JSON</span>
          </button>

          <button
            type="button"
            disabled={!strategy}
            onClick={handleExportJson}
            className="agx-pill inline-flex h-8.5 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] text-[var(--agx-ink)]"
          >
            <Download className="h-3.5 w-3.5 text-[var(--agx-ink-2)]" strokeWidth={1.6} />
            <span>Export</span>
          </button>

          <button
            type="button"
            onClick={() => setView("guards")}
            className="agx-pill inline-flex h-8.5 items-center gap-1.5 rounded-[9px] px-3 text-[12.5px]"
            style={{
              color: kills.length > 0 ? "var(--agx-negative)" : "var(--agx-ink)",
              background: kills.length > 0 ? "var(--agx-negative-soft)" : undefined,
            }}
          >
            <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span>{kills.length > 0 ? `Kill Active (${kills.length})` : "Kill Switch"}</span>
          </button>
        </div>

        {/* Truthful Error / Notice Banner */}
        {(bannerError || bannerNotice) && (
          <div
            className="mt-3.5 flex items-center justify-between gap-3 rounded-[11px] px-3.5 py-2 text-[12.5px]"
            style={{
              background: bannerError ? "var(--agx-negative-soft)" : "rgba(255,255,255,0.72)",
              color: bannerError ? "var(--agx-negative)" : "var(--agx-ink)",
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              {bannerError && <AlertTriangle className="h-3.5 w-3.5 shrink-0" />}
              <span className="truncate">{bannerError ?? bannerNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setBannerError(null);
                setBannerNotice(null);
              }}
              aria-label="Dismiss notice"
              className="rounded p-1 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* ─── ACTIVE VIEW CONTENT ─── */}
        <div className="mt-4">
          {view === "composer" && strategy && visualGraph && (
            <div className="space-y-4">
              <StrategyFlowCanvas
                strategy={strategy}
                visualGraph={visualGraph}
                backtest={backtest}
                check={check}
                templates={boot?.templates ?? []}
                activeOrb={activeOrb}
                matchingDeployment={matchingDeployment}
                patching={patching}
                backtesting={backtesting}
                showInsights={showInsights}
                selectedFill={selectedFill}
                fillExplanation={fillExplanation}
                explainingFill={explainingFill}
                onDismissInsights={() => setShowInsights(false)}
                onPatchField={handlePatchField}
                onApplySweep={handleApplySweep}
                onLoadTemplate={handleLoadTemplate}
                onOpenDeploy={() => setView("runtime")}
                onOpenWallet={() => setView("wallet")}
                onOpenReportTab={(t) => setReportTab(t)}
                onOpenCode={() => setShowCodeModal(true)}
                onClearFill={() => {
                  setSelectedFill(null);
                  setFillExplanation(null);
                }}
              />

              <MetricsDeck
                backtest={backtest}
                orb={activeOrb}
                pairLabel={signalData?.pairLabel ?? "SOL / USDC"}
                loading={backtesting}
                onOpenReportTab={(t) => setReportTab(t)}
                onOpenWallet={() => setView("wallet")}
                onSelectFill={handleSelectFill}
              />
            </div>
          )}

          {view === "history" && strategy && (
            <StrategyHistoryPanel
              currentStrategy={strategy}
              savedRevisions={savedStrategies}
              sessionDrafts={sessionDrafts}
              templates={boot?.templates ?? []}
              saving={savingRevision}
              onSaveSnapshot={handleSaveSnapshot}
              onRestoreStrategy={handleRestoreStrategy}
              onLoadTemplate={handleLoadTemplate}
              onOpenNewIdea={() => setShowBuildModal(true)}
            />
          )}

          {view === "wallet" && (
            <PaperWalletPanel
              orbs={orbs}
              activeOrb={activeOrb}
              kills={kills}
              defaultPair={defaultPair}
              defaultBaseSymbol={defaultBaseSymbol}
              onSelectOrb={(id) => setActiveOrbId(id)}
              onCreateOrb={async (opts) => {
                const res = await api.createOrb(opts);
                setOrbs((prev) => [res.orb, ...prev.filter((o) => o.id !== res.orb.id)]);
                setActiveOrbId(res.orb.id);
              }}
              onExecuteTrade={async (opts) => {
                const res = await api.tradeOrb(opts.orbId, {
                  assets: opts.assets,
                  side: opts.side,
                  ...(opts.quoteUsd !== undefined ? { quoteUsd: opts.quoteUsd } : {}),
                  ...(opts.stopLossPct !== undefined ? { stopLossPct: opts.stopLossPct } : {}),
                  ...(opts.missionId !== undefined ? { missionId: opts.missionId } : {}),
                  commandId: opts.commandId,
                });
                setOrbs((prev) => prev.map((o) => (o.id === res.orb.id ? res.orb : o)));
                return {
                  fillPrice: res.fill?.price,
                  protection: res.action.protection,
                  state: res.action.state,
                };
              }}
              onRefresh={async () => {
                if (activeOrb) {
                  const res = await api.reconcileOrb(activeOrb.id);
                  if (res.orb) {
                    setOrbs((prev) => prev.map((o) => (o.id === res.orb!.id ? res.orb! : o)));
                  }
                } else {
                  await refreshBootstrap();
                }
              }}
            />
          )}

          {view === "runtime" && strategy && (
            <DeploymentsPanel
              strategy={strategy}
              check={check}
              orbs={orbs}
              activeOrb={activeOrb}
              deployments={deployments}
              onStageDeploy={async (opts) => {
                const res = await api.deploy({
                  strategy: opts.strategy,
                  orbId: opts.orbId,
                  name: opts.name,
                  review: true,
                });
                setDeployments((prev) => [res.deployment, ...prev.filter((d) => d.id !== res.deployment.id)]);
                return res.deployment;
              }}
              onApproveDeployment={async (id, valuesHash) => {
                const res = await api.approve(id, valuesHash);
                setDeployments((prev) => [res.deployment, ...prev.filter((d) => d.id !== res.deployment.id)]);
              }}
              onPause={async (id) => {
                const res = await api.pauseDeployment(id);
                setDeployments((prev) => [res.deployment, ...prev.filter((d) => d.id !== res.deployment.id)]);
              }}
              onResume={async (id) => {
                const res = await api.resumeDeployment(id);
                setDeployments((prev) => [res.deployment, ...prev.filter((d) => d.id !== res.deployment.id)]);
              }}
              onUndeploy={async (id, close) => {
                const res = await api.undeploy(id, close);
                setDeployments((prev) =>
                  res.deployment.status === "stopped"
                    ? prev.filter((d) => d.id !== id)
                    : [res.deployment, ...prev.filter((d) => d.id !== id)],
                );
              }}
              onLoadDeploymentStrategy={(s, label) => {
                void handleRestoreStrategy(s, label);
              }}
            />
          )}

          {view === "threads" && <ThreadsPanel threads={boot?.threads ?? []} />}

          {view === "guards" && (
            <GuardrailsPanel
              kills={kills}
              orbs={orbs}
              activeOrb={activeOrb}
              sectorPolicy={boot?.sector?.policy}
              onRaiseKill={async (opts) => {
                const res = await api.createKill(opts);
                setKills((prev) => [res.kill, ...prev.filter((k) => k.id !== res.kill.id)]);
                await refreshBootstrap();
              }}
              onLiftKill={async (id) => {
                await api.liftKill(id);
                setKills((prev) => prev.filter((k) => k.id !== id));
              }}
            />
          )}

          {view === "journal" && (
            <JournalPanel
              entries={journalEntries}
              loading={loadingJournal}
              loadingMore={loadingMoreJournal}
              hasMore={journalHasMore}
              sseConnected={sseConnected}
              onRefresh={loadJournal}
              onLoadMore={loadMoreJournal}
            />
          )}
        </div>
      </main>

      {/* ─── MODALS & SHEETS ─── */}
      {showBuildModal && strategy && (
        <NewIdeaPanel
          currentStrategy={strategy}
          templates={boot?.templates ?? []}
          days={days}
          authoring={authoring}
          steps={authorSteps}
          error={authorError}
          onChangeDays={handleChangeHorizon}
          onBuild={handleBuildStrategy}
          onSelectTemplate={handleLoadTemplate}
          onClose={() => setShowBuildModal(false)}
        />
      )}

      {reportTab && (
        <ReportSheet
          tab={reportTab}
          backtest={backtest}
          check={check}
          selectedFillId={selectedFill?.id}
          onChangeTab={setReportTab}
          onSelectFill={handleSelectFill}
          onApplySweep={handleApplySweep}
          onClose={() => setReportTab(null)}
        />
      )}

      {showCodeModal && strategy && (
        <CodeInspectorSheet
          strategy={strategy}
          check={check}
          onClose={() => setShowCodeModal(false)}
        />
      )}
    </div>
  );
}
