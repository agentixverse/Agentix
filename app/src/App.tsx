import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NeedsYou } from "./components/NeedsYou";
import { AlertTriangle, BookOpen, Boxes, Columns3, Home, OctagonX, Orbit, Plus, ShieldAlert } from "lucide-react";
import { api, DraftConflictError } from "./api";
import { StrategiesBoard, type BoardColumn } from "./components/Board";
import { BuildHome, type BuildPhase, type HomeStrategy, type ReplayState } from "./components/BuildHome";
import { InsightsToast, type Insight } from "./components/InsightsToast";
import { Toaster } from "./components/Toaster";
import { toast } from "sonner";
import {
  dispatchAgentEvent,
  newAgentRequestId,
  notifyAgentStreamReconnect,
} from "./lib/useAgentConversation";
import type { AgentHarnessEvent, AgentPreferences, AssistantView } from "./types";
import { GuardrailsPage, ThreadsPage } from "./components/Pages";
import { JournalPage } from "./components/JournalPage";
import { OrbsPage } from "./components/OrbsPage";
import { SectorSelector } from "./components/SectorSelector";
import { StartDialog } from "./components/StartDialog";
import { StrategyView, type SaveState } from "./components/StrategyView";
import { blankStrategy, isIncompleteDraft, newDraftId, newOperationId } from "./lib/blank";
import { returnFocus } from "./lib/focusReturn";
import { trackDockSpace } from "./lib/frame";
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
  SavedStrategyRecord,
  StrategyTemplate,
  TimeHorizonDays,
  VisualGraph,
} from "./types";

type View = AssistantView;

/** Every page has a real URL, so back, forward, reload and shared links all work. */
const PATH: Record<Exclude<AssistantView, "composer">, string> = {
  home: "/",
  board: "/strategies",
  orbs: "/orbs",
  journal: "/journal",
  threads: "/threads",
  guards: "/guardrails",
};

/**
 * Each sector remembers the last page you were on and when you left it.
 * Coming back within 15 minutes returns you there; after that you start from home.
 * Two timestamps compared once, on entry; no timer runs.
 */
const RESUME_WINDOW_MS = 15 * 60 * 1000;
function rememberRoute(sectorId: string, path: string, at = Date.now()) {
  try {
    localStorage.setItem(`agx.route.${sectorId}`, JSON.stringify({ path, at }));
  } catch {
    /* private window: nothing to remember */
  }
}
function resumeRoute(sectorId: string, now = Date.now()): string {
  try {
    const rec = JSON.parse(localStorage.getItem(`agx.route.${sectorId}`) ?? "null") as { path?: string; at?: number } | null;
    if (rec?.path && typeof rec.at === "number" && now - rec.at <= RESUME_WINDOW_MS) return rec.path;
  } catch {
    /* unreadable record: start from home */
  }
  return "/";
}

type Route = { view: View; strategyId?: number; orbId?: string; draft?: boolean };

function parseRoute(path: string): Route {
  const clean = path.split(/[?#]/)[0] ?? "";
  const parts = clean.replace(/\/+$/, "").split("/").filter(Boolean);
  const [a, b] = parts;
  if (!a) return { view: "home" };
  if (a === "strategies") {
    if (b === "new") return { view: "composer" };
    if (b === "draft") return { view: "composer", draft: true };
    return b && /^\d+$/.test(b) ? { view: "composer", strategyId: Number(b) } : { view: "board" };
  }
  if (a === "new") return { view: "composer" };
  if (a === "draft") return { view: "composer", draft: true };
  if (a === "orbs") return b ? { view: "orbs", orbId: decodeURIComponent(b) } : { view: "orbs" };
  if (a === "journal") return { view: "journal" };
  if (a === "threads") return { view: "threads" };
  if (a === "guardrails") return { view: "guards" };
  return { view: "home" };
}
const ACTIVE = ["live", "running", "starting", "paused", "awaiting_approval", "winding_down"];

function readDraftIdFromUrl(): string | null {
  try {
    const d = new URLSearchParams(window.location.search).get("draft")?.trim();
    return d ? d : null;
  } catch {
    return null;
  }
}

function buildStrategyUrl(
  basePath: string,
  opts: { preserveSearch?: boolean; draftId?: string } = {},
): string {
  const params = opts.preserveSearch ? new URLSearchParams(window.location.search) : new URLSearchParams();
  if (opts.draftId) params.set("draft", opts.draftId);
  else params.delete("draft");
  const q = params.toString();
  return `${basePath}${q ? `?${q}` : ""}`;
}

export function App() {
  const [boot, setBoot] = useState<BootstrapResponse | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const sectorId = boot?.sectors?.find((x) => x.current)?.id ?? null;
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const navigate = useCallback((to: string, replace = false) => {
    const currentFull = `${window.location.pathname}${window.location.search}`;
    if (to !== currentFull) {
      if (replace) window.history.replaceState(null, "", to);
      else window.history.pushState(null, "", to);
    }
    setPath(window.location.pathname);
    window.scrollTo({ top: 0 });
  }, []);
  const route = useMemo(() => parseRoute(path), [path]);
  const view = route.view;
  useEffect(() => {
    if (sectorId) rememberRoute(sectorId, path);
  }, [sectorId, path]);
  // Back on a page: the last thing you pressed here lights up (see lib/focusReturn).
  useEffect(() => {
    const id = requestAnimationFrame(returnFocus);
    return () => cancelAnimationFrame(id);
  }, [path]);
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
  const [sessionKey, setSessionKey] = useState(0);

  // Replay (scoped to the active strategy session via testSeq + reset on open/new)
  const [backtest, setBacktest] = useState<BacktestResponse | null>(null);
  const [backtestAt, setBacktestAt] = useState<number | null>(null);
  const [backtesting, setBacktesting] = useState(false);
  const [backtestError, setBacktestError] = useState<string | null>(null);
  const [patching, setPatching] = useState(false);
  const testSeq = useRef(0);

  // Build + ask the agent + host-owned draft revisions
  const [buildPhase, setBuildPhase] = useState<BuildPhase>("idle");
  const [buildError, setBuildError] = useState<string | null>(null);
  const [draftId, setDraftId] = useState<string>(() => readDraftIdFromUrl() ?? newDraftId());
  const draftIdRef = useRef<string>(draftId);
  const draftHeadRef = useRef<string | null>(null);
  const inFlightCommitsRef = useRef<number>(0);
  const draftInitPromiseRef = useRef<Promise<void> | null>(null);
  const draftSessionSeq = useRef(0);
  const [canUndo, setCanUndo] = useState(false);
  const [draftConflict, setDraftConflict] = useState<{ message: string; onReload: () => void } | null>(null);
  const [agentPrefs, setAgentPrefs] = useState<AgentPreferences>({
    autoBacktestOnEdit: false,
    notes: [],
    version: 0,
    updatedAt: null,
  });
  const opening = useRef(false);
  const agentRequest = useRef(0);

  // Runtime state from the host
  const [orbs, setOrbs] = useState<PaperOrb[]>([]);
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [kills, setKills] = useState<KillSwitch[]>([]);
  const [saved, setSaved] = useState<SavedStrategyRecord[]>([]);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  // Which deployment each mission belongs to, so the journal can be split per strategy
  const [missionDep, setMissionDep] = useState<Record<string, string>>({});
  const [journalMore, setJournalMore] = useState<number | undefined>(undefined);
  const [journalLoadingMore, setJournalLoadingMore] = useState(false);

  // Overlays
  const [showStart, setShowStart] = useState(false);

  const orb = useMemo(() => orbs.find((o) => o.id === boot?.defaultOrbId) ?? orbs[0] ?? null, [orbs, boot]);
  const active = useMemo(() => deployments.filter((d) => ACTIVE.includes(d.status)), [deployments]);
  const thisDeployment = useMemo(
    () => (strategy ? active.find((d) => (savedId !== null ? d.strategyId === savedId : (d.strategyName ?? d.name) === strategy.name)) ?? null : null),
    [active, strategy, savedId],
  );
  const stopped = kills.length > 0;

  // A strategy is a container: its id stays, its content changes by version, and each deploy is one run.
  const boardColumns = useMemo<BoardColumn[]>(() => {
    const cols = new Map<string, BoardColumn>();
    for (const sv of saved) cols.set(`s:${sv.id}`, { key: `s:${sv.id}`, strategy: sv.strategy, graph: sv.visualGraph ?? undefined, saved: sv, runs: [] });
    const newest = [...deployments].sort((x, y) => Number(y.id) - Number(x.id));
    for (const d of newest) {
      const key = d.strategyId !== undefined && cols.has(`s:${d.strategyId}`) ? `s:${d.strategyId}` : `d:${d.id}`;
      let col = cols.get(key);
      if (!col) {
        if (!d.strategy) continue;
        col = { key, strategy: d.strategy, graph: d.visualGraph ?? undefined, runs: [] };
        cols.set(key, col);
      }
      col.runs.push({ deployment: d, feed: [], orbName: orbs.find((o) => o.id === d.orbId)?.name });
    }
    const runOf = new Map<string, BoardColumn["runs"][number]>();
    for (const col of cols.values()) {
      for (const r of col.runs) runOf.set(String(r.deployment.id), r);
      col.deployment = col.runs.find((r) => ACTIVE.includes(r.deployment.status))?.deployment;
    }
    for (const e of journal) {
      const dep = e.deploymentId != null ? String(e.deploymentId) : e.missionId ? missionDep[e.missionId] : undefined;
      if (dep) runOf.get(dep)?.feed.push(e);
    }
    for (const r of runOf.values()) r.feed.sort((x, y) => y.seq - x.seq);
    return [...cols.values()];
  }, [deployments, saved, journal, missionDep, orbs]);

  // Home: the same strategies, each replayed once on the last 30 days
  const homeStrategies: HomeStrategy[] = boardColumns;
  // Replays are keyed by strategy name. Each one blocks the host for a while, so only running
  // strategies replay on their own; saved ones replay when asked, or reuse a Composer replay.
  const [replays, setReplays] = useState<Record<string, ReplayState>>({});
  const replayBusy = useRef(false);
  const checkedSavedReplays = useRef(new Set<string>());
  const [replayAsk, setReplayAsk] = useState<string[]>([]);
  useEffect(() => {
    if (!boot || replayBusy.current) return;
    const todo = homeStrategies.filter(
      (h) => !replays[h.strategy.name] && (replayAsk.includes(h.strategy.name) || (h.deployment && !checkedSavedReplays.current.has(h.strategy.name))),
    );
    if (todo.length === 0) return;
    replayBusy.current = true;
    (async () => {
      for (const h of todo) {
        const name = h.strategy.name;
        const explicitAsk = replayAsk.includes(name);
        checkedSavedReplays.current.add(name);
        setReplays((r) => ({ ...r, [name]: { state: "loading" } }));
        try {
          const ask = { strategy: h.strategy, days: 30 as const, capitalUsdc: 10_000, feeBps: 30, slippageBps: 10 };
          const cached = (await api.savedReplay(ask).catch(() => ({ report: null }))).report;
          const res = cached ?? (explicitAsk || agentPrefs.autoBacktestOnEdit ? await api.backtest({ ...ask, sweep: false }) : null);
          if (!res) {
            setReplays((r) => {
              const next = { ...r };
              delete next[name];
              return next;
            });
            continue;
          }
          const hold = res.summary.benchmarkReturnPct ?? res.benchmark?.totalReturnPct;
          setReplays((r) => ({ ...r, [name]: { state: "done", ret: res.summary.totalReturnPct, ...(hold !== undefined ? { hold } : {}), at: res.replayedAt ?? Date.now() } }));
        } catch (err) {
          setReplays((r) => ({ ...r, [name]: { state: "error", error: err instanceof Error ? err.message : "Replay failed", at: Date.now() } }));
        }
      }
      replayBusy.current = false;
      setReplayAsk((a) => a.filter((n) => !todo.some((h) => h.strategy.name === n)));
    })();
  }, [boot, homeStrategies, replays, replayAsk, agentPrefs.autoBacktestOnEdit]);

  const [dismissed, setDismissed] = useState<string[]>([]);

  const upsertDeployment = useCallback((dep: Deployment) => {
    setDeployments((prev) => [dep, ...prev.filter((d) => d.id !== dep.id)]);
  }, []);

  /** Every app message goes to the one toaster; errors stay longer. */
  const say = (text: string, bad = false, action?: { label: string; onClick: () => void }) => {
    if (bad) toast.error(text, { duration: 8000 });
    else toast.success(text, { duration: 4500, action });
  };

  /**
   * Show the replay of these rules on this window: the one the host kept, if there is one (no waiting), else a new
   * one. `fresh` (the refresh button) always replays again, on the newest candles. `cachedOnly` only reads a kept
   * replay (~5 ms) and never spawns a fresh backtest worker until the user asks for Backtest.
   */
  const replay = useCallback(async (s: AgentixStrategyFile, horizon: TimeHorizonDays, pool?: string, fresh = false, cachedOnly = false) => {
    const seq = ++testSeq.current;
    setBacktestError(null);
    if ("children" in s.tree && s.tree.children.length === 0) {
      setBacktest(null);
      setBacktestAt(null);
      setBacktesting(false);
      return;
    }
    const body = { strategy: s, days: horizon, capitalUsdc: 10_000, feeBps: 30, slippageBps: 10, ...(pool ? { poolAddress: pool } : {}) };
    const withSweep = (res: BacktestResponse) => {
      if (res.sweep) return;
      // the parameter sweep follows; the report's Parameter sweep section fills in when it lands
      void api
        .sweep(body)
        .then((r) => seq === testSeq.current && setBacktest((b) => (b ? { ...b, sweep: r.sweep } : b)))
        .catch(() => {});
    };
    if (!fresh) {
      const kept = await api.savedReplay(body).catch(() => ({ report: null }));
      if (kept.report && seq === testSeq.current) {
        setBacktest(kept.report);
        setBacktestAt(kept.report.replayedAt ?? null);
        setBacktesting(false);
        if (!cachedOnly) withSweep(kept.report);
        return;
      }
      if (cachedOnly) return;
    }
    setBacktesting(true);
    try {
      const res = await api.backtest({ ...body, sweep: false });
      if (seq === testSeq.current) {
        setBacktest(res);
        setBacktestAt(res.replayedAt ?? Date.now());
        withSweep(res);
      }
      if (seq === testSeq.current && horizon === 30) {
        const hold = res.summary.benchmarkReturnPct ?? res.benchmark?.totalReturnPct;
        setReplays((r) => ({ ...r, [s.name]: { state: "done", ret: res.summary.totalReturnPct, ...(hold !== undefined ? { hold } : {}), at: Date.now() } }));
      }
    } catch (err) {
      if (seq === testSeq.current) setBacktestError(err instanceof Error ? err.message : "Replay failed");
    } finally {
      if (seq === testSeq.current) setBacktesting(false);
    }
  }, []);

  const loadJournal = useCallback(async () => {
    try {
      const res = await api.journal(200);
      if (sectorIdRef.current && res.sectorId !== sectorIdRef.current) return;
      setJournal(res.entries ?? []);
      setJournalMore(res.hasMore ? res.nextBefore : undefined);
      const next: Record<string, string> = {};
      for (const x of res.missions ?? []) next[String(x.id)] = String(x.deployment_id);
      setMissionDep(next);
    } catch {
      /* the journal page says when it is empty */
    }
  }, []);

  const loadOlderJournal = async () => {
    if (!journalMore || journalLoadingMore) return;
    setJournalLoadingMore(true);
    try {
      const res = await api.journal(200, journalMore);
      if (res.sectorId !== sectorIdRef.current) return;
      setJournal((prev) => [...prev, ...(res.entries ?? []).filter((e) => !prev.some((x) => x.seq === e.seq))]);
      setMissionDep((m) => {
        const next = { ...m };
        for (const x of res.missions ?? []) next[String(x.id)] = String(x.deployment_id);
        return next;
      });
      setJournalMore(res.hasMore ? res.nextBefore : undefined);
    } catch (err) {
      say(err instanceof Error ? err.message : "Could not load older entries", true);
    } finally {
      setJournalLoadingMore(false);
    }
  };

  const sectorIdRef = useRef<string | undefined>(undefined);
  const applyBoot = useCallback((data: BootstrapResponse) => {
    const prevSector = sectorIdRef.current;
    const nextSector = data.sector?.id;
    sectorIdRef.current = nextSector;
    setBoot(data);
    setOrbs(data.orbs ?? []);
    setDeployments(data.deployments ?? []);
    setKills(data.kills ?? []);
    setSaved(data.strategies ?? []);
    if (prevSector && nextSector && prevSector !== nextSector) {
      agentRequest.current++;
      const nextDraftId = newDraftId();
      draftIdRef.current = nextDraftId;
      setDraftId(nextDraftId);
      draftHeadRef.current = null;
      setCanUndo(false);
      setBuildError(null);
      setShowStart(false);
      testSeq.current++;
      setBacktesting(false);
      setJournal([]);
      setJournalMore(undefined);
      setMissionDep({});
      setReplays({});
      checkedSavedReplays.current.clear();
      setReplayAsk([]);
      setBacktest(null);
      setBacktestAt(null);
      setBacktestError(null);
      setDismissed([]);
    }
  }, []);

  const refreshPreferences = useCallback(async () => {
    try {
      const prefs = await api.getAgentPreferences();
      setAgentPrefs(prefs);
    } catch {
      /* default autoBacktestOnEdit: false stays active */
    }
  }, []);

  const reloadDraftFromHost = useCallback(async (id: string) => {
    const st = await api.getDraftState(id);
    if (draftIdRef.current !== id) return;
    draftHeadRef.current = st.revisionId;
    if (st.strategy) setStrategy(st.strategy);
    setGraph(st.visualGraph);
    setCheck(st.check);
    setCanUndo(st.canUndo);
    setDraftConflict(null);
  }, []);

  const syncInitialDraftHead = useCallback(async (id: string, s: AgentixStrategyFile, seq: number) => {
    try {
      const st = await api.getDraftState(id);
      if (draftSessionSeq.current !== seq || draftIdRef.current !== id) return;
      if (st.revisionId && st.strategy && JSON.stringify(st.strategy) === JSON.stringify(s)) {
        draftHeadRef.current = st.revisionId;
        setGraph(st.visualGraph);
        setCheck(st.check);
        setCanUndo(st.canUndo);
        setDraftConflict(null);
        return;
      }
      inFlightCommitsRef.current += 1;
      let committed;
      try {
        committed = await api.commitDraft(id, {
          expectedHead: st.revisionId,
          operationId: newOperationId(),
          sourceGroup: "open",
          strategy: s,
        });
      } finally {
        inFlightCommitsRef.current = Math.max(0, inFlightCommitsRef.current - 1);
      }
      if (draftSessionSeq.current !== seq || draftIdRef.current !== id) return;
      draftHeadRef.current = committed.revisionId;
      setGraph(committed.visualGraph);
      setCheck(committed.check);
      setCanUndo(committed.canUndo);
      setDraftConflict(null);
    } catch (err) {
      if (draftSessionSeq.current !== seq || draftIdRef.current !== id) return;
      if (err instanceof DraftConflictError) {
        draftHeadRef.current = err.conflict.currentHead;
        setDraftConflict({
          message: err.message,
          onReload: () => void reloadDraftFromHost(id),
        });
      }
    }
  }, [reloadDraftFromHost]);

  const refreshBoot = useCallback(async () => {
    const data = await api.bootstrap();
    applyBoot(data);
    void refreshPreferences();
    return data;
  }, [applyBoot, refreshPreferences]);

  useEffect(() => {
    refreshBoot().catch((err) => setBootError(err instanceof Error ? err.message : "Could not connect to Agentix"));
    void loadJournal();
  }, [refreshBoot, loadJournal]);

  // Live updates
  useEffect(() => {
    let openedOnce = false;
    const es = new EventSource("/api/stream");
    es.onopen = () => {
      setConnected(true);
      if (openedOnce) {
        notifyAgentStreamReconnect();
      }
      openedOnce = true;
    };
    es.onerror = () => setConnected(false);
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type: string; sectorId?: string; event?: AgentHarnessEvent; data: any };
        if (msg.type === "sector") {
          if (msg.data?.id && String(msg.data.id) === sectorIdRef.current) return;
          void refreshBoot().then(() => loadJournal());
          return;
        }
        if (msg.sectorId && sectorIdRef.current && msg.sectorId !== sectorIdRef.current) return;
        if (msg.type === "agent.event") {
          const harnessEv = (msg.event ?? msg.data) as AgentHarnessEvent | undefined;
          if (harnessEv && typeof harnessEv.type === "string" && typeof harnessEv.conversationId === "string") {
            dispatchAgentEvent(harnessEv);
          }
          return;
        }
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
          const entry = msg.data as JournalEntry;
          setJournal((prev) => (prev.some((e) => e.seq === entry.seq) ? prev : [entry, ...prev]));
          const depId = (entry.detail as { deployment_id?: number } | undefined)?.deployment_id;
          if (entry.type === "mission.started" && entry.missionId && depId !== undefined) {
            setMissionDep((m) => ({ ...m, [entry.missionId!]: String(depId) }));
          }
        } else if (msg.type === "draft.updated" && msg.data?.draftId) {
          const updatedDraftId = String(msg.data.draftId);
          const updatedRevId = typeof msg.data.revisionId === "string" ? msg.data.revisionId : null;
          if (
            inFlightCommitsRef.current === 0 &&
            updatedDraftId === draftIdRef.current &&
            updatedRevId &&
            updatedRevId !== draftHeadRef.current
          ) {
            void reloadDraftFromHost(updatedDraftId);
          }
        } else if (msg.type === "preferences.updated") {
          const prefs = (msg.data as { preferences?: AgentPreferences } | undefined)?.preferences;
          if (prefs && typeof prefs.autoBacktestOnEdit === "boolean") {
            setAgentPrefs({
              autoBacktestOnEdit: prefs.autoBacktestOnEdit,
              notes: Array.isArray(prefs.notes) ? prefs.notes : [],
              version: prefs.version ?? 0,
              updatedAt: prefs.updatedAt ?? null,
            });
          } else {
            void api.getAgentPreferences().then(setAgentPrefs).catch(() => {});
          }
        }
      } catch {
        /* skip a bad frame */
      }
    };
    return () => {
      es.close();
      setConnected(false);
    };
  }, [upsertDeployment, reloadDraftFromHost]);

  /** Put a strategy on the Composer. */
  const open = useCallback(
    (
      s: AgentixStrategyFile,
      g: VisualGraph | null,
      opts: {
        saved?: SavedStrategyRecord;
        pool?: string;
        check?: CheckStrategyResult | null;
        tested?: BacktestResponse;
        noReplay?: boolean;
        draftId?: string;
        preserveSearch?: boolean;
        replace?: boolean;
      } = {},
    ) => {
      testSeq.current++;
      agentRequest.current++;
      const seq = ++draftSessionSeq.current;
      const nextDraftId = opts.draftId ?? (opts.saved ? `saved-${opts.saved.id}` : newDraftId());
      draftIdRef.current = nextDraftId;
      setDraftId(nextDraftId);
      draftHeadRef.current = null;
      setCanUndo(false);
      setDraftConflict(null);
      setSessionKey((k) => k + 1);
      setStrategy(s);
      setGraph(g);
      setCheck(opts.check ?? null);
      setPoolAddress(opts.pool);
      setSavedId(opts.saved?.id ?? null);
      setVersionId(opts.saved?.versionId ?? null);
      setSaveState(opts.saved ? "saved" : "unsaved");
      const targetUrl = opts.saved
        ? buildStrategyUrl(`/strategies/${opts.saved.id}`, {
            preserveSearch: Boolean(opts.preserveSearch && window.location.pathname === `/strategies/${opts.saved.id}`),
          })
        : buildStrategyUrl("/strategies/draft", {
            preserveSearch: Boolean(opts.preserveSearch),
            draftId: nextDraftId,
          });
      navigate(targetUrl, Boolean(opts.replace));
      draftInitPromiseRef.current = syncInitialDraftHead(nextDraftId, s, seq);
      if (opts.tested) {
        setBacktest(opts.tested);
        setBacktestAt(opts.tested.replayedAt ?? Date.now());
        setBacktesting(false);
        setBacktestError(null);
      } else {
        setBacktest(null);
        setBacktestAt(null);
        setBacktesting(false);
        setBacktestError(null);
        // Check for an instant kept replay on saved strategies without forcing a slow fresh run until Backtest is requested.
        if (!opts.noReplay && !isIncompleteDraft(s)) void replay(s, days, opts.pool, false, true);
      }
    },
    [days, replay, navigate, syncInitialDraftHead],
  );

  // A strategy URL opened directly (reload, shared link, back button): load that strategy or persisted draft.
  useEffect(() => {
    if (!boot) return;
    if (route.strategyId !== undefined && route.strategyId !== savedId) {
      const sv = saved.find((x) => x.id === route.strategyId);
      if (sv) open(sv.strategy, sv.visualGraph ?? null, { saved: sv, preserveSearch: true, replace: true });
      else navigate(PATH.board, true);
    } else if (route.view === "composer" && route.strategyId === undefined && !strategy && !opening.current) {
      const urlDraftId = readDraftIdFromUrl();
      if (urlDraftId) {
        opening.current = true;
        api
          .getDraftState(urlDraftId)
          .then((res) => {
            if (res.strategy) {
              open(res.strategy, res.visualGraph ?? null, {
                check: res.check ?? null,
                draftId: urlDraftId,
                preserveSearch: true,
                replace: true,
              });
            } else {
              const blank = blankStrategy();
              return api.checkStrategy(blank).then((r) =>
                open(blank, r.visualGraph ?? null, {
                  check: r.check,
                  noReplay: true,
                  draftId: urlDraftId,
                  preserveSearch: true,
                  replace: true,
                }),
              );
            }
          })
          .catch(() => {
            if (route.draft) navigate("/strategies/new", true);
          })
          .finally(() => {
            opening.current = false;
          });
      } else if (route.draft) {
        navigate("/strategies/new", true);
      } else {
        // "+" opens a real, blank, unsaved strategy (lib/blank.ts), checked by the host like any other
        opening.current = true;
        const blank = blankStrategy();
        api
          .checkStrategy(blank)
          .then((r) => open(blank, r.visualGraph ?? null, { check: r.check, noReplay: true, preserveSearch: true, replace: true }))
          .catch((err) => say(err instanceof Error ? err.message : "Could not start a new strategy", true))
          .finally(() => {
            opening.current = false;
          });
      }
    }
  }, [boot, route, savedId, saved, strategy, open, navigate, orb]);

  // One way every hand edit lands: committed through host CAS draft revisions, checked by the host, graph updated.
  // Returns true on commit success, false on 409 conflict or error so JsonEditor keeps local edits dirty.
  const applyEdit = useCallback(
    async (next: AgentixStrategyFile): Promise<boolean> => {
      if (!strategy) return false;
      const activeDraftId = draftIdRef.current;
      agentRequest.current++;
      testSeq.current++;
      inFlightCommitsRef.current += 1;
      try {
        if (draftInitPromiseRef.current) await draftInitPromiseRef.current;
        if (draftIdRef.current !== activeDraftId) return false;
        const committed = await api.commitDraft(activeDraftId, {
          expectedHead: draftHeadRef.current,
          operationId: newOperationId(),
          sourceGroup: "manual:edit",
          strategy: next,
        });
        if (draftIdRef.current !== activeDraftId) return false;
        draftHeadRef.current = committed.revisionId;
        setBacktest(null);
        setBacktestAt(null);
        setBacktesting(false);
        setStrategy(committed.strategy);
        setSaveState("unsaved");
        setCheck(committed.check);
        setGraph(committed.visualGraph);
        setCanUndo(committed.canUndo);
        setDraftConflict(null);
        if (agentPrefs.autoBacktestOnEdit && !committed.incomplete && committed.check.passed) {
          void replay(committed.strategy, days, poolAddress, false, false);
        }
        return true;
      } catch (err) {
        if (err instanceof DraftConflictError) {
          setDraftConflict({
            message: err.message,
            onReload: () => void reloadDraftFromHost(activeDraftId),
          });
          say("Draft was updated elsewhere. Reload latest to avoid overwriting changes.", true);
        } else {
          say(err instanceof Error ? err.message : "Could not save draft edit", true);
        }
        return false;
      } finally {
        inFlightCommitsRef.current = Math.max(0, inFlightCommitsRef.current - 1);
      }
    },
    [strategy, agentPrefs.autoBacktestOnEdit, days, poolAddress, replay, reloadDraftFromHost],
  );

  const newStrategy = () => {
    agentRequest.current++;
    draftSessionSeq.current++;
    const nextDraftId = newDraftId();
    draftIdRef.current = nextDraftId;
    setDraftId(nextDraftId);
    draftHeadRef.current = null;
    setCanUndo(false);
    setDraftConflict(null);
    testSeq.current++;
    setStrategy(null);
    setGraph(null);
    setCheck(null);
    setPoolAddress(undefined);
    setBacktest(null);
    setBacktestAt(null);
    setBacktesting(false);
    setBacktestError(null);
    setSavedId(null);
    setVersionId(null);
    setSaveState("unsaved");
    navigate("/strategies/new");
  };

  const handleBuild = async (prompt: string) => {
    const clean = prompt.trim();
    if (!clean) return;
    const blank = blankStrategy();
    const request = ++agentRequest.current;
    testSeq.current++;
    setBuildPhase("writing");
    setBuildError(null);
    try {
      const checked = await api.checkStrategy(blank);
      if (request !== agentRequest.current) return;
      const seq = ++draftSessionSeq.current;
      const nextDraftId = newDraftId();
      draftIdRef.current = nextDraftId;
      setDraftId(nextDraftId);
      draftHeadRef.current = null;
      setCanUndo(false);
      setDraftConflict(null);
      setStrategy(blank);
      setGraph(checked.visualGraph ?? null);
      setCheck(checked.check ?? null);
      setPoolAddress(undefined);
      setBacktest(null);
      setBacktestAt(null);
      setBacktesting(false);
      setBacktestError(null);
      setSavedId(null);
      setVersionId(null);
      setSaveState("unsaved");
      setSessionKey((k) => k + 1);
      const initPromise = syncInitialDraftHead(nextDraftId, blank, seq);
      draftInitPromiseRef.current = initPromise;
      navigate(`/strategies/new?panel=ai&draft=${encodeURIComponent(nextDraftId)}`);
      setBuildPhase("idle");
      await initPromise;
      if (request !== agentRequest.current || draftIdRef.current !== nextDraftId) return;
      await api.submitAgentConversation("studio", nextDraftId, {
        requestId: newAgentRequestId(),
        mode: "input",
        text: clean,
        runKind: "draft",
      });
    } catch (err) {
      if (request === agentRequest.current) {
        setBuildError(err instanceof Error ? err.message : "Could not start the strategy agent.");
      }
    } finally {
      if (request === agentRequest.current) {
        setBuildPhase("idle");
      }
    }
  };

  const handleUndo = async () => {
    const activeDraftId = draftIdRef.current;
    if (draftInitPromiseRef.current) await draftInitPromiseRef.current;
    if (draftIdRef.current !== activeDraftId) return;
    const expectedHead = draftHeadRef.current;
    if (!expectedHead) {
      say("Nothing to undo.", true);
      return;
    }
    try {
      const undone = await api.undoDraft(activeDraftId, {
        expectedHead,
        operationId: newOperationId(),
      });
      if (draftIdRef.current !== activeDraftId) return;
      agentRequest.current++;
      draftHeadRef.current = undone.revisionId;
      setCheck(undone.check);
      setBacktest(null);
      setBacktestAt(null);
      setStrategy(undone.strategy);
      setGraph(undone.visualGraph);
      setCanUndo(undone.canUndo);
      setDraftConflict(null);
      setSaveState("unsaved");
      say("Undone. Restored previous draft revision.");
      if (agentPrefs.autoBacktestOnEdit && !undone.incomplete && undone.check.passed) {
        void replay(undone.strategy, days, poolAddress, false, false);
      }
    } catch (err) {
      if (err instanceof DraftConflictError) {
        setDraftConflict({
          message: err.message,
          onReload: () => void reloadDraftFromHost(activeDraftId),
        });
        say("Draft was updated elsewhere before Undo. Reload latest first.", true);
      } else {
        say(err instanceof Error ? err.message : "Could not undo", true);
      }
    }
  };

  const handlePatch = useCallback(
    async (inputKey: string, value: number) => {
      if (!strategy) return;
      const activeDraftId = draftIdRef.current;
      setPatching(true);
      try {
        if (draftInitPromiseRef.current) await draftInitPromiseRef.current;
        if (draftIdRef.current !== activeDraftId) return;
        const res = await api.patch({ strategy, inputKey, value, meta: { latestPrice: backtest?.pool?.latestPrice, priceChangePct: backtest?.pool?.priceChangePct } });
        inFlightCommitsRef.current += 1;
        let committed;
        try {
          committed = await api.commitDraft(activeDraftId, {
            expectedHead: draftHeadRef.current,
            operationId: newOperationId(),
            sourceGroup: "manual:patch",
            strategy: res.strategy,
          });
        } finally {
          inFlightCommitsRef.current = Math.max(0, inFlightCommitsRef.current - 1);
        }
        if (draftIdRef.current !== activeDraftId) return;
        agentRequest.current++;
        draftHeadRef.current = committed.revisionId;
        setStrategy(committed.strategy);
        setGraph(committed.visualGraph);
        setCheck(committed.check);
        setCanUndo(committed.canUndo);
        setDraftConflict(null);
        setSaveState("unsaved");
        setBacktest(null);
        setBacktestAt(null);
        if (agentPrefs.autoBacktestOnEdit && !committed.incomplete && committed.check.passed) {
          await replay(committed.strategy, days, poolAddress, false, false);
        } else if (!committed.incomplete && committed.check.passed) {
          void replay(committed.strategy, days, poolAddress, false, true);
        }
      } catch (err) {
        if (err instanceof DraftConflictError) {
          setDraftConflict({
            message: err.message,
            onReload: () => void reloadDraftFromHost(activeDraftId),
          });
          say("Draft was updated elsewhere. Reload latest before editing.", true);
        } else {
          say(err instanceof Error ? err.message : "Could not change that number", true);
        }
      } finally {
        setPatching(false);
      }
    },
    [strategy, backtest, days, poolAddress, replay, agentPrefs.autoBacktestOnEdit, reloadDraftFromHost],
  );

  const handleSave = async () => {
    if (!strategy) return;
    setSaveState("saving");
    try {
      const currentDraftId = draftIdRef.current;
      const res = await api.saveStrategy({
        ...(savedId ? { id: savedId } : {}),
        strategy,
        name: strategy.name,
        draftId: currentDraftId,
      });
      setSavedId(res.strategy.id);
      setVersionId(res.strategy.versionId);
      setSaved((prev) => [res.strategy, ...prev.filter((s) => s.id !== res.strategy.id)]);
      setSaveState("saved");
      if (res.draftId && res.draftId !== draftIdRef.current) {
        draftIdRef.current = res.draftId;
        setDraftId(res.draftId);
      }
      if (["/draft", "/new", "/strategies/draft", "/strategies/new"].includes(window.location.pathname)) {
        navigate(buildStrategyUrl(`/strategies/${res.strategy.id}`, { preserveSearch: true }), true);
      }
    } catch (err) {
      setSaveState("unsaved");
      say(err instanceof Error ? err.message : "Could not save", true);
    }
  };

  const stopDeployment = async (d: Deployment) => {
    upsertDeployment((await api.undeploy(d.id, true)).deployment);
  };

  const handleDeploy = async (chosenOrbId?: string) => {
    const targetOrb = (chosenOrbId ? orbs.find((o) => o.id === chosenOrbId) : null) ?? orb;
    if (!strategy || !targetOrb) throw new Error("No paper orb is ready yet");
    // Many strategies can run side by side, but one strategy never has two runs at once:
    // deploying it again replaces its current run.
    if (thisDeployment) await stopDeployment(thisDeployment);
    const staged = await api.deploy({
      strategy,
      ...(savedId ? { strategyId: savedId } : {}),
      orbId: targetOrb.id,
      name: strategy.name,
      review: true,
      draftId: draftIdRef.current,
    });
    upsertDeployment(staged.deployment);
    let dep = staged.deployment;
    if (dep.status === "awaiting_approval" && dep.valuesHash) {
      dep = (await api.approve(dep.id, dep.valuesHash)).deployment;
      upsertDeployment(dep);
    }
    setShowStart(false);
    // A first deploy makes the container; from now on edits and runs land in it.
    if (staged.draftId && staged.draftId !== draftIdRef.current) {
      draftIdRef.current = staged.draftId;
      setDraftId(staged.draftId);
    }
    if (dep.strategyId !== undefined) {
      setSavedId(dep.strategyId);
      if (["/draft", "/new", "/strategies/draft", "/strategies/new"].includes(window.location.pathname)) {
        navigate(buildStrategyUrl(`/strategies/${dep.strategyId}`, { preserveSearch: true }), true);
      }
    }
    if (dep.versionId !== undefined) setVersionId(dep.versionId);
    setSaveState("saved");
    api.strategies().then((r) => setSaved(r.strategies)).catch(() => undefined);
    say(`${strategyTitle(strategy)} is running on paper.`, false, { label: "Strategies", onClick: () => navigate(PATH.board) });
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
      const res = await api.createKill({ level, reason: "Pulled by you", scope: "sector" });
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not explain this trade.";
      say(msg, true);
      return {
        headline: "Explanation unavailable",
        summary: msg,
        bullets: [],
        blockIds: [],
        assistant: false,
      };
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
    open(h.strategy, h.graph ?? null, h.saved ? { saved: h.saved } : {});
  };
  const insights: Insight[] = (() => {
    const out: Insight[] = [];
    const now = Date.now();
    if (stopped) out.push({ key: "kill", title: "The kill switch is on", body: "No new buys until you turn it off in Guardrails.", action: { label: "Guardrails", run: () => navigate(PATH.guards) } });
    for (const h of homeStrategies) {
      const r = replays[h.strategy.name];
      const name = strategyTitle(h.strategy);
      if (r?.state === "error") out.push({ key: `err:${h.key}`, title: `${name} can't be replayed`, body: r.error, action: { label: "Open", run: () => openHome(h) } });
      const d = h.deployment;
      const started = d?.createdAt ? Number(new Date(d.createdAt)) : undefined;
      if (d && ["live", "running"].includes(d.status) && (d.fillsCount ?? 0) === 0 && started && now - started > 3_600_000) {
        const hours = Math.round((now - started) / 3_600_000);
        out.push({ key: `idle:${h.key}`, title: `${name} hasn't traded yet`, body: `Running for ${hours} h with no trades. Try loosening its buy rule.`, action: { label: "Open", run: () => openHome(h) } });
      }
      if (r?.state === "done" && r.hold !== undefined && r.ret < r.hold - 1) {
        out.push({ key: `trail:${h.key}`, title: `${name} trails holding`, body: `${r.ret.toFixed(2)}% over 30 days, against ${r.hold.toFixed(2)}% for just holding.`, action: { label: "Open", run: () => openHome(h) } });
      }
    }
    const refused = journal.filter((e) => now - Number(new Date(e.at)) < 86_400_000 && /refus/i.test(`${e.type} ${e.summary ?? ""}`)).length;
    if (refused > 0) out.push({ key: `refused:${refused}`, title: `Guardrails blocked ${refused} ${refused === 1 ? "order" : "orders"} today`, body: "Each one and its reason is in the Journal.", action: { label: "Journal", run: () => navigate(PATH.journal) } });
    return out.filter((i) => !dismissed.includes(i.key));
  })();

  if (bootError) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="agx-sheet max-w-md rounded-[20px] p-6 text-center">
          <AlertTriangle className="mx-auto h-7 w-7 text-[var(--agx-negative)]" />
          <h1 className="mt-3 text-[20px] text-[var(--agx-ink)]">Can't connect to Agentix</h1>
          <p className="mt-1.5 text-[13px] text-[var(--agx-ink-2)]">{bootError}</p>
          <button type="button" onClick={() => window.location.reload()} className="agx-pill-dark mt-4 h-9 rounded-[10px] px-4 text-[13px] font-medium">
            Try again
          </button>
        </div>
      </div>
    );
  }

  const dock: { id: View; label: string; Icon: typeof Home; count?: number; alert?: boolean }[] = [
    { id: "home", label: "Home", Icon: Home },
    { id: "board", label: "Strategies", Icon: Columns3, count: active.length || undefined },
    { id: "orbs", label: "Orbs", Icon: Orbit },
    { id: "journal", label: "Journal", Icon: BookOpen },
    { id: "threads", label: "Threads", Icon: Boxes },
    { id: "guards", label: "Guardrails", Icon: ShieldAlert, alert: stopped },
  ];

  const venueThread = boot?.threads.find((t) => t.name === orb?.thread);

  return (
    <div className="relative min-h-screen w-full">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-[10px] focus:bg-[var(--agx-ink)] focus:px-3.5 focus:py-2 focus:text-[13px] focus:font-medium focus:text-white focus:shadow-lg"
      >
        Skip to content
      </a>
      {/* Floating dock */}
      <nav
        ref={trackDockSpace}
        data-focus-skip
        aria-label="Agentix"
        className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-[16px] bg-white/80 p-1.5 shadow-lg backdrop-blur-xl lg:bottom-auto lg:left-4 lg:top-1/2 lg:translate-x-0 lg:-translate-y-1/2 lg:flex-col"
        style={{ border: "1px solid rgba(255,255,255,0.75)" }}
      >
        {dock.map(({ id, label, Icon, count, alert }) => {
          const on = view === id || (id === "board" && view === "composer");
          return (
            <a
              key={id}
              href={PATH[id as Exclude<AssistantView, "composer">]}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                navigate(PATH[id as Exclude<AssistantView, "composer">]);
              }}
              aria-label={label}
              aria-current={on ? "page" : undefined}
              className={`group relative flex h-10 w-10 items-center justify-center rounded-[11px] transition-[background-color,color,transform] duration-150 active:scale-[0.96] ${
                on ? "bg-[var(--agx-ink)] text-white shadow-sm" : alert ? "text-[var(--agx-negative)] hover:bg-white" : "text-[var(--agx-ink-2)] hover:bg-white hover:text-[var(--agx-ink)]"
              }`}
            >
              <Icon className="h-[17px] w-[17px]" strokeWidth={on ? 1.9 : 1.55} />
              {/* a count is news from another page; on its own page the page itself shows it */}
              {count !== undefined && !on && (
                <span className="pointer-events-none absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--agx-ink)] px-1 text-[9.5px] font-semibold tabular-nums text-white">
                  {count}
                </span>
              )}
              <span className="pointer-events-none absolute left-[calc(100%+10px)] top-1/2 hidden -translate-y-1/2 whitespace-nowrap rounded-[7px] bg-[var(--agx-ink)] px-2 py-1 text-[11.5px] text-white opacity-0 transition-opacity group-hover:opacity-100 lg:block">
                {label}
              </span>
            </a>
          );
        })}
        <div className="mx-0.5 h-5 w-px bg-black/10 lg:mx-0 lg:my-0.5 lg:h-px lg:w-5" />
        <button
          type="button"
          onClick={newStrategy}
          aria-label="New strategy"
          className="group relative flex h-10 w-10 items-center justify-center rounded-[11px] bg-white/80 text-[var(--agx-ink)] transition-[background-color,color,transform] duration-150 hover:bg-white active:scale-[0.96]"
        >
          <Plus className="h-[18px] w-[18px]" strokeWidth={1.8} />
          <span className="pointer-events-none absolute left-[calc(100%+10px)] top-1/2 hidden -translate-y-1/2 whitespace-nowrap rounded-[7px] bg-[var(--agx-ink)] px-2 py-1 text-[11.5px] text-white opacity-0 transition-opacity group-hover:opacity-100 lg:block">
            New strategy
          </span>
        </button>
      </nav>

      <main id="main-content" className="mx-auto w-full max-w-[1400px] px-4 pb-[calc(7.5rem+env(safe-area-inset-bottom))] pt-3 sm:px-6 lg:pb-10 lg:pl-20 lg:pr-8 lg:pt-4">
        {/* Top bar: the Agentix mark and the sector */}
        <header data-focus-skip className="relative z-30 mb-4 flex h-10 items-center justify-between gap-3 text-[12.5px]">
          <SectorSelector
            sectors={boot?.sectors ?? []}
            current={boot?.sectors?.find((x) => x.current)}
            onSelect={async (id) => {
              if (sectorId) rememberRoute(sectorId, window.location.pathname);
              const next = await api.selectSector(id);
              applyBoot(next);
              navigate(resumeRoute(id));
              await loadJournal();
            }}
            onCreate={async (name) => {
              const { sector } = await api.createSector(name);
              if (sectorId) rememberRoute(sectorId, window.location.pathname);
              applyBoot(await api.selectSector(sector.id));
              navigate(PATH.home);
              await loadJournal();
              say(`${sector.name} is ready, with its own paper orb.`);
            }}
          />
          <div className="flex shrink-0 items-center gap-1 text-[12.5px]">
            <NeedsYou deployments={deployments} threads={boot?.threads ?? []} journal={journal} onGo={(to) => navigate(to)} />
            {!connected && (
              <span className="px-2 text-[var(--agx-ink-3)]" title="Connection lost. Reconnecting…">
                Reconnecting…
              </span>
            )}
          </div>
        </header>
        {stopped && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--agx-negative-soft)] px-3.5 py-2 text-[13px] text-[var(--agx-negative)]">
            <span className="inline-flex items-center gap-2">
              <OctagonX className="h-4 w-4" /> The kill switch is on. No new buys until you turn it off.
            </span>
            <button type="button" onClick={() => navigate(PATH.guards)} className="h-7 rounded-[8px] bg-white/70 px-3 text-[12.5px] font-medium text-[var(--agx-ink)] hover:bg-white">
              Open Guardrails
            </button>
          </div>
        )}

        <div
          key={view === "composer" ? `composer:${strategy ? "ready" : "empty"}` : view}
          className={`agx-page ${view === "home" ? "" : "px-1 sm:px-3 lg:px-6"}`}
          onAnimationEnd={(e) => {
            if (e.target === e.currentTarget) e.currentTarget.classList.add("agx-page-done");
          }}
        >
        {view === "home" && (
          <BuildHome
            days={days}
            phase={buildPhase}
            error={buildError}
            strategies={homeStrategies}
            replays={replays}
            loading={!boot}
            onReplay={(name) => setReplayAsk((a) => (a.includes(name) ? a : [...a, name]))}
            orbs={orbs}
            threads={boot?.threads ?? []}
            journal={journal}
            onBuild={handleBuild}
            onOpen={openHome}
            onGo={(v) => navigate(PATH[v])}
            onChangeDays={setDays}
          />
        )}

        {view === "composer" && strategy && (
          <StrategyView
            key={`${sectorId}:${sessionKey}`}
            strategy={strategy}
            graph={graph}
            draftConflict={draftConflict}
            backtest={backtest}
            backtestAt={backtestAt}
            backtesting={backtesting}
            backtestError={backtestError}
            patching={patching}
            days={days}
            saveState={saveState}
            versionId={saved.find((x) => x.id === savedId)?.versionCount ?? (versionId ? 1 : null)}
            deployment={thisDeployment}
            stats={(() => {
              const rec = saved.find((x) => x.id === savedId);
              const col = boardColumns.find((c) => c.saved && c.saved.id === savedId);
              return rec
                ? {
                    createdAt: rec.createdAt,
                    updatedAt: rec.updatedAt,
                    versions: rec.versionCount ?? 1,
                    runs: col?.runs.length ?? 0,
                    orders: (col?.runs ?? []).reduce((n, r) => n + (r.deployment.fillsCount ?? 0), 0),
                  }
                : null;
            })()}
            draftId={draftId}
            canUndo={canUndo}
            onChangeDays={(d) => {
              setDays(d);
              void replay(strategy, d, poolAddress, false, !agentPrefs.autoBacktestOnEdit);
            }}
            onEnsureReplay={() => void replay(strategy, days, poolAddress, false, false)}
            onReplay={() => void replay(strategy, days, poolAddress, true)}
            onPatch={handlePatch}
            onEdit={applyEdit}
            check={check}
            threads={boot?.threads ?? []}
            orbs={orbs}
            strategyId={savedId}
            journal={journal}
            onSave={handleSave}
            onStart={() => setShowStart(true)}
            onPause={() => thisDeployment && act(() => api.pauseDeployment(thisDeployment.id))}
            onResume={() => thisDeployment && act(() => api.resumeDeployment(thisDeployment.id))}
            onStop={() => thisDeployment && confirmStop(thisDeployment)}
            onNew={newStrategy}
            onDownload={download}
            onExplain={explain}
            onUndo={handleUndo}
          />
        )}

        {view === "board" && (
          <StrategiesBoard
            sectorId={sectorId ?? ""}
            key={sectorId}
            columns={boardColumns}
            loading={!boot}
            replays={replays}
            onOpen={openHome}
            onPause={(d) => act(() => api.pauseDeployment(d.id))}
            onResume={(d) => act(() => api.resumeDeployment(d.id))}
            onStop={confirmStop}
            onDelete={async (c) => {
              if (!c.saved || !window.confirm(`Delete ${strategyTitle(c.strategy)}? Its past runs stay in the journal.`)) return;
              try {
                await api.deleteStrategy(c.saved.id);
                setSaved((prev) => prev.filter((x) => x.id !== c.saved!.id));
                if (savedId === c.saved.id) {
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

        {view === "orbs" && (
          <OrbsPage
            openId={route.orbId ?? null}
            onOpenOrb={(id) => navigate(id ? `/orbs/${encodeURIComponent(id)}` : PATH.orbs)}
            orbs={orbs}
            deployments={active}
            threads={boot?.threads ?? []}
            kills={kills}
            onCreate={async (o) => {
              const res = await api.createOrb({ ...o, fresh: true });
              setOrbs((prev) => [...prev.filter((x) => x.id !== res.orb.id), res.orb]);
              say(`${res.orb.name} is open with ${o.startingUsdc.toLocaleString("en-US")} paper USDC.`);
            }}
            onReconcile={async (o) => {
              try {
                const res = await api.reconcileOrb(o.id);
                if (res.orb) setOrbs((prev) => prev.map((x) => (x.id === res.orb!.id ? res.orb! : x)));
              } catch (err) {
                say(err instanceof Error ? err.message : "Could not check the orb's balances", true);
              }
            }}
            onOpen={(d) => {
              const sv = saved.find((x) => x.id === d.strategyId);
              if (sv) open(sv.strategy, sv.visualGraph ?? null, { saved: sv });
              else if (d.strategy) open(d.strategy, d.visualGraph ?? null);
            }}
            onPause={(d) => act(() => api.pauseDeployment(d.id))}
            onResume={(d) => act(() => api.resumeDeployment(d.id))}
            onStop={confirmStop}
            onSaveLimits={async (o, policy) => {
              const res = await api.setOrbPolicy(o.id, policy);
              setOrbs((prev) => prev.map((x) => (x.id === res.orb.id ? res.orb : x)));
            }}
            onRename={async (o, name) => {
              try {
                const res = await api.renameOrb(o.id, name);
                setOrbs((prev) => prev.map((x) => (x.id === res.orb.id ? res.orb : x)));
              } catch (err) {
                say(err instanceof Error ? err.message : "Could not rename orb", true);
              }
            }}
          />
        )}

        {view === "journal" && (
          <JournalPage
            entries={journal}
            strategyOf={(e) => {
              const dep = e.deploymentId != null ? String(e.deploymentId) : e.missionId ? missionDep[e.missionId] : undefined;
              const d = dep ? deployments.find((x) => String(x.id) === dep) : undefined;
              return d ? strategyTitle(d.strategy ?? d) : undefined;
            }}
            hasMore={journalMore !== undefined}
            loadingMore={journalLoadingMore}
            onLoadMore={loadOlderJournal}
          />
        )}

        {view === "threads" && (
          <ThreadsPage
            threads={boot?.threads ?? []}
            onInstall={async (t) => {
              if (!t.update) return;
              try {
                const r = await api.trustThread(t.update.hash);
                await refreshBoot();
                say(`${r.name} ${r.version} is installed.`);
              } catch (err) {
                say(err instanceof Error ? err.message : "Could not install the update", true);
              }
            }}
          />
        )}

        {view === "guards" && (
          <GuardrailsPage
            kills={kills}
            sectorName={boot?.sector?.name}
            sectorMode={boot?.status?.mode}
            policy={boot?.sector?.policy}
            running={active.length}
            journal={journal}
            onKill={pullKill}
            onLift={liftKill}
            onSaveLimits={async (policy) => {
              await api.setSectorPolicy(policy);
              await refreshBoot();
            }}
          />
        )}
        </div>
      </main>

      <Toaster />
      <InsightsToast insights={insights} onDismiss={(k) => setDismissed((d) => [...d, k])} />

      {showStart && strategy && (() => {
        const neededThread = Object.values(strategy.uses ?? {}).find(
          (u): u is { orb: string } => Boolean(u && typeof u === "object" && "orb" in u && typeof (u as { orb?: unknown }).orb === "string"),
        )?.orb;
        const compatibleOrbs = orbs.filter((o) => o.status === "connected" && (!neededThread || o.thread === neededThread));
        const activeVenue = boot?.threads.find((t) => t.name === (neededThread ?? orb?.thread)) ?? venueThread;
        const dialogGraph: VisualGraph = graph ?? {
          strategyName: strategy.name,
          directions: strategy.directions ?? "",
          nodes: [],
          edges: [],
          blockToNodeId: {},
        };
        return (
          <StartDialog
            title={strategyTitle(strategy)}
            graph={dialogGraph}
            venue={activeVenue ? `${activeVenue.name}${activeVenue.simulated ? " · paper trades" : ""}` : neededThread ?? orb?.thread ?? "paper"}
            orbs={compatibleOrbs}
            defaultOrbId={boot?.defaultOrbId}
            neededThread={neededThread}
            checkEvery={checkEveryWords(strategy.explore)}
            running={thisDeployment}
            onConfirm={handleDeploy}
            onClose={() => setShowStart(false)}
          />
        );
      })()}

    </div>
  );
}
