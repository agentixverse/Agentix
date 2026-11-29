import * as React from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { MotionConfig } from "framer-motion";
import { toast } from "sonner";
import {
  AlertTriangle,
  Braces,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  ExternalLink,
  GitCompare,
  MoreHorizontal,
  OctagonX,
  Pause,
  Play,
  PowerOff,
  Rocket,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  TrendingUp,
  UploadCloud,
} from "lucide-react";

import { getApiErrorMessage } from "@/api/client";
import { useDeployments, type HostDeployment } from "@/api/hooks/use-deployments";
import { useSectorIssues } from "@/api/hooks/use-issues";
import { useOrbs, useSectorKills } from "@/api/hooks/use-orbs";
import { useSectors } from "@/api/hooks/use-sectors";
import {
  checkTemplate,
  createTemplateRequest,
  useTemplates,
  type CheckAnswer,
} from "@/api/hooks/use-templates";
import {
  cancelTest,
  journalPage,
  launchTest,
  listTests,
  readTest,
  type JournalRow,
  type TestView,
} from "@/api/hooks/use-tests";
import { useThreads } from "@/api/hooks/use-threads";
import { useMissions } from "@/api/hooks/use-trades";
import { useSectorStore } from "@/stores/sector-store";
import { useStrategyPanelsStore } from "@/stores/strategy-panels-store";
import { cn } from "@/utils";
import { filterRelevantKills } from "@/utils/kill-scope";

import {
  buildTradePayload,
  pauseDeploymentRequest,
  resumeDeploymentRequest,
} from "./api-extra";
import { LiveChart, type LiveChartMeta } from "./live-chart";
import { LiveDetailsPanel } from "./live-details";
import { LiveFlow } from "./live-flow";
import { LiveOverlays, type LiveModalKind } from "./live-overlays";
import {
  parseStrategyChartFeeds,
  pickBacktestInterval,
  resolveMarketDataThread,
  type ChartFeed,
} from "@/charts/parse-chart-feeds";
import {
  createStarterStrategy,
  parseStrategyDoc,
  primaryBarInterval,
  primaryOrbCapability,
  updateNodeInDoc,
  walkStrategyTree,
  type BuilderMode,
  type BuilderNav,
  type StrategyDoc,
} from "./types";

type DrawerTab = "flow" | "ledger" | "journal";

const TEST_RANGE_OPTIONS: Array<{ days: number; label: string }> = [
  { days: 1, label: "24h" },
  { days: 7, label: "7d" },
  { days: 30, label: "30d" },
];

type BacktestFillRow = {
  index: number;
  mission: number | null;
  at: number | null;
  side: string;
  price: number | null;
  qty: number | null;
  pnl: number | null;
  fee: number | null;
};

function parseScaledMoney(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  if (raw && typeof raw === "object") {
    const m = raw as { amount?: unknown; decimals?: unknown };
    if (typeof m.amount === "string" || typeof m.amount === "number") {
      const dec = typeof m.decimals === "number" ? m.decimals : 0;
      const n = Number(m.amount) / 10 ** dec;
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

function parseBacktestFills(report: Record<string, unknown> | null): BacktestFillRow[] {
  if (!report) return [];
  const raw = Array.isArray(report.fills)
    ? (report.fills as Record<string, unknown>[])
    : Array.isArray(report.trades)
      ? (report.trades as Record<string, unknown>[])
      : [];
  return raw.map((f, index) => {
    const atRaw = Number(f.at ?? f.time ?? f.ts);
    const priceRaw = Number(f.price ?? f.exit_price ?? f.entry_price);
    const missionRaw = Number(f.mission);
    return {
      index: index + 1,
      mission: Number.isFinite(missionRaw) && missionRaw > 0 ? missionRaw : null,
      at: Number.isFinite(atRaw) && atRaw > 0 ? atRaw : null,
      side: String(f.side ?? "buy").toLowerCase(),
      price: Number.isFinite(priceRaw) ? priceRaw : null,
      qty: parseScaledMoney(f.qty ?? f.quantity),
      pnl: parseScaledMoney(f.pnl),
      fee: parseScaledMoney(f.fee),
    };
  });
}

function formatPairLabel(doc: StrategyDoc): string {
  const pairInput = doc.inputs?.pair;
  if (Array.isArray(pairInput?.default) && pairInput.default.length >= 2) {
    return pairInput.default
      .map((a) => String(a).split(":").pop()?.toUpperCase() ?? "")
      .filter(Boolean)
      .join("/");
  }
  if (typeof pairInput?.default === "string" && pairInput.default.trim()) {
    return pairInput.default.trim().toUpperCase();
  }
  const nodes = walkStrategyTree(doc.tree);
  for (const n of nodes) {
    if (n.node.kind === "call" && n.node.input && typeof n.node.input.pair === "string") {
      return n.node.input.pair.toUpperCase();
    }
  }
  const trade = primaryOrbCapability(doc);
  if (trade?.assets.length) {
    return trade.assets.map((a) => a.split(":").pop()?.toUpperCase()).join("/");
  }
  return "ETH/USDC";
}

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
  const matchedTemplate = React.useMemo(() => {
    if (isNew || !templateKey) return null;
    return (
      templates.find(
        (t) => String(t.template_id) === templateKey || t.name === templateKey || t.hash === templateKey,
      ) ?? null
    );
  }, [isNew, templateKey, templates]);

  // Only match a live/non-stopped deployment belonging to this template (or explicitly requested via `?deployment=`).
  const activeDeployment = React.useMemo<HostDeployment | null>(() => {
    if (nav.search.deployment) {
      return deployments.find((d) => d.id === nav.search.deployment) ?? null;
    }
    if (!matchedTemplate) return null;
    return (
      deployments.find(
        (d) => d.state !== "stopped" && d.template_id === matchedTemplate.template_id,
      ) ?? null
    );
  }, [deployments, matchedTemplate, nav.search.deployment]);

  // Scope missions strictly to this strategy's deployment (never show unrelated sector missions on undeployed templates).
  const missions = React.useMemo(() => {
    if (!activeDeployment) return [];
    const rows = allMissionsState.status === "ready" ? allMissionsState.data : [];
    const filtered = rows.filter((m) => m.deployment_id === activeDeployment.id);
    return [...filtered].sort((a, b) => b.id - a.id);
  }, [allMissionsState, activeDeployment]);

  const [doc, setDoc] = React.useState<StrategyDoc>(() => createStarterStrategy("new-spot-strategy"));
  const [hydratedKey, setHydratedKey] = React.useState<string | null>(null);
  const [savedVersionId, setSavedVersionId] = React.useState<number | undefined>(undefined);
  const [selectedOrbId, setSelectedOrbId] = React.useState<number | undefined>(undefined);
  const [check, setCheck] = React.useState<CheckAnswer | null>(null);
  const [checking, setChecking] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [launchingTest, setLaunchingTest] = React.useState(false);
  const [statusMsg, setStatusMsg] = React.useState<string | null>(null);
  const [modal, setModal] = React.useState<LiveModalKind>(null);
  const [testView, setTestView] = React.useState<TestView | null>(null);
  const [testError, setTestError] = React.useState<string | null>(null);
  const [journal, setJournal] = React.useState<JournalRow[]>([]);
  const [scoutPass, setScoutPass] = React.useState(true);
  const [chartTimeframe, setChartTimeframe] = React.useState<string | null>(null);
  const [selectedRoomKey, setSelectedRoomKey] = React.useState<string | null>(null);
  const [lastBacktestInterval, setLastBacktestInterval] = React.useState<string | null>(null);
  const [chartMeta, setChartMeta] = React.useState<LiveChartMeta | null>(null);
  const [testRangeDays, setTestRangeDays] = React.useState<number>(7);
  const loadedTestVersionRef = React.useRef<number | null>(null);
  const prevTestStateRef = React.useRef<string | null>(null);

  // TradingView-style workspace layout state (owned by useStrategyPanelsStore, shared with top bar)
  const { bottomOpen, inspectorOpen, toggleBottom, setBottomOpen, setInspectorOpen } = useStrategyPanelsStore();
  const [drawerTab, setDrawerTab] = React.useState<DrawerTab>("flow");
  const [menuOpen, setMenuOpen] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement>(null);

  // Sync default bottom drawer visibility when switching modes (Build: collapsed for 100% flow; Test/Live: open)
  React.useEffect(() => {
    setBottomOpen(mode !== "build");
  }, [mode, setBottomOpen]);

  // Auto-open right inspector if the user clicks a node, source, or mission while it is collapsed
  React.useEffect(() => {
    if (nav.search.block || nav.search.source || nav.search.mission != null) {
      setInspectorOpen(true);
    }
  }, [nav.search.block, nav.search.source, nav.search.mission, setInspectorOpen]);

  // Close overflow menu on outside click / Escape
  React.useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  // Hydrate `doc` once from the matched template or starter for `/new`
  React.useEffect(() => {
    const key = isNew
      ? `new:${orbs[0]?.id ?? 0}:${threads.length}`
      : matchedTemplate
        ? `tpl:${matchedTemplate.template_id}:${matchedTemplate.hash}`
        : null;
    if (!key || key === hydratedKey) return;
    if (isNew) {
      setDoc(createStarterStrategy("new-spot-strategy", orbs[0], threads));
      setHydratedKey(key);
    } else if (matchedTemplate) {
      const parsed = parseStrategyDoc(matchedTemplate.file);
      if (parsed) setDoc(parsed);
      setSavedVersionId(matchedTemplate.template_id);
      setHydratedKey(key);
    }
  }, [hydratedKey, isNew, matchedTemplate, orbs, threads]);

  // Default selected orb (and re-sync when the hydrated strategy targets a different venue than the initial orb)
  React.useEffect(() => {
    if (orbs.length === 0) return;
    if (activeDeployment?.orb_id) {
      if (selectedOrbId !== activeDeployment.orb_id) setSelectedOrbId(activeDeployment.orb_id);
      return;
    }
    const trade = primaryOrbCapability(doc);
    const orbMatchesThread = (o: (typeof orbs)[number], thread: string | undefined) =>
      Boolean(
        thread &&
          (o.network === thread ||
            (thread.endsWith("-net") && o.network === thread.slice(0, -4)) ||
            o.threads?.some((t) => t.name === thread && t.state !== "detached")),
      );
    const current = orbs.find((o) => o.id === selectedOrbId);
    if (current && (!trade || orbMatchesThread(current, trade.thread))) return;
    const matching = orbs.find((o) => orbMatchesThread(o, trade?.thread)) ?? orbs[0];
    if (matching && matching.id !== selectedOrbId) setSelectedOrbId(matching.id);
  }, [activeDeployment, doc, orbs, selectedOrbId]);

  // Debounced live `POST /templates/check` on every edit
  React.useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(async () => {
      setChecking(true);
      try {
        const res = await checkTemplate(doc);
        if (alive) setCheck(res);
      } catch (err) {
        if (alive) {
          setCheck({
            passed: false,
            refusals: [
              {
                block: null,
                pointer: "",
                code: "check_failed",
                reason: getApiErrorMessage(err, "Check request failed"),
              },
            ],
          });
        }
      } finally {
        if (alive) setChecking(false);
      }
    }, 350);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [doc]);

  // Poll live test view while running or queued
  React.useEffect(() => {
    if (!testView) return;
    if (testView.state !== "running" && testView.state !== "queued") return;
    const id = testView.id;
    const t = window.setInterval(async () => {
      try {
        const next = await readTest(id);
        setTestView(next);
      } catch {
        // transient
      }
    }, 1200);
    return () => window.clearInterval(t);
  }, [testView]);

  // Auto-open Trades ledger and toast when a running backtest finishes or fails
  React.useEffect(() => {
    const prev = prevTestStateRef.current;
    const next = testView?.state ?? null;
    prevTestStateRef.current = next;
    if (!testView || prev === next) return;
    if ((prev === "queued" || prev === "running") && next === "done") {
      setDrawerTab("ledger");
      setBottomOpen(true);
      const fillsCount = Array.isArray((testView.report as Record<string, unknown> | null)?.fills)
        ? ((testView.report as Record<string, unknown>).fills as unknown[]).length
        : 0;
      toast.success(`Backtest #${testView.id} finished (${fillsCount} ${fillsCount === 1 ? "fill" : "fills"})`);
    } else if ((prev === "queued" || prev === "running") && next === "failed") {
      setDrawerTab("ledger");
      setBottomOpen(true);
      toast.error(testView.reason || `Backtest #${testView.id} failed`);
    }
  }, [testView]);

  // Reset chart timeframe & room feed selection when switching strategies
  React.useEffect(() => {
    setChartTimeframe(null);
    setSelectedRoomKey(null);
    setLastBacktestInterval(null);
    setChartMeta(null);
  }, [hydratedKey]);

  // Auto-load the latest saved test run for this strategy version when entering Test mode
  React.useEffect(() => {
    if (mode !== "test") return;
    const versionId = savedVersionId ?? activeDeployment?.version_id;
    if (!versionId) return;
    if (testView && testView.version_id === versionId) return;
    if (loadedTestVersionRef.current === versionId) return;
    loadedTestVersionRef.current = versionId;
    let alive = true;
    listTests({ version_id: versionId, limit: 1 })
      .then((rows) => {
        if (!alive || !rows.length) return;
        return readTest(rows[0]!.id).then((full) => {
          if (alive) setTestView(full);
        });
      })
      .catch(() => {
        // no prior tests or transient error
      });
    return () => {
      alive = false;
    };
  }, [mode, savedVersionId, activeDeployment?.version_id, testView]);

  // Load durable journal entries
  React.useEffect(() => {
    if (!sectorId) return;
    let alive = true;
    journalPage(sectorId, 0)
      .then((rows) => {
        if (alive) setJournal(rows);
      })
      .catch(() => {
        // ignore if host has no journal yet
      });
    return () => {
      alive = false;
    };
  }, [sectorId, mode, nav.search.block, nav.search.mission, missions.length]);

  const refreshLive = React.useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["deployments"] });
    void qc.invalidateQueries({ queryKey: ["templates"] });
    void qc.invalidateQueries({ queryKey: ["trades"] });
    void qc.invalidateQueries({ queryKey: ["orbs"] });
    void qc.invalidateQueries({ queryKey: ["sector-kills"] });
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
      setStatusMsg(`Saved v${saved.version_id}`);
      toast.success(`Saved ${doc.name} (v${saved.version_id})`);
      window.setTimeout(() => setStatusMsg(null), 2600);
      refreshLive();
      if (isNew) {
        void navigate({
          to: "/observatory/strategies/$id",
          params: { id: String(saved.id) },
          search: nav.search,
        });
      }
    } catch (err) {
      const msg = getApiErrorMessage(err, "Save failed");
      setStatusMsg(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveRef = React.useRef(handleSave);
  handleSaveRef.current = handleSave;

  // Cmd/Ctrl+S always saves even when the right inspector is collapsed
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSaveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const marketFeeds = React.useMemo(
    () => parseStrategyChartFeeds(doc, threads, orbs, { fallbackOrbId: selectedOrbId }),
    [doc, threads, orbs, selectedOrbId],
  );
  const activeFeed: ChartFeed | undefined = React.useMemo(
    () => marketFeeds.find((f) => f.id === selectedRoomKey) ?? marketFeeds[0],
    [marketFeeds, selectedRoomKey],
  );
  const primaryCap = React.useMemo(() => primaryOrbCapability(doc), [doc]);
  const primaryInterval = React.useMemo(() => primaryBarInterval(doc), [doc]);
  const effectiveSupportedIntervals = React.useMemo(() => {
    if (chartMeta?.supportedIntervals.length) return chartMeta.supportedIntervals;
    return activeFeed?.supportedIntervals ?? [];
  }, [chartMeta?.supportedIntervals, activeFeed?.supportedIntervals]);
  const activeTimeframe = chartTimeframe ?? activeFeed?.interval ?? primaryInterval;

  const handleRunTest = async () => {
    setLaunchingTest(true);
    setTestError(null);
    try {
      let versionId = savedVersionId ?? activeDeployment?.version_id;
      if (!versionId) {
        const saved = await createTemplateRequest({ name: doc.name, file: doc });
        versionId = saved.version_id;
        setSavedVersionId(saved.version_id);
        refreshLive();
      }
      const tradeConn = primaryOrbCapability(doc);
      const to = Date.now();
      const from = to - testRangeDays * 24 * 3_600_000;
      const fallbackTradeThread =
        threads.find(
          (t) =>
            t.state === "installed" &&
            Boolean((t.capabilities as Record<string, unknown> | undefined)?.trade),
        )?.name ?? "";
      const resolvedTradeThread =
        (tradeConn?.thread
          ? resolveMarketDataThread(tradeConn.thread, threads, orbs).thread
          : "") ||
        activeFeed?.resolvedThread ||
        fallbackTradeThread;
      const resolvedInterval = pickBacktestInterval(
        activeTimeframe,
        activeFeed?.interval ?? primaryInterval,
        effectiveSupportedIntervals,
      );
      const started = await launchTest({
        command_id: `tst:${crypto.randomUUID()}`,
        version_id: versionId,
        thread: resolvedTradeThread,
        interval: resolvedInterval,
        from,
        to,
        orb_id: selectedOrbId,
        ...(scoutPass
          ? { scout_pass: true }
          : { deployment_id: activeDeployment?.id, scout_pass: false }),
        trade: buildTradePayload(tradeConn),
      });
      setLastBacktestInterval(resolvedInterval);
      setTestView(started);
      setDrawerTab("ledger");
      setBottomOpen(true);
      toast.success(`Backtest #${started.id} started (${testRangeDays}d · ${resolvedInterval})`);
      if (mode !== "test") nav.go({ mode: "test" });
    } catch (err) {
      const msg = getApiErrorMessage(err, "Could not start backtest");
      setTestError(msg);
      toast.error(msg);
    } finally {
      setLaunchingTest(false);
    }
  };

  const handleCancelTest = async () => {
    if (!testView) return;
    try {
      await cancelTest(testView.id);
      const next = await readTest(testView.id);
      setTestView(next);
      toast.info(`Backtest #${testView.id} cancelled`);
    } catch (err) {
      const msg = getApiErrorMessage(err, "Cancel failed");
      setTestError(msg);
      toast.error(msg);
    }
  };

  const handlePauseToggle = async () => {
    if (!activeDeployment) return;
    try {
      if (activeDeployment.state === "paused") {
        await resumeDeploymentRequest(activeDeployment.id);
        setStatusMsg("Resumed");
        toast.success(`Deployment #${activeDeployment.id} resumed`);
      } else {
        await pauseDeploymentRequest(activeDeployment.id);
        setStatusMsg("Paused");
        toast.success(`Deployment #${activeDeployment.id} paused`);
      }
      window.setTimeout(() => setStatusMsg(null), 2400);
      refreshLive();
    } catch (err) {
      const msg = getApiErrorMessage(err, "Action failed");
      setStatusMsg(msg);
      toast.error(msg);
    }
  };

  const handleStopLevelDrag = React.useCallback((blockId: string, nextPrice: number) => {
    const rounded = Number(nextPrice.toFixed(2));
    setDoc((cur) =>
      updateNodeInDoc(cur, blockId, (n) => {
        if (n.kind !== "call") return n;
        const curInput = n.input ?? {};
        const spot =
          curInput.spot && typeof curInput.spot === "object"
            ? { ...(curInput.spot as Record<string, unknown>) }
            : {};
        if (spot.type === "oco" && spot.stop_loss && typeof spot.stop_loss === "object") {
          spot.stop_loss = {
            ...(spot.stop_loss as Record<string, unknown>),
            trigger_price: rounded,
          };
        } else {
          spot.trigger_price = rounded;
        }
        return { ...n, input: { ...curInput, spot } };
      }),
    );
  }, []);

  const refusals = check?.refusals ?? [];
  const selectedOrb = orbs.find((o) => o.id === selectedOrbId) ?? orbs[0];
  const pairLabel = React.useMemo(
    () => activeFeed?.pairLabel ?? formatPairLabel(doc),
    [activeFeed?.pairLabel, doc],
  );

  const relevantKills = React.useMemo(() => {
    const strategyTradeThreads = Object.values(doc.uses)
      .map((u) => ("orb" in u ? u.orb : null))
      .filter((t): t is string => Boolean(t));
    const orbIds = activeDeployment?.orb_id ? [activeDeployment.orb_id] : undefined;
    return filterRelevantKills(kills, {
      sectorId,
      deploymentId: activeDeployment?.id,
      orbIds,
      strategyTradeThreads,
      orbs,
    });
  }, [kills, doc.uses, activeDeployment, orbs, sectorId]);

  const activeMissionsCount = React.useMemo(
    () => missions.filter((m) => m.state !== "closed").length,
    [missions],
  );

  // Extract backtest ledger & KPIs from `testView.report` (supports exact studio.ts `fills`/`realized`/`bars`/`refused` shape)
  const report = (testView?.report ?? null) as Record<string, unknown> | null;
  const testFills = React.useMemo(() => parseBacktestFills(report), [report]);
  const testRefusals = React.useMemo(
    () =>
      Array.isArray(report?.refused)
        ? (report.refused as Array<{ at?: number; step?: string; reason?: string }>)
        : [],
    [report],
  );
  const replayedBarsCount = typeof report?.bars === "number" ? report.bars : null;

  const testKpis = React.useMemo(() => {
    if (!report) {
      return {
        hasRun: false,
        fills: 0,
        closedCount: 0,
        winRate: "—",
        netPnl: testView?.state === "failed" ? "Failed" : "Ready to simulate",
        netPnlPositive: null as boolean | null,
        maxDd: "—",
      };
    }
    const graded = testFills.filter((f): f is BacktestFillRow & { pnl: number } => f.pnl !== null);
    if (graded.length === 0) {
      return {
        hasRun: true,
        fills: testFills.length,
        closedCount: 0,
        winRate: "—",
        netPnl: "$0.00",
        netPnlPositive: null as boolean | null,
        maxDd: "0.0%",
      };
    }
    const wins = graded.filter((t) => t.pnl > 0).length;
    const winRate = `${Math.round((wins / graded.length) * 100)}%`;
    const totalPnl = graded.reduce((s, t) => s + t.pnl, 0);
    const netPnl = `${totalPnl >= 0 ? "+" : "-"}$${Math.abs(totalPnl).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
    const baseEquity = Number(report.initial_capital ?? report.capital ?? 10_000) || 10_000;
    let cum = 0;
    let peak = 0;
    let maxDdPct = 0;
    for (const t of graded) {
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
      hasRun: true,
      fills: testFills.length,
      closedCount: graded.length,
      winRate,
      netPnl,
      netPnlPositive: totalPnl >= 0,
      maxDd: maxDdPct > 0 ? `-${maxDdPct.toFixed(1)}%` : "0.0%",
    };
  }, [report, testFills, testView?.state]);

  const fidelityCount = Array.isArray(report?.fidelity_gaps) ? report.fidelity_gaps.length : 0;
  const testRunning = launchingTest || testView?.state === "running" || testView?.state === "queued";
  const resolvedThreadLabel =
    chartMeta?.resolvedThread || activeFeed?.resolvedThread || primaryCap?.thread || "";
  const tickerMeta = [pairLabel, activeTimeframe, resolvedThreadLabel].filter(Boolean).join(" · ");

  // Mode-specific controls injected into `<VelaChartGroup />`'s top-left overlay (pair + timeframe live inside VelaChartGroup)
  const chartOverlay =
    mode === "test" ? (
      <>
        <span className="h-3 w-px bg-border/70" />
        <div className="inline-flex items-center rounded bg-muted/70 p-0.5 font-mono text-[10px]">
          {TEST_RANGE_OPTIONS.map((r) => (
            <button
              key={r.days}
              type="button"
              onClick={() => setTestRangeDays(r.days)}
              className={cn(
                "cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors",
                testRangeDays === r.days
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
        <span className="h-3 w-px bg-border/70" />
        {testRunning ? (
          <span className="inline-flex items-center gap-1.5 font-mono font-medium text-primary">
            <span className="size-1.5 rounded-full bg-primary motion-safe:animate-pulse" />
            {testView ? `Simulating #${testView.id} (${testView.state})…` : "Starting backtest…"}
          </span>
        ) : testView?.state === "failed" ? (
          <span className="font-mono font-medium text-destructive">
            Failed: {testView.reason || "Backtest error"}
          </span>
        ) : (
          <>
            <span
              className={cn(
                "font-mono font-semibold tabular-nums",
                testKpis.netPnlPositive === true
                  ? "text-emerald-500"
                  : testKpis.netPnlPositive === false
                    ? "text-destructive"
                    : "text-muted-foreground",
              )}
            >
              {testKpis.netPnl}
            </span>
            {testKpis.hasRun ? (
              <>
                <span className="font-mono text-muted-foreground tabular-nums">
                  WR <b className="font-medium text-foreground">{testKpis.winRate}</b>
                </span>
                <span className="font-mono text-muted-foreground tabular-nums">
                  Fills <b className="font-medium text-foreground">{testKpis.fills}</b>
                </span>
                <span className="font-mono text-muted-foreground tabular-nums">
                  DD <b className="font-medium text-foreground">{testKpis.maxDd}</b>
                </span>
                {replayedBarsCount !== null ? (
                  <span className="font-mono text-muted-foreground tabular-nums">
                    {replayedBarsCount} bars
                  </span>
                ) : null}
              </>
            ) : null}
          </>
        )}
        <span className="h-3 w-px bg-border/70" />
        <div className="inline-flex items-center rounded bg-muted/70 p-0.5 text-[10px]">
          <button
            type="button"
            onClick={() => setScoutPass(true)}
            data-testid="scout-mode-pass"
            className={cn(
              "cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors",
              scoutPass ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            Scout: Pass
          </button>
          <button
            type="button"
            onClick={() => setScoutPass(false)}
            data-testid="scout-mode-recorded"
            className={cn(
              "cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors",
              !scoutPass ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            Recorded
          </button>
        </div>
        {testError ? <span className="font-mono text-[10.5px] text-destructive">{testError}</span> : null}
      </>
    ) : mode === "live" ? (
      <>
        <span className="h-3 w-px bg-border/70" />
        <span className="inline-flex items-center gap-1.5 font-mono text-foreground">
          <span
            className={cn(
              "size-1.5 rounded-full",
              activeDeployment?.state === "deployed"
                ? "bg-emerald-500 motion-safe:animate-pulse"
                : activeDeployment?.state === "paused"
                  ? "bg-amber-500"
                  : "bg-muted-foreground/50",
            )}
          />
          {activeDeployment ? activeDeployment.state : "Not deployed"}
        </span>
        <span className="font-mono text-muted-foreground tabular-nums">
          <b className="font-medium text-foreground">{activeMissionsCount}</b> active · {missions.length} total
        </span>
        {selectedOrb ? (
          <Link
            to="/observatory/orbs/$orbId"
            params={{ orbId: String(selectedOrb.id) }}
            className="inline-flex items-center gap-1 font-mono text-muted-foreground transition-colors hover:text-foreground"
          >
            {selectedOrb.name}
            <ExternalLink className="size-3" />
          </Link>
        ) : null}
      </>
    ) : null;

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="flex h-[calc(100svh-2.75rem)] w-full flex-col overflow-hidden bg-background text-foreground"
        data-testid="live-strategy-builder"
      >
        {/* Edge-to-Edge Main Stage */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Primary Center Canvas */}
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {mode === "build" ? (
              <>
                {/* BUILD MODE: 100% Unobstructed React Flow Canvas */}
                <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
                  <LiveFlow
                    doc={doc}
                    onChangeDoc={setDoc}
                    mode={mode}
                    nav={nav}
                    check={check}
                    missions={missions}
                    testView={testView}
                  />
                </div>

                {/* Collapsible Bottom Market Chart Drawer (Collapsed by default in Build) */}
                <div className="shrink-0 border-t border-border/70 bg-card/40">
                  <button
                    type="button"
                    onClick={toggleBottom}
                    className="flex h-8 w-full cursor-pointer items-center justify-between px-3 text-[11px] text-muted-foreground transition-colors hover:bg-muted/30 hover:text-foreground"
                  >
                    <span className="inline-flex items-center gap-2 font-mono">
                      <TrendingUp className="size-3.5" />
                      <span>
                        Market chart · {pairLabel} · {activeTimeframe}
                        {resolvedThreadLabel ? ` · ${resolvedThreadLabel}` : ""}
                      </span>
                    </span>
                    {bottomOpen ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
                  </button>
                  {bottomOpen ? (
                    <div className="h-[260px] border-t border-border/60">
                      <LiveChart
                        doc={doc}
                        feeds={marketFeeds}
                        mode={mode}
                        testView={testView}
                        activeFeedId={activeFeed?.id}
                        onActiveFeedChange={(id) => {
                          setSelectedRoomKey(id);
                          setChartTimeframe(null);
                          setChartMeta(null);
                        }}
                        timeframeOverride={chartTimeframe ?? undefined}
                        onSelectTimeframe={setChartTimeframe}
                        backtestInterval={lastBacktestInterval ?? undefined}
                        running={null}
                        orbId={selectedOrb?.id}
                        missions={missions}
                        overlay={chartOverlay}
                        onMetaChange={setChartMeta}
                        onStopLevelDrag={handleStopLevelDrag}
                      />
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                {/* TEST & LIVE MODES: Full-Bleed TradingView Candlestick Chart */}
                <div className="relative min-h-0 flex-1 overflow-hidden">
                  <LiveChart
                    doc={doc}
                    feeds={marketFeeds}
                    mode={mode}
                    testView={testView}
                    activeFeedId={activeFeed?.id}
                    onActiveFeedChange={(id) => {
                      setSelectedRoomKey(id);
                      setChartTimeframe(null);
                      setChartMeta(null);
                    }}
                    timeframeOverride={chartTimeframe ?? undefined}
                    onSelectTimeframe={setChartTimeframe}
                    backtestInterval={lastBacktestInterval ?? undefined}
                    running={
                      mode === "test" && testRunning
                        ? { roomKey: activeFeed?.roomKey, interval: lastBacktestInterval ?? activeTimeframe }
                        : null
                    }
                    orbId={selectedOrb?.id}
                    missions={missions}
                    overlay={chartOverlay}
                    onMetaChange={setChartMeta}
                    onStopLevelDrag={handleStopLevelDrag}
                  />
                </div>

                {/* TradingView Strategy Tester Bottom Drawer */}
                <div className="shrink-0 border-t border-border/70 bg-card/40">
                  <div className="flex h-8 items-center justify-between px-3">
                    <div className="flex h-full items-center gap-4" role="tablist" aria-label="Bottom panel">
                      {(
                        [
                          { id: "flow", label: "Flow" },
                          {
                            id: "ledger",
                            label:
                              mode === "test"
                                ? `Fills (${testFills.length})`
                                : `Missions (${missions.length})`,
                          },
                          { id: "journal", label: `Journal (${journal.length})` },
                        ] as const
                      ).map((t) => {
                        const active = bottomOpen && drawerTab === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => {
                              setDrawerTab(t.id);
                              setBottomOpen(true);
                            }}
                            className={cn(
                              "relative -mb-px flex h-full cursor-pointer items-center text-[11.5px] transition-colors",
                              active
                                ? "font-semibold text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-primary"
                                : "font-medium text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {t.label}
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={toggleBottom}
                      aria-label={bottomOpen ? "Collapse bottom drawer" : "Expand bottom drawer"}
                      className="grid size-6 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    >
                      {bottomOpen ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
                    </button>
                  </div>

                  {bottomOpen ? (
                    <div className="h-[228px] overflow-hidden border-t border-border/60 bg-background">
                      {drawerTab === "flow" ? (
                        <LiveFlow
                          doc={doc}
                          mode={mode}
                          nav={nav}
                          check={check}
                          missions={missions}
                          testView={testView}
                        />
                      ) : drawerTab === "ledger" ? (
                        mode === "test" ? (
                          <div className="h-full overflow-y-auto">
                            {testRunning ? (
                              <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
                                <span className="size-2 rounded-full bg-primary motion-safe:animate-pulse" />
                                {testView
                                  ? `Running backtest #${testView.id} (${testView.state}) across ${testRangeDays}d of ${lastBacktestInterval ?? activeTimeframe} bars…`
                                  : `Starting backtest across ${testRangeDays}d of ${activeTimeframe} bars…`}
                              </div>
                            ) : testView?.state === "failed" ? (
                              <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-xs">
                                <span className="font-semibold text-destructive">Backtest #{testView.id} failed</span>
                                <span className="max-w-xl font-mono text-[11px] text-muted-foreground">
                                  {testView.reason || "No error reason returned by host."}
                                </span>
                              </div>
                            ) : testError ? (
                              <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-xs">
                                <span className="font-semibold text-destructive">Could not launch backtest</span>
                                <span className="max-w-xl font-mono text-[11px] text-muted-foreground">{testError}</span>
                              </div>
                            ) : testFills.length === 0 ? (
                              <div className="flex h-full flex-col items-center justify-center gap-1.5 px-6 text-center text-xs text-muted-foreground">
                                <span>
                                  {testView
                                    ? `Test #${testView.id} (${testView.state}${replayedBarsCount !== null ? ` · ${replayedBarsCount} bars replayed` : ""}) — 0 fills triggered.`
                                    : "Click Run Backtest to replay historical venue bars and plot entries, stops, and P&L on the chart."}
                                </span>
                                {testRefusals.length > 0 ? (
                                  <span className="font-mono text-[11px] text-amber-500">
                                    {testRefusals.length} order refusal(s): {testRefusals[0]?.reason}
                                  </span>
                                ) : null}
                              </div>
                            ) : (
                              <table className="w-full text-left font-mono text-[11.5px] tabular-nums">
                                <thead className="sticky top-0 border-b border-border/60 bg-card/90 text-[10px] text-muted-foreground uppercase">
                                  <tr>
                                    <th className="px-4 py-2 font-medium">#</th>
                                    <th className="px-4 py-2 font-medium">Time</th>
                                    <th className="px-4 py-2 font-medium">Mission</th>
                                    <th className="px-4 py-2 font-medium">Side</th>
                                    <th className="px-4 py-2 font-medium">Price</th>
                                    <th className="px-4 py-2 font-medium">Qty</th>
                                    <th className="px-4 py-2 text-right font-medium">Realized P&amp;L</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-border/50">
                                  {testFills.map((f) => (
                                    <tr key={f.index} className="hover:bg-muted/30">
                                      <td className="px-4 py-1.5 text-muted-foreground">{f.index}</td>
                                      <td className="px-4 py-1.5 text-muted-foreground">
                                        {f.at ? new Date(f.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"}
                                      </td>
                                      <td className="px-4 py-1.5 text-muted-foreground">
                                        {f.mission ? `#${f.mission}` : "—"}
                                      </td>
                                      <td
                                        className={cn(
                                          "px-4 py-1.5 font-semibold uppercase",
                                          f.side === "buy" ? "text-emerald-500" : "text-destructive",
                                        )}
                                      >
                                        {f.side}
                                      </td>
                                      <td className="px-4 py-1.5">
                                        {f.price !== null ? `$${f.price.toFixed(2)}` : "—"}
                                      </td>
                                      <td className="px-4 py-1.5">
                                        {f.qty !== null ? f.qty.toLocaleString(undefined, { maximumFractionDigits: 4 }) : "—"}
                                      </td>
                                      <td
                                        className={cn(
                                          "px-4 py-1.5 text-right font-semibold",
                                          f.pnl !== null && f.pnl > 0
                                            ? "text-emerald-500"
                                            : f.pnl !== null && f.pnl < 0
                                              ? "text-destructive"
                                              : "text-muted-foreground",
                                        )}
                                      >
                                        {f.pnl !== null
                                          ? `${f.pnl >= 0 ? "+" : "-"}$${Math.abs(f.pnl).toFixed(2)}`
                                          : "—"}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </div>
                        ) : (
                          <div className="h-full overflow-y-auto">
                            {missions.length === 0 ? (
                              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                                No missions recorded for this sector yet.
                              </div>
                            ) : (
                              <div className="divide-y divide-border/50">
                                {missions.map((m) => {
                                  const active = nav.search.mission === m.id;
                                  const isLive = m.state !== "closed";
                                  return (
                                    <button
                                      key={m.id}
                                      type="button"
                                      onClick={() =>
                                        nav.go({ mission: m.id, block: undefined, source: undefined })
                                      }
                                      className={cn(
                                        "flex w-full items-center gap-4 px-4 py-2 text-left text-xs transition-colors",
                                        active ? "bg-primary/[0.08]" : "hover:bg-muted/30",
                                      )}
                                    >
                                      <span className="font-mono font-semibold tabular-nums">#{m.id}</span>
                                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                                        {isLive ? <span className="size-1.5 rounded-full bg-emerald-500" /> : null}
                                        {m.state}
                                      </span>
                                      <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                                        orb #{m.orb_id}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )
                      ) : (
                        <div className="h-full overflow-y-auto px-4 py-2.5">
                          {journal.length === 0 ? (
                            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                              No durable journal entries recorded yet.
                            </div>
                          ) : (
                            <div className="divide-y divide-border/50 font-mono text-[11px]">
                              {journal
                                .slice(-40)
                                .reverse()
                                .map((row) => (
                                  <div key={row.id} className="flex items-baseline gap-3 py-1.5">
                                    <span className="shrink-0 text-muted-foreground tabular-nums">
                                      {new Date(row.at).toLocaleTimeString()}
                                    </span>
                                    <span className="shrink-0 font-semibold text-foreground">{row.type}</span>
                                    <span className="truncate text-muted-foreground">
                                      {JSON.stringify(row.content)}
                                    </span>
                                  </div>
                                ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </main>

          {/* Flat Docked Right Inspector Rail */}
          {inspectorOpen ? (
            <aside className="flex w-[320px] shrink-0 flex-col overflow-hidden border-l border-border/70 bg-card/40">
              {/* Compact Sticky Strategy Header (folded from removed top workspace bar) */}
              <div
                className="sticky top-0 z-20 shrink-0 space-y-2 border-b border-border/70 bg-card/90 px-3 py-2.5 backdrop-blur-md"
                data-testid="strategy-inspector-header"
              >
                {/* Row 1: Name + deployment/kill pills + overflow menu */}
                <div className="flex items-center gap-1.5">
                  <div className="min-w-0 flex-1">
                    {mode === "build" ? (
                      <input
                        value={doc.name}
                        onChange={(e) => setDoc((cur) => ({ ...cur, name: e.target.value }))}
                        aria-label="Strategy name"
                        className="w-full truncate border-b border-transparent bg-transparent font-outfit text-sm font-semibold tracking-tight text-foreground outline-none transition-colors hover:border-border focus:border-primary"
                      />
                    ) : (
                      <h1 className="truncate font-outfit text-sm font-semibold tracking-tight text-foreground">
                        {doc.name}
                      </h1>
                    )}
                    <div className="mt-0.5 flex items-center gap-1.5">
                      <span className="truncate font-mono text-[10.5px] text-muted-foreground/80">
                        {tickerMeta}
                      </span>
                      {statusMsg ? (
                        <span className="shrink-0 font-mono text-[10.5px] text-primary">
                          · {statusMsg}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {activeDeployment ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/70 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-foreground">
                      <span
                        className={cn(
                          "size-1.5 rounded-full",
                          activeDeployment.state === "deployed"
                            ? "bg-emerald-500"
                            : activeDeployment.state === "paused"
                              ? "bg-amber-500"
                              : "bg-muted-foreground/50",
                        )}
                      />
                      {activeDeployment.state}
                    </span>
                  ) : null}

                  {relevantKills.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setModal("kill")}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-destructive/15 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-destructive transition-colors hover:bg-destructive/20"
                    >
                      <OctagonX className="size-3" />
                      {relevantKills.length}
                    </button>
                  ) : null}

                  {/* Overflow Menu (`⋯`) */}
                  <div className="relative shrink-0" ref={menuRef}>
                    <button
                      type="button"
                      aria-label="More studio actions"
                      aria-expanded={menuOpen}
                      onClick={() => setMenuOpen((o) => !o)}
                      className={cn(
                        "grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground",
                        menuOpen && "bg-muted/70 text-foreground",
                      )}
                    >
                      <MoreHorizontal className="size-4" />
                    </button>

                    {menuOpen ? (
                      <div className="absolute top-full right-0 z-50 mt-1.5 w-56 overflow-hidden rounded-xl bg-popover p-1 text-xs text-popover-foreground ring-1 ring-inset ring-border shadow-xl">
                        <button
                          type="button"
                          onClick={() => {
                            setModal("json");
                            setMenuOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                        >
                          <Braces className="size-3.5 text-muted-foreground" />
                          Inspect JSON
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            nav.go({ dev: nav.search.dev ? undefined : true });
                            setMenuOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                        >
                          <Code2 className="size-3.5 text-muted-foreground" />
                          <span>Dev mode</span>
                          {nav.search.dev ? <Check className="ml-auto size-3.5 text-primary" /> : null}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setModal("issues");
                            setMenuOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                        >
                          <ShieldAlert className="size-3.5 text-muted-foreground" />
                          <span>Sector issues</span>
                          <span className="ml-auto font-mono text-[10.5px] text-muted-foreground tabular-nums">
                            {issues.length}
                          </span>
                        </button>

                        <div className="my-1 h-px bg-border/60" />

                        <button
                          type="button"
                          onClick={() => {
                            setModal("fidelity");
                            setMenuOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                        >
                          <AlertTriangle className="size-3.5 text-muted-foreground" />
                          <span>Fidelity gaps</span>
                          <span className="ml-auto font-mono text-[10.5px] text-muted-foreground tabular-nums">
                            {fidelityCount}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setModal("sweep");
                            setMenuOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                        >
                          <SlidersHorizontal className="size-3.5 text-muted-foreground" />
                          Parameter sweep
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setModal("compare");
                            setMenuOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                        >
                          <GitCompare className="size-3.5 text-muted-foreground" />
                          Compare scout
                        </button>

                        {selectedOrb ? (
                          <>
                            <div className="my-1 h-px bg-border/60" />
                            <Link
                              to="/observatory/orbs/$orbId"
                              params={{ orbId: String(selectedOrb.id) }}
                              onClick={() => setMenuOpen(false)}
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                            >
                              <ExternalLink className="size-3.5 text-muted-foreground" />
                              Open orb ({selectedOrb.name})
                            </Link>
                          </>
                        ) : null}

                        <div className="my-1 h-px bg-border/60" />

                        {activeDeployment?.upgrade ? (
                          <button
                            type="button"
                            onClick={() => {
                              setModal("upgrade");
                              setMenuOpen(false);
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-primary hover:bg-muted/70"
                          >
                            <UploadCloud className="size-3.5" />
                            Upgrade to v{activeDeployment.upgrade.version}
                          </button>
                        ) : null}

                        {activeDeployment ? (
                          <button
                            type="button"
                            onClick={() => {
                              setModal("undeploy");
                              setMenuOpen(false);
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                          >
                            <PowerOff className="size-3.5 text-muted-foreground" />
                            Undeploy #{activeDeployment.id}
                          </button>
                        ) : null}

                        <button
                          type="button"
                          onClick={() => {
                            setModal("kill");
                            setMenuOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-destructive hover:bg-destructive/10"
                        >
                          <OctagonX className="size-3.5" />
                          Kill switch{kills.length ? ` (${kills.length})` : ""}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>

                {/* Row 2: Build / Test / Live Mode Switcher */}
                <div
                  className="grid h-7 grid-cols-3 items-center rounded-lg bg-muted/60 p-0.5 ring-1 ring-inset ring-border/60"
                  role="tablist"
                  aria-label="Studio mode"
                >
                  {(["build", "test", "live"] as BuilderMode[]).map((m) => {
                    const active = mode === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => nav.go({ mode: m, mission: undefined })}
                        className={cn(
                          "flex h-6 cursor-pointer items-center justify-center gap-1.5 rounded-md text-[11.5px] font-medium capitalize transition-colors",
                          active
                            ? "bg-card text-foreground shadow-2xs ring-1 ring-inset ring-border/70"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {m === "live" && activeDeployment?.state === "deployed" ? (
                          <span className="size-1.5 rounded-full bg-emerald-500" />
                        ) : null}
                        {m}
                      </button>
                    );
                  })}
                </div>

                {/* Row 3: Ready + Save + Primary CTA */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setModal("checks")}
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors",
                      checking
                        ? "text-muted-foreground hover:bg-muted/60"
                        : check?.passed
                          ? "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                          : "bg-destructive/12 text-destructive hover:bg-destructive/18",
                    )}
                    title="Inspect composer validation checks"
                  >
                    {checking ? (
                      <span>Checking…</span>
                    ) : check?.passed ? (
                      <>
                        <span className="size-1.5 rounded-full bg-emerald-500" />
                        <span>Ready</span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="size-3" />
                        <span className="tabular-nums">
                          {refusals.length} {refusals.length === 1 ? "issue" : "issues"}
                        </span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSave}
                    title="Save strategy (Cmd/Ctrl+S)"
                    className="ml-auto inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground active:scale-[0.97] disabled:opacity-40"
                  >
                    <Save className="size-3.5" />
                    <span>{saving ? "Saving…" : "Save"}</span>
                  </button>

                  {mode === "test" ? (
                    testView && (testView.state === "running" || testView.state === "queued") ? (
                      <button
                        type="button"
                        onClick={handleCancelTest}
                        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-destructive px-2.5 text-xs font-medium text-destructive-foreground transition-[opacity,transform] hover:opacity-92 active:scale-[0.97]"
                      >
                        <Square className="size-3" />
                        Cancel #{testView.id}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={launchingTest}
                        onClick={handleRunTest}
                        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground shadow-xs transition-[opacity,transform] hover:opacity-92 active:scale-[0.97] disabled:opacity-50"
                      >
                        <Play className="size-3" />
                        {launchingTest ? "Starting…" : "Run Backtest"}
                      </button>
                    )
                  ) : mode === "live" && activeDeployment ? (
                    <button
                      type="button"
                      onClick={handlePauseToggle}
                      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground shadow-xs transition-[opacity,transform] hover:opacity-92 active:scale-[0.97]"
                    >
                      {activeDeployment.state === "paused" ? (
                        <Play className="size-3" />
                      ) : (
                        <Pause className="size-3" />
                      )}
                      {activeDeployment.state === "paused" ? "Resume" : "Pause"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setModal("deploy")}
                      data-testid="launch-freestyle-button"
                      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground shadow-xs transition-[opacity,transform] hover:opacity-92 active:scale-[0.97]"
                    >
                      <Rocket className="size-3" />
                      Deploy
                    </button>
                  )}
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-hidden">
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
              </div>
            </aside>
          ) : null}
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
