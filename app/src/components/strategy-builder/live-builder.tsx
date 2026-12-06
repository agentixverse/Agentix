import * as React from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { intervalToMs as intervalMs, marketBarsQueryFn } from "@/api/hooks/use-market-bars";
import { MotionConfig, motion } from "framer-motion";
import { ErrorState } from "@/components/molecules/data-surface";
import { Tabs, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { Button } from "@/components/atoms/button";
import { Skeleton } from "@/components/atoms/skeleton";
import { BottomPanel, BottomPanelSplit } from "@/components/molecules/bottom-panel";
import { PanePageView } from "./pane-pages";
import { RightPane } from "@/components/molecules/right-pane";
import { PaneToggles } from "@/components/molecules/header";
import type { RangeCheck } from "./test-panel";
import { toast } from "sonner";
import {
  AlertTriangle,
  Check,
  Code2,
  CopyPlus,
  GitCompare,
  MoreHorizontal,
  PowerOff,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  UploadCloud,
  Loader2,
  Pause,
  Play,
  Rocket,
} from "lucide-react";

import { getApiErrorMessage } from "@/api/client";
import { useAssetDisplayOptions } from "@/api/hooks/use-asset-metadata";
import { useDeployments, type HostDeployment } from "@/api/hooks/use-deployments";
import { useSectorIssues } from "@/api/hooks/use-issues";
import { useOrbs } from "@/api/hooks/use-orbs";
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

import {
  buildTradePayload,
  pauseDeploymentRequest,
  resumeDeploymentRequest,
} from "./api-extra";
import { LiveChart, type LiveChartMeta } from "./live-chart";
import { LiveDetailsPanel } from "./live-details";
import { TestPanel } from "./test-panel";
import { LivePanel } from "./live-panel";
import { orbsForStrategy } from "./orb-fit";
import { LiveFlow } from "./live-flow";
import { LiveOverlays, type LiveModalKind } from "./live-overlays";
import {
  parseStrategyChartFeeds,
  pickBacktestInterval,
  resolveMarketDataThread,
  type ChartFeed,
} from "@/charts/parse-chart-feeds";
import {
  createBlankDraftStrategy,
  createStarterStrategy,
  parseStrategyDoc,
  primaryBarInterval,
  primaryOrbCapability,
  sanitizeStrategySlug,
  updateNodeInDoc,
  walkStrategyTree,
  type BuilderMode,
  type BuilderNav,
  type StrategyDoc,
} from "./types";
import { formatPairDisplay, type AssetDisplayOptions } from "@/utils/asset-display";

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

function formatPairLabel(doc: StrategyDoc, assetDisplay?: AssetDisplayOptions): string | null {
  const pairInput = doc.inputs?.pair;
  if (Array.isArray(pairInput?.default) && pairInput.default.length >= 2) {
    return formatPairDisplay(pairInput.default.map(String), assetDisplay) || null;
  }
  if (typeof pairInput?.default === "string" && pairInput.default.trim()) {
    return formatPairDisplay(pairInput.default.trim(), assetDisplay) || null;
  }
  const nodes = walkStrategyTree(doc.tree);
  for (const n of nodes) {
    if (n.node.kind === "call" && n.node.input && typeof n.node.input.pair === "string") {
      return formatPairDisplay(n.node.input.pair, assetDisplay) || null;
    }
  }
  const trade = primaryOrbCapability(doc);
  if (trade?.assets.length) {
    return formatPairDisplay(trade.assets, assetDisplay) || null;
  }
  return null;
}

/**
 * Where saving lives: beside the strategy's name, and only when there is something to say: "Unsaved · Save"
 * (also Cmd/Ctrl+S) after an edit, "Saving…" while it writes. A version is only written when asked.
 */
function SaveState({
  saving,
  dirty,
  message,
  onSave,
}: {
  saving: boolean;
  dirty: boolean;
  message: string | null;
  onSave: () => void;
}) {
  if (saving) return <span className="shrink-0 text-[11px] text-muted-foreground">· Saving…</span>;
  if (dirty) {
    return (
      <button
        type="button"
        onClick={onSave}
        title="Save strategy (Cmd/Ctrl+S)"
        data-testid="save-strategy"
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/10"
      >
        <span className="size-1.5 rounded-full bg-amber-500" /> Unsaved · Save
        <kbd className="font-sans text-[10px] text-primary/70">⌘S</kbd>
      </button>
    );
  }
  // Saved is the normal state, so it says nothing; only a fresh outcome ("Saved v3", an error) shows briefly.
  return message ? <span className="shrink-0 text-[11px] text-muted-foreground">· {message}</span> : null;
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
  // The right panel fades in when what it shows changes (mode, block, source, mission), never on page load.
  const panelKey = `${mode}:${nav.search.block ?? ""}:${nav.search.source ?? ""}:${nav.search.mission ?? ""}`;
  const panelMounted = React.useRef(false);
  React.useEffect(() => {
    panelMounted.current = true;
  }, []);
  const { activeSectorId } = useSectorStore();
  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data : [];
  const sectorId = activeSectorId ?? sectors[0]?.id;

  const templatesState = useTemplates(sectorId);
  const deploymentsState = useDeployments(sectorId);
  const orbsState = useOrbs(sectorId);
  const threadsState = useThreads();
  const issuesState = useSectorIssues(sectorId);
  const allMissionsState = useMissions();

  const templates = templatesState.status === "ready" ? templatesState.data : [];
  const deployments = deploymentsState.status === "ready" ? deploymentsState.data : [];
  const orbs = orbsState.status === "ready" ? orbsState.data : [];
  const threads = threadsState.status === "ready" ? threadsState.data : [];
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

  const [doc, setDoc] = React.useState<StrategyDoc>(
    () => (matchedTemplate ? parseStrategyDoc(matchedTemplate.file) : null) ?? createBlankDraftStrategy(),
  );
  const [titleDraft, setTitleDraft] = React.useState<string | null>(null);
  const [hydratedKey, setHydratedKey] = React.useState<string | null>(null);
  const [savedVersionId, setSavedVersionId] = React.useState<number | undefined>(undefined);
  const [selectedOrbId, setSelectedOrbId] = React.useState<number | undefined>(undefined);
  const [check, setCheck] = React.useState<CheckAnswer | null>(null);
  const [checking, setChecking] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [launchingTest, setLaunchingTest] = React.useState(false);
  const [statusMsg, setStatusMsg] = React.useState<string | null>(null);
  // The strategy as last saved, to tell "unsaved changes" from "saved" (null: never saved, as on /new).
  const [savedJson, setSavedJson] = React.useState<string | null>(null);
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
    // Test's settings, run button and results live in the right panel, so it opens on entering Test.
    if (mode === "test") setInspectorOpen(true);
  }, [mode, setBottomOpen, setInspectorOpen]);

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

  // Hydrate `doc` once from the matched template or a clean blank draft for `/new`
  React.useEffect(() => {
    const key = isNew
      ? "new:blank"
      : matchedTemplate
        ? `tpl:${matchedTemplate.template_id}:${matchedTemplate.hash}`
        : null;
    if (!key || key === hydratedKey) return;
    if (isNew) {
      setDoc(createBlankDraftStrategy());
      setTitleDraft(null);
      setHydratedKey(key);
    } else if (matchedTemplate) {
      const parsed = parseStrategyDoc(matchedTemplate.file);
      if (parsed) {
        setDoc(parsed);
        setTitleDraft(null);
        setSavedJson(JSON.stringify(parsed));
      }
      setSavedVersionId(matchedTemplate.template_id);
      setHydratedKey(key);
    }
  }, [hydratedKey, isNew, matchedTemplate]);

  // Default selected orb (and re-sync when the hydrated strategy targets a different venue than the initial orb)
  React.useEffect(() => {
    if (orbs.length === 0) return;
    if (activeDeployment?.orb_id) {
      if (selectedOrbId !== activeDeployment.orb_id) setSelectedOrbId(activeDeployment.orb_id);
      return;
    }
    // Only an orb on the strategy's own network can carry it (orb-fit.ts); never fall back to an unrelated orb.
    const fitting = orbsForStrategy(orbs, doc);
    const current = orbs.find((o) => o.id === selectedOrbId);
    if (current && fitting.includes(current)) return;
    const next = fitting[0]?.id;
    if (next !== selectedOrbId) setSelectedOrbId(next);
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

  // This strategy's own rows: its deployment's and its missions'. The sector journal also carries the host's
  // bookkeeping (reconcile.baseline, reconcile.day_closed, …) and other strategies' rows, which aren't its activity.
  const strategyJournal = React.useMemo(() => {
    const ids = new Set(missions.map((m) => m.id));
    return journal.filter(
      (r) => (activeDeployment && r.deployment_id === activeDeployment.id) || (r.mission_id !== null && ids.has(r.mission_id)),
    );
  }, [journal, missions, activeDeployment]);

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
    void qc.invalidateQueries({ queryKey: ["issues"] });
    if (sectorId) {
      void journalPage(sectorId, 0).then(setJournal).catch(() => {});
    }
  }, [qc, sectorId]);

  const handleSave = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      let saveName = sanitizeStrategySlug(doc.name || doc.tree.title || "new-strategy", "new-strategy");
      if (isNew) {
        const taken = new Set(templates.map((t) => t.name));
        if (taken.has(saveName)) {
          let n = 2;
          while (taken.has(`${saveName}-${n}`)) n++;
          saveName = `${saveName}-${n}`;
        }
      }
      const saveDoc: StrategyDoc = saveName === doc.name ? doc : { ...doc, name: saveName };
      const saved = await createTemplateRequest({ name: saveName, file: saveDoc });
      if (saveDoc !== doc) setDoc(saveDoc);
      setSavedVersionId(saved.version_id);
      setSavedJson(JSON.stringify(saveDoc));
      setStatusMsg(`Saved v${saved.version_id}`);
      toast.success(`Saved ${saveDoc.tree.title || saveName} (v${saved.version_id})`);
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

  const handleLoadStarter = React.useCallback(() => {
    const activeOrb = orbs.find((o) => o.state !== "archived");
    const starter = createStarterStrategy(
      doc.name && doc.name !== "new-strategy" ? doc.name : "spot-pullback",
      activeOrb,
      threads,
    );
    setDoc(starter);
    setTitleDraft(null);
    toast.success("Loaded Spot Pullback starter template");
  }, [doc.name, orbs, threads]);

  // ⋯ → Duplicate: the strategy as it stands, saved as a new strategy with a free name, then opened.
  const [duplicating, setDuplicating] = React.useState(false);
  const handleDuplicate = async () => {
    setDuplicating(true);
    setStatusMsg(null);
    try {
      const taken = new Set(templates.map((t) => t.name));
      let name = `${doc.name}-copy`;
      for (let n = 2; taken.has(name); n++) name = `${doc.name}-copy-${n}`;
      const saved = await createTemplateRequest({ name, file: { ...doc, name } });
      await qc.invalidateQueries({ queryKey: ["templates"] });
      void navigate({ to: "/observatory/strategies/$id", params: { id: String(saved.id) }, search: { mode: "build" } });
    } catch (err) {
      setStatusMsg(getApiErrorMessage(err, "Couldn't duplicate this strategy."));
    } finally {
      setDuplicating(false);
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
    () =>
      parseStrategyChartFeeds(doc, threads, orbs, {
        fallbackOrbId: selectedOrbId,
      }),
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

  // Where a backtest reads its bars: the same thread, interval and pair for the run and the check before it.
  const backtestTarget = React.useMemo(() => {
    const tradeConn = primaryOrbCapability(doc);
    const fallbackTradeThread =
      threads.find(
        (t) => t.state === "installed" && Boolean((t.capabilities as Record<string, unknown> | undefined)?.trade),
      )?.name ?? "";
    const thread =
      (tradeConn?.thread ? resolveMarketDataThread(tradeConn.thread, threads, orbs).thread : "") ||
      activeFeed?.resolvedThread ||
      fallbackTradeThread;
    const interval = pickBacktestInterval(activeTimeframe, activeFeed?.interval ?? primaryInterval, effectiveSupportedIntervals);
    return { tradeConn, thread, interval, assets: activeFeed?.assets ?? null };
  }, [doc, threads, orbs, activeFeed, activeTimeframe, primaryInterval, effectiveSupportedIntervals]);

  // The check before a run: for each period, does the venue answer, and does its history reach that far back?
  // One small read of the first bars of each period (a handful of bars), cached for a minute.
  const probeNow = React.useMemo(() => Math.floor(Date.now() / 60_000) * 60_000, [testRangeDays, backtestTarget]);
  const probes = useQueries({
    queries: TEST_RANGE_OPTIONS.map((r) => {
      const step = intervalMs(backtestTarget.interval);
      const from = probeNow - r.days * 86_400_000;
      return {
        queryKey: ["backtest-probe", backtestTarget.thread, backtestTarget.assets, backtestTarget.interval, r.days, probeNow],
        enabled: mode === "test" && Boolean(backtestTarget.thread && backtestTarget.assets),
        staleTime: 60_000,
        retry: false,
        queryFn: () =>
          marketBarsQueryFn({
            thread: backtestTarget.thread,
            assets: backtestTarget.assets!,
            interval: backtestTarget.interval,
            from,
            to: from + step * 30,
          }),
      };
    }),
  });
  const rangeChecks = React.useMemo<Record<number, RangeCheck>>(() => {
    const out: Record<number, RangeCheck> = {};
    TEST_RANGE_OPTIONS.forEach((r, i) => {
      const q = probes[i];
      const bars = Math.floor((r.days * 86_400_000) / intervalMs(backtestTarget.interval));
      if (!q || (q.fetchStatus === "idle" && q.status === "pending")) out[r.days] = { state: "unknown", bars };
      else if (q.status === "pending") out[r.days] = { state: "checking", bars };
      else if (q.status === "error") out[r.days] = { state: "error", bars, reason: getApiErrorMessage(q.error, "The venue didn't answer") };
      else if ((q.data?.bars.length ?? 0) === 0) out[r.days] = { state: "empty", bars };
      else out[r.days] = { state: "ok", bars };
    });
    return out;
  }, [probes, backtestTarget.interval]);
  const recheckRanges = () => probes.forEach((q) => void q.refetch());
  const runBlocked = rangeChecks[testRangeDays]?.state === "error" || rangeChecks[testRangeDays]?.state === "empty";

  // The Scout's recorded answers this strategy's deployment left in the journal (what "replay recorded" uses).
  const recordedScout = React.useMemo(() => {
    if (!activeDeployment) return null;
    const ids = new Set(missions.map((m) => m.id));
    const since = Date.now() - testRangeDays * 86_400_000;
    return journal.filter((r) => r.type === "scout.answered" && r.mission_id !== null && ids.has(r.mission_id) && r.at >= since).length;
  }, [activeDeployment, missions, journal, testRangeDays]);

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
      const { tradeConn, thread: resolvedTradeThread, interval: resolvedInterval } = backtestTarget;
      const to = Date.now();
      const from = to - testRangeDays * 24 * 3_600_000;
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
  const docRawAssets = React.useMemo(() => {
    const ids: string[] = [];
    for (const inp of Object.values(doc.inputs ?? {})) {
      if (Array.isArray(inp?.default)) ids.push(...inp.default.map(String));
    }
    return ids;
  }, [doc.inputs]);
  const docAssetThreads = React.useMemo(
    () => [
      ...Object.values(doc.uses).map((u) => ("orb" in u ? String(u.orb) : u.thread)),
      ...orbs.map((o) => o.network),
    ],
    [doc.uses, orbs],
  );
  const docAssetDisplay = useAssetDisplayOptions(docAssetThreads, docRawAssets);
  const pairLabel = React.useMemo(
    () => activeFeed?.pairLabel ?? formatPairLabel(doc, docAssetDisplay),
    [activeFeed?.pairLabel, doc, docAssetDisplay],
  );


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
  const docJson = React.useMemo(() => JSON.stringify(doc), [doc]);
  const dirty = isNew || savedJson === null || savedJson !== docJson;

  // Mode-specific controls injected into `<VelaChartGroup />`'s top-left overlay (pair + timeframe live inside VelaChartGroup)
  // Test settings, the run and its results live in the Test panel (test-panel.tsx); the chart's toolbar keeps only
  // the timeframe, plus a running dot so a run is visible while the panel is closed.
  const chartOverlay =
    mode === "test" ? (
      testRunning ? (
        <>
          <span className="h-3 w-px bg-border/70" />
          <span className="inline-flex items-center gap-1.5 font-mono font-medium text-primary">
            <span className="size-1.5 rounded-full bg-primary motion-safe:animate-pulse" />
            {testView ? `Test #${testView.id} running` : "Starting test"}
          </span>
        </>
      ) : null
    ) : mode === "live" ? (
      // The deployment's details and controls are in the Live panel (live-panel.tsx); the chart shows only its state.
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
      </>
    ) : null;

  // An existing strategy's page shows that strategy or says why it can't: while the host answers, a loading
  // state; if it can't be reached, the failure; if the id matches nothing, "no such strategy". It never
  // falls back to a starter (a made-up strategy on a made-up venue would look real and could be saved).
  if (!isNew) {
    const gate = sectorsState.status !== "ready" ? sectorsState : templatesState;
    if (gate.status === "loading") {
      return (
        <div
          className="flex h-[calc(100svh-2.75rem)] flex-col bg-background"
          data-testid="strategy-loading"
          aria-label="Loading strategy"
        >
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-border/60 px-4">
            <div className="flex items-center gap-2.5">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-5 w-20 rounded-full" />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton className="h-7 w-24 rounded-md" />
              <Skeleton className="h-7 w-20 rounded-md" />
            </div>
          </div>
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="flex flex-col gap-3">
              <Skeleton className="min-h-0 flex-1 rounded-xl" />
              <Skeleton className="h-36 shrink-0 rounded-xl" />
            </div>
            <div className="flex flex-col gap-3 rounded-xl border border-border/50 p-4">
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-20 w-full rounded-lg" />
              <Skeleton className="h-24 w-full rounded-lg" />
              <Skeleton className="h-20 w-full rounded-lg" />
            </div>
          </div>
        </div>
      );
    }
    if (gate.status === "error") {
      return (
        <div className="grid h-[calc(100svh-2.75rem)] place-items-center px-4">
          <ErrorState message="Could not load this strategy." detail={gate.detail} onRetry={gate.retry} />
        </div>
      );
    }
    if (!matchedTemplate) {
      return (
        <div className="grid h-[calc(100svh-2.75rem)] place-items-center px-4" data-testid="strategy-not-found">
          <ErrorState
            message={`There's no strategy "${templateKey ?? ""}" here.`}
            detail="The link may be wrong, the strategy may have been deleted, or it belongs to another sector."
          />
        </div>
      );
    }
  }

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
              <BottomPanelSplit
                  id="strategy-build"
                  open={bottomOpen}
                  panel={
                <BottomPanel
                  open={bottomOpen}
                  label="Market chart"
                  testId="strategy-bottom-panel"
                >
                    <div className="h-full">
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
                </BottomPanel>
                  }
                >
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
              </BottomPanelSplit>
            ) : (
              <BottomPanelSplit
                  id="strategy-run"
                  open={bottomOpen}
                  panel={
                <BottomPanel
                  open={bottomOpen}
                  label="Bottom panel"
                  testId="strategy-bottom-panel"
                  header={
                    <Tabs value={drawerTab} onValueChange={(v) => setDrawerTab(v as DrawerTab)} className="h-full">
                      <TabsList variant="line" className="h-full" aria-label="Bottom panel">
                        {(
                          [
                            { id: "flow", label: "Flow" },
                            { id: "ledger", label: mode === "test" ? `Fills (${testFills.length})` : `Missions (${missions.length})` },
                            { id: "journal", label: `Journal (${strategyJournal.length})` },
                          ] as const
                        ).map((t) => (
                          <TabsTrigger key={t.id} value={t.id} className="text-xs">
                            {t.label}
                          </TabsTrigger>
                        ))}
                      </TabsList>
                    </Tabs>
                  }
                >
                    <div className="h-full overflow-hidden bg-background">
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
                            ) : testView?.state === "failed" || testError ? (
                              <div className="flex h-full items-center justify-center px-6 text-center text-xs text-muted-foreground">
                                No fills. The Test panel says why this run didn't finish.
                              </div>
                            ) : testFills.length === 0 ? (
                              <div className="flex h-full flex-col items-center justify-center gap-1.5 px-6 text-center text-xs text-muted-foreground">
                                <span>
                                  {testView
                                    ? `Test #${testView.id} (${testView.state}${replayedBarsCount !== null ? ` · ${replayedBarsCount} bars replayed` : ""}) — 0 fills triggered.`
                                    : "Click Run Backtest to replay historical venue bars and plot entries, stops, and P&L on the chart."}
                                </span>
                                {testRefusals.length > 0 ? (
                                  <span className="text-xs text-amber-500">
                                    {testRefusals.length} order refusal(s): {testRefusals[0]?.reason}
                                  </span>
                                ) : null}
                              </div>
                            ) : (
                              <table className="w-full text-left font-mono text-[11.5px] tabular-nums">
                                <thead className="sticky top-0 border-b border-border/60 bg-card/90 text-xs font-medium text-muted-foreground">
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
                          {strategyJournal.length === 0 ? (
                            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                              No durable journal entries recorded yet.
                            </div>
                          ) : (
                            <div className="divide-y divide-border/50 font-mono text-[11px]">
                              {strategyJournal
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
                </BottomPanel>
                  }
                >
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
              </BottomPanelSplit>
            )}
          </main>

          {/* Flat Docked Right Inspector Rail */}
          {inspectorOpen ? (
            <RightPane
              label="Strategy"
              testId="strategy-right-pane"
              className="[&_[data-slot=button]]:font-sans [&_[data-slot=button]]:font-medium"
              toggles={<PaneToggles />}
              title={
                <>
                  <div className="min-w-0 flex-1">
                    {mode === "build" ? (
                      <input
                        value={titleDraft ?? doc.tree.title ?? doc.name}
                        onChange={(e) => {
                          const nextTitle = e.target.value;
                          setTitleDraft(nextTitle);
                          setDoc((cur) => {
                            const { title: _old, ...restTree } = cur.tree;
                            const trimmed = nextTitle.trim();
                            return {
                              ...cur,
                              name: sanitizeStrategySlug(trimmed || cur.name, "new-strategy"),
                              tree: trimmed ? { ...restTree, title: nextTitle } : restTree,
                            };
                          });
                        }}
                        onBlur={() => setTitleDraft(null)}
                        placeholder="New strategy"
                        aria-label="Strategy name"
                        className="w-full truncate border-b border-transparent bg-transparent font-outfit text-sm font-semibold tracking-tight text-foreground outline-none transition-colors hover:border-border focus:border-primary"
                      />
                    ) : (
                      <h1 className="truncate font-outfit text-sm font-semibold tracking-tight text-foreground">
                        {doc.tree.title || doc.name}
                      </h1>
                    )}
                  </div>
                  {activeDeployment ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] font-medium text-foreground">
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
                        {mode === "build" ? (
                          <button
                            type="button"
                            onClick={() => {
                              handleLoadStarter();
                              setMenuOpen(false);
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                            data-testid="menu-load-starter"
                          >
                            <Sparkles className="size-3.5 text-muted-foreground" />
                            Load starter template
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={duplicating || isNew}
                          onClick={() => {
                            void handleDuplicate();
                            setMenuOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70 disabled:cursor-default disabled:opacity-50"
                          data-testid="duplicate-strategy"
                        >
                          <CopyPlus className="size-3.5 text-muted-foreground" />
                          {duplicating ? "Duplicating…" : "Duplicate"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            nav.go({ page: nav.search.page === "dev" ? undefined : "dev" });
                            setMenuOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                        >
                          <Code2 className="size-3.5 text-muted-foreground" />
                          <span>Developer view</span>
                          {nav.search.page === "dev" ? <Check className="ml-auto size-3.5 text-primary" /> : null}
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
                            nav.go({ page: "sweep" });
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
                            nav.go({ page: "compare" });
                            setMenuOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/70"
                        >
                          <GitCompare className="size-3.5 text-muted-foreground" />
                          Compare scout
                        </button>

                        {!isNew && matchedTemplate ? (
                          <>
                            <div className="my-1 h-px bg-border/60" />
                            <button
                              type="button"
                              onClick={() => {
                                setModal("delete");
                                setMenuOpen(false);
                              }}
                              data-testid="delete-strategy"
                              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-destructive hover:bg-destructive/10"
                            >
                              <Trash2 className="size-3.5" />
                              Delete strategy
                            </button>
                          </>
                        ) : null}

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

                      </div>
                    ) : null}
                  </div>
                                </>
              }
            >
              {nav.search.page ? (
                <PanePageView
                  page={nav.search.page}
                  nav={nav}
                  doc={doc}
                  onChangeDoc={setDoc}
                  testView={testView}
                  deployment={activeDeployment}
                  sectorId={sectorId}
                  templateId={matchedTemplate?.template_id}
                />
              ) : (
              <>
              {/* The panel mirrors the left sidebar: the same surface, one 16px gutter, buttons in the body font. */}
              <div
                className="shrink-0 space-y-2.5 border-b border-sidebar-border px-4 pt-2.5 pb-3"
                data-testid="strategy-inspector-header"
              >
                {/* Only what needs you: the check's issues and unsaved edits. A clean, saved strategy shows nothing here. */}
                {(!checking && check && !check.passed) || dirty || saving || statusMsg ? (
                    <div className="flex min-w-0 items-center gap-1.5">
                      {!checking && check && !check.passed ? (
                        <button
                          type="button"
                          onClick={() => setModal("checks")}
                          className="-mx-1 inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded bg-destructive/12 px-1 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/18"
                          title="See what the composer check refused"
                        >
                          <AlertTriangle className="size-3" />
                          <span className="tabular-nums">
                            {refusals.length} {refusals.length === 1 ? "issue" : "issues"}
                          </span>
                        </button>
                      ) : null}
                      <SaveState saving={saving} dirty={dirty} message={statusMsg} onSave={handleSave} />
                    </div>
                ) : null}

                {/* Row 2: the mode tabs (the shadcn Tabs atom, as on History) */}
                <Tabs value={mode} onValueChange={(v) => nav.go({ mode: v as BuilderMode, mission: undefined })}>
                  <TabsList className="h-8 w-full" aria-label="Studio mode">
                    {(["build", "test", "live"] as BuilderMode[]).map((m) => (
                      <TabsTrigger key={m} value={m} className="text-xs capitalize">
                        {m === "live" && activeDeployment?.state === "deployed" ? (
                          <span className="size-1.5 rounded-full bg-emerald-500" />
                        ) : null}
                        {m}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              </div>

              <motion.div
                key={panelKey}
                initial={panelMounted.current ? { opacity: 0, transform: "translateY(4px)" } : false}
                animate={{ opacity: 1, transform: "translateY(0px)" }}
                transition={{ duration: 0.14, ease: [0.23, 1, 0.32, 1] }}
                className="min-h-0 flex-1 overflow-hidden"
              >
                {mode === "live" && !nav.search.block && !nav.search.source && nav.search.mission == null ? (
                  <LivePanel
                    deployment={activeDeployment}
                    orb={orbs.find((o) => o.id === activeDeployment?.orb_id) ?? null}
                    missions={missions}
                    onPauseToggle={handlePauseToggle}
                    onOpenModal={(m) => setModal(m)}
                    onOpenPage={(page) => nav.go({ page })}
                    onSelectMission={(id) => nav.go({ mission: id, block: undefined, source: undefined })}
                  />
                ) : mode === "test" && !nav.search.block && !nav.search.source && nav.search.mission == null ? (
                  <TestPanel
                    testView={testView}
                    running={testRunning}
                    launching={launchingTest}
                    launchError={testError}
                    rangeDays={testRangeDays}
                    rangeOptions={TEST_RANGE_OPTIONS}
                    onRangeDays={setTestRangeDays}
                    scoutPass={scoutPass}
                    onScoutPass={setScoutPass}
                    kpis={testKpis}
                    barsReplayed={replayedBarsCount}
                    fidelityGaps={Array.isArray(report?.fidelity_gaps) ? (report.fidelity_gaps as string[]) : []}
                    versionId={savedVersionId ?? activeDeployment?.version_id}
                    venue={resolvedThreadLabel}
                    pair={activeFeed?.pairLabel ?? null}
                    rangeChecks={rangeChecks}
                    onRecheck={recheckRanges}
                    recordedScout={recordedScout}
                    interval={lastBacktestInterval ?? activeTimeframe}
                    onRun={handleRunTest}
                    onCancel={handleCancelTest}
                    onDeploy={() => setModal("deploy")}
                    deployed={Boolean(activeDeployment)}
                    onOpenModal={(m) => setModal(m)}
                    onOpenPage={(page) => nav.go({ page })}
                    netOf={(t) => {
                      const graded = parseBacktestFills(t.report).filter((f) => f.pnl !== null);
                      return graded.length ? graded.reduce((sum, f) => sum + (f.pnl ?? 0), 0) : null;
                    }}
                    onPickTest={(t) => {
                      void readTest(t.id).then(setTestView).catch(() => setTestView(t));
                    }}
                  />
                ) : (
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
                    journal={strategyJournal}
                    onRefreshLive={refreshLive}
                    onDeploy={() => setModal("deploy")}
                    onLoadStarter={handleLoadStarter}
                  />
                )}
              </motion.div>
              </>
              )}

              {/* The mode's main action, always in the same place: the bottom of the panel. */}
              {mode !== "build" && !nav.search.page && !nav.search.block && !nav.search.source && nav.search.mission == null ? (
                <div className="flex shrink-0 gap-2 border-t border-sidebar-border px-4 py-3" data-testid="panel-actions">
                  {mode === "test" ? (
                    testRunning ? (
                      <Button variant="outline" className="flex-1" onClick={handleCancelTest} disabled={!testView}>
                        <Square className="size-3.5" />
                        {testView ? `Cancel test #${testView.id}` : "Starting…"}
                      </Button>
                    ) : (
                      <Button
                        className="flex-1"
                        variant={runBlocked ? "outline" : "default"}
                        onClick={handleRunTest}
                        disabled={launchingTest || runBlocked}
                        data-testid="run-backtest"
                      >
                        {launchingTest ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                        {launchingTest ? "Starting…" : "Run backtest"}
                      </Button>
                    )
                  ) : activeDeployment && (activeDeployment.state === "deployed" || activeDeployment.state === "paused") ? (
                    <>
                      <Button variant={mode === "live" ? "default" : "outline"} className="flex-1" onClick={handlePauseToggle}>
                        {activeDeployment.state === "paused" ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                        {activeDeployment.state === "paused" ? "Resume" : "Pause"}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button className="flex-1" onClick={() => setModal("deploy")} data-testid="launch-freestyle-button">
                        <Rocket className="size-3.5" /> Deploy
                      </Button>
                    </>
                  )}
                </div>
              ) : null}
            </RightPane>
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
          templateId={matchedTemplate?.template_id}
          versionId={savedVersionId ?? activeDeployment?.version_id}
          deployment={activeDeployment}
          orbs={orbs}
          selectedOrbId={selectedOrbId}
          issues={issues}
          onRefreshLive={refreshLive}
          onDeployed={(d) => {
            refreshLive();
            nav.go({ mode: "live", deployment: d.id });
          }}
          onDeleted={() => {
            void qc.invalidateQueries({ queryKey: ["templates"] });
            toast.success(`Deleted ${doc.name}`);
            void navigate({ to: "/observatory/strategies" });
          }}
        />
      </div>
    </MotionConfig>
  );
}
