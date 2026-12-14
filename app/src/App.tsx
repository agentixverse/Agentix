import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Boxes, FolderClock, Home, OctagonX, Plus, Rocket, ShieldAlert, X } from "lucide-react";
import { api } from "./api";
import { BuildHome, type BuildPhase, type HomeStrategy, type ReplayState } from "./components/BuildHome";
import { InsightsToast, type Insight } from "./components/InsightsToast";
import type { ChatMessage } from "./components/ChatPanel";
import { CodeInspectorSheet } from "./components/CodeInspectorSheet";
import { GuardrailsPage, RuntimePage, ThreadsPage, VersionsPage } from "./components/Pages";
import { ReportSheet } from "./components/ReportSheet";
import { StartDialog } from "./components/StartDialog";
import { StrategyView, type SaveState } from "./components/StrategyView";
import { checkEveryWords, signalOf, strategyTitle } from "./lib/plain";
import type {
  AgentixStrategyFile,
  BacktestFill,
  BacktestResponse,
  BootstrapResponse,
  CheckStrategyResult,
  Deployment,
  JournalEntry,
  KillSwitch,
  PaperOrb,
  ReportTab,
  SavedStrategyRecord,
  StrategyTemplate,
  SweepRow,
  TimeHorizonDays,
  VisualGraph,
} from "./types";

type View = "composer" | "versions" | "runtime" | "threads" | "guards";
type Snapshot = { strategy: AgentixStrategyFile; graph: VisualGraph };

const ACTIVE = ["live", "running", "paused", "awaiting_approval", "winding_down"];

export function App() {
  const [boot, setBoot] = useState<BootstrapResponse | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [view, setView] = useState<View>("composer");
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const [connected, setConnected] = useState(false);

  // The strategy on the Composer
  const [strategy, setStrategy] = useState<AgentixStrategyFile | null>(null);
  const [graph, setGraph] = useState<VisualGraph | null>(null);
  const [check, setCheck] = useState<CheckStrategyResult | null>(null);
  const [poolAddress, setPoolAddress] = useState<string | undefined>();
  const [days, setDays] = useState<TimeHorizonDays>(30);
  const [savedId, setSavedId] = useState<number | null>(null);
  const [versionId, setVersionId] = useState<number | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("unsaved");

  // Replay
  const [backtest, setBacktest] = useState<BacktestResponse | null>(null);
  const [backtestAt, setBacktestAt] = useState<number | null>(null);
  const [backtesting, setBacktesting] = useState(false);
  const [backtestError, setBacktestError] = useState<string | null>(null);
  const [patching, setPatching] = useState(false);
  const testSeq = useRef(0);

  // Build + Ask AI
  const [buildPhase, setBuildPhase] = useState<BuildPhase>("idle");
  const [buildError, setBuildError] = useState<string | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const undoStack = useRef<Snapshot[]>([]);
  const msgId = useRef(0);

  // Runtime state from the host
  const [orbs, setOrbs] = useState<PaperOrb[]>([]);
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [kills, setKills] = useState<KillSwitch[]>([]);
  const [saved, setSaved] = useState<SavedStrategyRecord[]>([]);
  const [journal, setJournal] = useState<JournalEntry[]>([]);

  // Overlays
  const [showStart, setShowStart] = useState(false);
  const [reportTab, setReportTab] = useState<ReportTab | null>(null);
  const [showCode, setShowCode] = useState(false);

  const orb = useMemo(() => orbs.find((o) => o.id === boot?.defaultOrbId) ?? orbs[0] ?? null, [orbs, boot]);
  const active = useMemo(() => deployments.filter((d) => ACTIVE.includes(d.status)), [deployments]);
  const thisDeployment = useMemo(
    () => (strategy ? active.find((d) => (d.strategyName ?? d.name) === strategy.name) ?? null : null),
    [active, strategy],
  );
  const stopped = kills.length > 0;

  // Home: every running and saved strategy, each replayed once on the last 30 days
  const homeStrategies = useMemo<HomeStrategy[]>(() => {
    const out: HomeStrategy[] = [];
    for (const d of active) if (d.strategy) out.push({ key: `dep:${d.id}`, strategy: d.strategy, graph: d.visualGraph, deployment: d });
    for (const sv of saved) {
      const twin = out.find((h) => h.strategy.name === sv.strategy.name && !h.saved);
      if (twin) twin.saved = sv;
      else out.push({ key: `saved:${sv.id}`, strategy: sv.strategy, graph: sv.visualGraph, saved: sv });
    }
    return out;
  }, [active, saved]);
  // Replays are keyed by strategy name. Each one blocks the host for a while, so only running
  // strategies replay on their own; saved ones replay when asked, or reuse a Composer replay.
  const [replays, setReplays] = useState<Record<string, ReplayState>>({});
  const replayBusy = useRef(false);
  const [replayAsk, setReplayAsk] = useState<string[]>([]);
  useEffect(() => {
    if (!boot || replayBusy.current) return;
    const todo = homeStrategies.filter((h) => !replays[h.strategy.name] && (h.deployment || replayAsk.includes(h.strategy.name)));
    if (todo.length === 0) return;
    replayBusy.current = true;
    (async () => {
      for (const h of todo) {
        const name = h.strategy.name;
        setReplays((r) => ({ ...r, [name]: { state: "loading" } }));
        try {
          const res = await api.backtest({ strategy: h.strategy, days: 30, capitalUsdc: 10_000, feeBps: 30, slippageBps: 10 });
          const hold = res.summary.benchmarkReturnPct ?? res.benchmark?.totalReturnPct;
          setReplays((r) => ({ ...r, [name]: { state: "done", ret: res.summary.totalReturnPct, ...(hold !== undefined ? { hold } : {}), at: Date.now() } }));
        } catch (err) {
          setReplays((r) => ({ ...r, [name]: { state: "error", error: err instanceof Error ? err.message : "The replay failed", at: Date.now() } }));
        }
      }
      replayBusy.current = false;
      setReplayAsk((a) => [...a]);
    })();
  }, [boot, homeStrategies, replays, replayAsk]);

  const [dismissed, setDismissed] = useState<string[]>([]);

  const upsertDeployment = useCallback((dep: Deployment) => {
    setDeployments((prev) => [dep, ...prev.filter((d) => d.id !== dep.id)]);
  }, []);

  const say = (text: string, bad = false) => setNotice({ text, bad });

  const replay = useCallback(async (s: AgentixStrategyFile, horizon: TimeHorizonDays, pool?: string) => {
    const seq = ++testSeq.current;
    setBacktesting(true);
    setBacktestError(null);
    try {
      const res = await api.backtest({ strategy: s, days: horizon, capitalUsdc: 10_000, feeBps: 30, slippageBps: 10, sweep: true, ...(pool ? { poolAddress: pool } : {}) });
      if (seq === testSeq.current) {
        setBacktest(res);
        setBacktestAt(Date.now());
      }
      if (horizon === 30) {
        const hold = res.summary.benchmarkReturnPct ?? res.benchmark?.totalReturnPct;
        setReplays((r) => ({ ...r, [s.name]: { state: "done", ret: res.summary.totalReturnPct, ...(hold !== undefined ? { hold } : {}), at: Date.now() } }));
      }
    } catch (err) {
      if (seq === testSeq.current) setBacktestError(err instanceof Error ? err.message : "The replay failed");
    } finally {
      if (seq === testSeq.current) setBacktesting(false);
    }
  }, []);

  const loadJournal = useCallback(async () => {
    try {
      setJournal((await api.journal(60)).entries ?? []);
    } catch {
      /* the journal page says when it is empty */
    }
  }, []);

  const refreshBoot = useCallback(async () => {
    const data = await api.bootstrap();
    setBoot(data);
    setOrbs(data.orbs ?? []);
    setDeployments(data.deployments ?? []);
    setKills(data.kills ?? []);
    setSaved(data.strategies ?? []);
    return data;
  }, []);

  useEffect(() => {
    refreshBoot().catch((err) => setBootError(err instanceof Error ? err.message : "Could not reach the Agentix host"));
    void loadJournal();
  }, [refreshBoot, loadJournal]);

  // Live updates
  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type: string; data: any };
        if (msg.type === "orb" && msg.data?.id) {
          setOrbs((prev) => [msg.data as PaperOrb, ...prev.filter((o) => o.id !== msg.data.id)]);
        } else if (msg.type === "deployment" && msg.data?.id) {
          upsertDeployment(msg.data as Deployment);
        } else if (msg.type === "kill") {
          const p = msg.data as { action?: string; id?: string; kill?: KillSwitch; kills?: KillSwitch[] };
          if (Array.isArray(p.kills)) setKills(p.kills);
          else if (p.action === "raised" && p.kill) setKills((prev) => [p.kill!, ...prev.filter((k) => k.id !== p.kill!.id)]);
          else if (p.action === "lifted" && p.id) setKills((prev) => prev.filter((k) => k.id !== p.id));
        } else if (msg.type === "journal" && msg.data?.seq !== undefined) {
          setJournal((prev) => (prev.some((e) => e.seq === msg.data.seq) ? prev : [msg.data as JournalEntry, ...prev]));
        }
      } catch {
        /* skip a bad frame */
      }
    };
    return () => {
      es.close();
      setConnected(false);
    };
  }, [upsertDeployment]);

  /** Put a strategy on the Composer. */
  const open = useCallback(
    (
      s: AgentixStrategyFile,
      g: VisualGraph,
      opts: { saved?: SavedStrategyRecord; pool?: string; check?: CheckStrategyResult | null; tested?: BacktestResponse } = {},
    ) => {
      setStrategy(s);
      setGraph(g);
      setCheck(opts.check ?? null);
      setPoolAddress(opts.pool);
      setSavedId(opts.saved?.id ?? null);
      setVersionId(opts.saved?.versionId ?? null);
      setSaveState(opts.saved ? "saved" : "unsaved");
      setChat([]);
      undoStack.current = [];
      setView("composer");
      if (opts.tested) {
        testSeq.current++;
        setBacktest(opts.tested);
        setBacktestAt(Date.now());
        setBacktesting(false);
        setBacktestError(null);
      } else {
        setBacktest(null);
        void replay(s, days, opts.pool);
      }
    },
    [days, replay],
  );

  const newStrategy = () => {
    setStrategy(null);
    setGraph(null);
    setBacktest(null);
    setView("composer");
  };

  const handleBuild = async (prompt: string) => {
    setBuildPhase("writing");
    setBuildError(null);
    try {
      const res = await api.author({ prompt, days });
      setBuildPhase("testing");
      const pool = res.pool?.poolAddress ?? res.pool?.address;
      const tested = await api
        .backtest({ strategy: res.strategy, days, capitalUsdc: 10_000, feeBps: 30, slippageBps: 10, sweep: true, ...(pool ? { poolAddress: pool } : {}) })
        .catch(() => undefined);
      open(res.strategy, res.visualGraph, { pool, check: res.check ?? null, tested });
      setChat([
        { id: ++msgId.current, role: "you", text: prompt },
        { id: ++msgId.current, role: "agentix", text: res.summary, steps: res.steps },
      ]);
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : "Could not build that idea");
    } finally {
      setBuildPhase("idle");
    }
  };

  const handleAsk = async (text: string) => {
    if (!strategy || !graph) return;
    setChat((c) => [...c, { id: ++msgId.current, role: "you", text }]);
    setChatBusy(true);
    try {
      const res = await api.author({ prompt: text, previousStrategy: strategy, days });
      undoStack.current.push({ strategy, graph });
      const pool = res.pool?.poolAddress ?? res.pool?.address ?? poolAddress;
      setStrategy(res.strategy);
      setGraph(res.visualGraph);
      setCheck(res.check ?? null);
      setPoolAddress(pool);
      setSaveState("unsaved");
      setChat((c) => [...c, { id: ++msgId.current, role: "agentix", text: res.summary, steps: res.steps, canUndo: true }]);
      await replay(res.strategy, days, pool);
    } catch (err) {
      setChat((c) => [...c, { id: ++msgId.current, role: "agentix", text: err instanceof Error ? err.message : "That change did not work", error: true }]);
    } finally {
      setChatBusy(false);
    }
  };

  const handleUndo = () => {
    const prev = undoStack.current.pop();
    if (!prev) return;
    setStrategy(prev.strategy);
    setGraph(prev.graph);
    setSaveState("unsaved");
    setChat((c) => [...c.map((m) => ({ ...m, canUndo: false })), { id: ++msgId.current, role: "agentix", text: "Undone. Back to the previous rules." }]);
    void replay(prev.strategy, days, poolAddress);
  };

  const handlePatch = useCallback(
    async (inputKey: string, value: number) => {
      if (!strategy || !graph) return;
      setPatching(true);
      try {
        const res = await api.patch({ strategy, inputKey, value, meta: { latestPrice: backtest?.pool?.latestPrice, priceChangePct: backtest?.pool?.priceChangePct } });
        undoStack.current.push({ strategy, graph });
        setStrategy(res.strategy);
        setGraph(res.visualGraph);
        setCheck(res.check ?? null);
        setSaveState("unsaved");
        await replay(res.strategy, days, poolAddress);
      } catch (err) {
        say(err instanceof Error ? err.message : "Could not change that number", true);
      } finally {
        setPatching(false);
      }
    },
    [strategy, graph, backtest, days, poolAddress, replay],
  );

  const handleSave = async () => {
    if (!strategy) return;
    setSaveState("saving");
    try {
      const res = await api.saveStrategy({ ...(savedId ? { id: savedId } : {}), strategy, name: strategy.name });
      setSavedId(res.strategy.id);
      setVersionId(res.strategy.versionId);
      setSaved((prev) => [res.strategy, ...prev.filter((s) => s.id !== res.strategy.id)]);
      setSaveState("saved");
    } catch (err) {
      setSaveState("unsaved");
      say(err instanceof Error ? err.message : "Could not save", true);
    }
  };

  const stopDeployment = async (d: Deployment) => {
    upsertDeployment((await api.undeploy(d.id, true)).deployment);
  };

  const handleDeploy = async () => {
    if (!strategy || !orb) throw new Error("The host has no paper venue ready");
    for (const d of active) await stopDeployment(d);
    const staged = await api.deploy({ strategy, orbId: orb.id, name: strategy.name, review: true });
    upsertDeployment(staged.deployment);
    let dep = staged.deployment;
    if (dep.status === "awaiting_approval" && dep.valuesHash) {
      dep = (await api.approve(dep.id, dep.valuesHash)).deployment;
      upsertDeployment(dep);
    }
    setShowStart(false);
    say(`${strategyTitle(strategy)} is running on paper. Watch it in Runtime.`);
  };

  const confirmStop = async (d: Deployment) => {
    if (!window.confirm(`Stop ${strategyTitle(d.strategy ?? d)}? Anything it holds will be sold.`)) return;
    try {
      await stopDeployment(d);
      say(`${strategyTitle(d.strategy ?? d)} stopped.`);
    } catch (err) {
      say(err instanceof Error ? err.message : "Could not stop it", true);
    }
  };

  const act = async (fn: () => Promise<{ deployment: Deployment }>) => {
    try {
      upsertDeployment((await fn()).deployment);
    } catch (err) {
      say(err instanceof Error ? err.message : "That did not work", true);
    }
  };

  const pullKill = async (level: "reduce" | "flatten") => {
    const words = level === "flatten" ? "Sell everything and stop all strategies?" : "Stop all new buys?";
    if (!window.confirm(words)) return;
    try {
      const res = await api.createKill({ level, reason: "Pulled from the app", scope: "sector" });
      setKills((prev) => [res.kill, ...prev.filter((k) => k.id !== res.kill.id)]);
      await refreshBoot();
    } catch (err) {
      say(err instanceof Error ? err.message : "Could not pull the kill switch", true);
    }
  };

  const liftKill = async (k: KillSwitch) => {
    try {
      await api.liftKill(k.id);
      setKills((prev) => prev.filter((x) => x.id !== k.id));
    } catch (err) {
      say(err instanceof Error ? err.message : "Could not lift it", true);
    }
  };

  const explain = async (fill: BacktestFill) => {
    if (!strategy) return null;
    try {
      return await api.explain({ strategy, fill, context: { poolName: backtest?.pool?.name, interval: signalOf(graph)?.interval } });
    } catch {
      return null;
    }
  };

  const download = () => {
    if (!strategy) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(strategy, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${strategy.name}.agentix.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openHome = (h: HomeStrategy) => {
    if (h.graph) open(h.strategy, h.graph, h.saved ? { saved: h.saved } : {});
    else say("This strategy has no picture to show in the Composer.", true);
  };
  const insights: Insight[] = (() => {
    const out: Insight[] = [];
    const now = Date.now();
    if (stopped) out.push({ key: "kill", title: "The kill switch is on", body: "Nothing will buy until you lift it in Guardrails.", action: { label: "Guardrails", run: () => setView("guards") } });
    for (const h of homeStrategies) {
      const r = replays[h.strategy.name];
      const name = strategyTitle(h.strategy);
      if (r?.state === "error") out.push({ key: `err:${h.key}`, title: `${name} can't be replayed`, body: r.error, action: { label: "Open", run: () => openHome(h) } });
      const d = h.deployment;
      const started = d?.createdAt ? Number(new Date(d.createdAt)) : undefined;
      if (d && ["live", "running"].includes(d.status) && (d.fillsCount ?? 0) === 0 && started && now - started > 3_600_000) {
        const hours = Math.round((now - started) / 3_600_000);
        out.push({ key: `idle:${h.key}`, title: `${name} hasn't traded yet`, body: `It has run for ${hours} h without its buy rule triggering. A looser number on the "Buy when" card would make it trade more.`, action: { label: "Open", run: () => openHome(h) } });
      }
      if (r?.state === "done" && r.hold !== undefined && r.ret < r.hold - 1) {
        out.push({ key: `trail:${h.key}`, title: `${name} trails holding`, body: `On the last 30 days it made ${r.ret.toFixed(2)}% while just holding made ${r.hold.toFixed(2)}%.`, action: { label: "Open", run: () => openHome(h) } });
      }
    }
    const refused = journal.filter((e) => now - Number(new Date(e.at)) < 86_400_000 && /refus/i.test(`${e.type} ${e.summary ?? ""}`)).length;
    if (refused > 0) out.push({ key: `refused:${refused}`, title: `The Door refused ${refused} ${refused === 1 ? "order" : "orders"} today`, body: "Each refusal and its reason is in the Runtime journal.", action: { label: "Runtime", run: () => setView("runtime") } });
    return out.filter((i) => !dismissed.includes(i.key));
  })();

  if (bootError) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="agx-sheet max-w-md rounded-[20px] p-6 text-center">
          <AlertTriangle className="mx-auto h-7 w-7 text-[var(--agx-negative)]" />
          <h1 className="mt-3 text-[20px] text-[var(--agx-ink)]">The Agentix host is not reachable</h1>
          <p className="mt-1.5 text-[13px] text-[var(--agx-ink-2)]">{bootError}</p>
          <button type="button" onClick={() => window.location.reload()} className="agx-pill-dark mt-4 h-9 rounded-[10px] px-4 text-[13px] font-medium">
            Try again
          </button>
        </div>
      </div>
    );
  }

  const dock: { id: View; label: string; Icon: typeof Home; count?: number; alert?: boolean }[] = [
    { id: "composer", label: "Composer", Icon: Home },
    { id: "versions", label: "Versions", Icon: FolderClock },
    { id: "runtime", label: "Runtime", Icon: Rocket, count: active.length || undefined },
    { id: "threads", label: "Threads", Icon: Boxes },
    { id: "guards", label: "Guardrails", Icon: ShieldAlert, alert: stopped },
  ];

  const venueThread = boot?.threads.find((t) => t.name === orb?.thread);

  return (
    <div className="relative min-h-screen w-full">
      {/* Floating dock */}
      <nav
        aria-label="Agentix"
        className="fixed bottom-3 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-[16px] bg-white/75 p-1.5 shadow-lg backdrop-blur-xl lg:bottom-auto lg:left-4 lg:top-1/2 lg:translate-x-0 lg:-translate-y-1/2 lg:flex-col"
        style={{ border: "1px solid rgba(255,255,255,0.75)" }}
      >
        {dock.map(({ id, label, Icon, count, alert }) => {
          const on = view === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setView(id)}
              aria-label={label}
              aria-current={on ? "page" : undefined}
              className={`group relative flex h-10 w-10 items-center justify-center rounded-[11px] transition-[background-color,color,transform] duration-150 active:scale-[0.96] ${
                on ? "bg-[var(--agx-ink)] text-white shadow-sm" : alert ? "text-[var(--agx-negative)] hover:bg-white" : "text-[var(--agx-ink-2)] hover:bg-white hover:text-[var(--agx-ink)]"
              }`}
            >
              <Icon className="h-[17px] w-[17px]" strokeWidth={on ? 1.9 : 1.55} />
              {count !== undefined && (
                <span className={`pointer-events-none absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[9.5px] font-semibold tabular-nums ${on ? "bg-white text-[var(--agx-ink)]" : "bg-[var(--agx-ink)] text-white"}`}>
                  {count}
                </span>
              )}
              <span className="pointer-events-none absolute left-[calc(100%+10px)] top-1/2 hidden -translate-y-1/2 whitespace-nowrap rounded-[7px] bg-[var(--agx-ink)] px-2 py-1 text-[11.5px] text-white opacity-0 transition-opacity group-hover:opacity-100 lg:block">
                {label}
              </span>
            </button>
          );
        })}
        <div className="mx-0.5 h-5 w-px bg-black/10 lg:mx-0 lg:my-0.5 lg:h-px lg:w-5" />
        <button
          type="button"
          onClick={newStrategy}
          aria-label="New strategy"
          className="group relative flex h-10 w-10 items-center justify-center rounded-[11px] bg-white/80 text-[var(--agx-ink)] transition-[background-color,transform] duration-150 hover:bg-white active:scale-[0.96]"
        >
          <Plus className="h-[18px] w-[18px]" strokeWidth={1.8} />
          <span className="pointer-events-none absolute left-[calc(100%+10px)] top-1/2 hidden -translate-y-1/2 whitespace-nowrap rounded-[7px] bg-[var(--agx-ink)] px-2 py-1 text-[11.5px] text-white opacity-0 transition-opacity group-hover:opacity-100 lg:block">
            New strategy
          </span>
        </button>
      </nav>

      <main className="mx-auto w-full max-w-[1400px] px-4 pb-24 pt-5 sm:px-6 lg:pb-10 lg:pl-20 lg:pr-8 lg:pt-7">
        {stopped && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--agx-negative-soft)] px-3.5 py-2 text-[13px] text-[var(--agx-negative)]">
            <span className="inline-flex items-center gap-2">
              <OctagonX className="h-4 w-4" /> The kill switch is on. Nothing will buy until you lift it.
            </span>
            <button type="button" onClick={() => setView("guards")} className="h-7 rounded-[8px] bg-white/70 px-3 text-[12.5px] font-medium text-[var(--agx-ink)] hover:bg-white">
              Open Guardrails
            </button>
          </div>
        )}

        {notice && (
          <div
            className="mb-4 flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-2 text-[13px] agx-enter"
            style={{ background: notice.bad ? "var(--agx-negative-soft)" : "rgba(255,255,255,0.72)", color: notice.bad ? "var(--agx-negative)" : "var(--agx-ink)" }}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="rounded p-1 opacity-70 hover:opacity-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {view === "composer" && (!strategy || !graph) && (
          <BuildHome
            days={days}
            phase={buildPhase}
            error={buildError}
            strategies={homeStrategies}
            replays={replays}
            loading={!boot}
            onReplay={(name) => setReplayAsk((a) => (a.includes(name) ? a : [...a, name]))}
            orb={orb}
            threads={boot?.threads ?? []}
            journal={journal}
            onBuild={handleBuild}
            onOpen={openHome}
            onGo={(v) => setView(v)}
          />
        )}

        {view === "composer" && strategy && graph && (
          <StrategyView
            strategy={strategy}
            graph={graph}
            backtest={backtest}
            backtestAt={backtestAt}
            backtesting={backtesting}
            backtestError={backtestError}
            patching={patching}
            days={days}
            saveState={saveState}
            versionId={versionId}
            deployment={thisDeployment}
            chat={chat}
            chatBusy={chatBusy}
            onChangeDays={(d) => {
              setDays(d);
              void replay(strategy, d, poolAddress);
            }}
            onReplay={() => void replay(strategy, days, poolAddress)}
            onPatch={handlePatch}
            onSave={handleSave}
            onStart={() => setShowStart(true)}
            onPause={() => thisDeployment && act(() => api.pauseDeployment(thisDeployment.id))}
            onResume={() => thisDeployment && act(() => api.resumeDeployment(thisDeployment.id))}
            onStop={() => thisDeployment && confirmStop(thisDeployment)}
            onNew={newStrategy}
            onOpenReport={() => setReportTab("Overview")}
            onOpenCode={() => setShowCode(true)}
            onDownload={download}
            onExplain={explain}
            onAsk={handleAsk}
            onUndo={handleUndo}
          />
        )}

        {view === "versions" && (
          <VersionsPage
            saved={saved}
            currentId={savedId}
            onOpen={(s) => {
              if (s.visualGraph) open(s.strategy, s.visualGraph, { saved: s });
              else say("This version was saved without its picture, so it cannot open in the Composer.", true);
            }}
            onDelete={async (s) => {
              if (!window.confirm(`Delete ${strategyTitle(s.strategy)}?`)) return;
              try {
                await api.deleteStrategy(s.id);
                setSaved((prev) => prev.filter((x) => x.id !== s.id));
                if (savedId === s.id) {
                  setSavedId(null);
                  setVersionId(null);
                  setSaveState("unsaved");
                }
              } catch (err) {
                say(err instanceof Error ? err.message : "Could not delete", true);
              }
            }}
            onNew={newStrategy}
          />
        )}

        {view === "runtime" && (
          <RuntimePage
            deployments={active}
            journal={journal}
            connected={connected}
            onOpen={(d) => {
              if (d.strategy && d.visualGraph) open(d.strategy, d.visualGraph);
            }}
            onPause={(d) => act(() => api.pauseDeployment(d.id))}
            onResume={(d) => act(() => api.resumeDeployment(d.id))}
            onStop={confirmStop}
            onNew={newStrategy}
          />
        )}

        {view === "threads" && <ThreadsPage threads={boot?.threads ?? []} />}

        {view === "guards" && (
          <GuardrailsPage
            kills={kills}
            sectorName={boot?.sector?.name}
            sectorMode={boot?.status?.mode}
            policy={boot?.sector?.policy}
            running={active.length}
            onKill={pullKill}
            onLift={liftKill}
          />
        )}
      </main>

      <InsightsToast insights={insights} onDismiss={(k) => setDismissed((d) => [...d, k])} />

      {showStart && strategy && graph && (
        <StartDialog
          title={strategyTitle(strategy)}
          graph={graph}
          venue={venueThread ? `${venueThread.name} thread${venueThread.simulated ? " · simulated fills" : ""}` : orb?.thread ?? "paper"}
          checkEvery={checkEveryWords(strategy.explore)}
          running={active.find((d) => d.id !== thisDeployment?.id) ?? null}
          onConfirm={handleDeploy}
          onClose={() => setShowStart(false)}
        />
      )}

      {reportTab && (
        <ReportSheet
          tab={reportTab}
          backtest={backtest}
          check={check}
          onChangeTab={setReportTab}
          onSelectFill={() => undefined}
          onApplySweep={(row: SweepRow) => {
            if (row.paramKey && row.paramValue !== undefined) void handlePatch(row.paramKey, Number(row.paramValue));
            setReportTab(null);
          }}
          onClose={() => setReportTab(null)}
        />
      )}

      {showCode && strategy && <CodeInspectorSheet strategy={strategy} check={check} onClose={() => setShowCode(false)} />}
    </div>
  );
}
