import { createFileRoute } from "@tanstack/react-router";
import { BottomPanelSplit } from "@/components/molecules/bottom-panel";
import { KILL_LEVELS, killLevelLabel, killLevelState } from "@/controls/kills";
import { AnimatePresence } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  ArrowUp,
  BarChart3,
  Brain,
  CandlestickChart,
  CheckCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Layers,
  CircleMinus,
  Clock,
  FileText,
  Plus,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useParams } from "@/hooks/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import api, { getApiErrorMessage } from "@/api/client";

import {
  useArmStop,
  useCloseMission,
  useKillMission,
  usePostUserAction,
  useTradeDetails,
  useTradeStream,
} from "@/api/hooks/use-trades";
import type {
  AIAnalysisContent,
  AIDecisionContent,
  JournalEntry,
  TradeDetail,
  TradeExecutionContent,
} from "@/api/types";
import { collapseConsecutiveRefusals } from "@/journal/collapse";
import { drawEntry, entryOldType } from "@/journal/entries";
import type { JournalEntry as JournalEntryDrawn } from "@/journal/stream";
import { answerBody, openQuestion, type OpenQuestion } from "@/missions/question";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Card, CardContent } from "@/components/atoms/card";
import { Input } from "@/components/atoms/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/atoms/popover";
import { Skeleton } from "@/components/atoms/skeleton";
import { ErrorState } from "@/components/molecules/data-surface";
import { EmptyState } from "@/components/molecules/empty-state";
import { MissionLiveCard } from "@/components/molecules/mission-live-card";
import { StrategyAttribution } from "@/components/molecules/strategy-attribution";
import { MissionChartDrawer } from "@/components/organisms/mission-chart-drawer";
import { MissionInspector } from "@/components/organisms/mission-inspector";
import { buildPaneSurfaces } from "@/components/organisms/mission-pane-drawer";
import { SurfacePanel, type Surface } from "@/components/organisms/surface-panel";
import { ThreadSurface } from "@/components/molecules/thread-panel";
import { useAssetDisplayOptions } from "@/api/hooks/use-asset-metadata";
import { useDeployments } from "@/api/hooks/use-deployments";
import { useThreadRegistry } from "@/api/hooks/use-thread-registry";
import type { Orb } from "@/types/orb";
import { useMissionSurfacesStore } from "@/stores/mission-surfaces-store";
import { useRedirectOnForeignSector } from "@/hooks/use-sector-scope";
import { detectTradeMode } from "@/modes/registry";
import { resolveNetRealized } from "@/modes/spot/ledger";
import { useMissionPanelsStore } from "@/stores/mission-panels-store";
import type { PaneContext } from "@/types/widgets-and-panes";
import { cn } from "@/utils";
import { formatPairDisplay, type AssetDisplayOptions } from "@/utils/asset-display";

export const Route = createFileRoute("/_main/missions/$missionId")({
  component: MissionDetailPage,
});

function CollapsedRefusalGroup({
  entryType,
  reason,
  entries,
  assetDisplay,
}: {
  entryType: string;
  reason: string;
  entries: JournalEntry[];
  assetDisplay?: AssetDisplayOptions;
}) {
  const [expanded, setExpanded] = useState(false);
  const label = entryType.endsWith(".failed") ? "Failed" : "Refused";
  return (
    <div
      className="rounded-xl border border-amber-500/35 bg-amber-500/[0.06] text-xs"
      data-testid="collapsed-refusal-group"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-amber-500/10 cursor-pointer"
        aria-expanded={expanded}
      >
        {expanded ? (
          <ChevronDown className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
        )}
        <AlertTriangle className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
        <span className="font-semibold text-amber-700 dark:text-amber-300 shrink-0 tabular-nums">
          {label} ×{entries.length}
        </span>
        {reason ? (
          <span className="truncate text-muted-foreground">— {reason}</span>
        ) : null}
        <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
          {expanded ? "Hide" : "Expand"}
        </span>
      </button>
      {expanded && (
        <div className="space-y-3 border-t border-amber-500/20 px-3 py-3">
          {entries.map((entry) => (
            <JournalEntryCard key={entry.id} entry={entry} assetDisplay={assetDisplay} />
          ))}
        </div>
      )}
    </div>
  );
}

function MissionDetailPage() {
  const params = useParams();
  const tradeId = Number(params.missionId);

  // Mission row + journal are fetched atomically in `useTradeDetails` with
  // `placeholderData: keepPreviousData` so switching missions never flashes a
  // full-page skeleton or an empty "No Conversation Yet" state.
  const tradeState = useTradeDetails(tradeId);
  const trade = tradeState.status === "ready" ? tradeState.data : null;
  const isCurrentTrade = trade?.id === tradeId;
  const hasClosedEntry =
    isCurrentTrade && (trade.journal ?? []).some((e) => e.type === "mission.closed");
  const isLive =
    isCurrentTrade &&
    !hasClosedEntry &&
    (trade.mission_state === "live" || trade.mission_state === "exploring");
  // The live tape stays on while the mission is exploring, live or closing —
  // the close event arrives on it, so closing must keep the stream open.
  const isStreaming =
    isCurrentTrade &&
    !hasClosedEntry &&
    (trade.mission_state === "exploring" ||
      trade.mission_state === "live" ||
      trade.mission_state === "closing");

  // Zero-latency SSE live tape subscription with Last-Event-ID tracking
  useTradeStream(isCurrentTrade ? (trade?.sector_id ?? null) : null, { enabled: isStreaming, tradeId: isCurrentTrade ? trade.id : null });

  // Second of the three id-addressed detail routes. Same rule: the workspace
  // moved, so a trade from the previous sector is no longer where we are.
  // Only check once the current trade (not keepPreviousData placeholder) is loaded.
  useRedirectOnForeignSector(isCurrentTrade ? trade.sector_id : undefined, "/missions");

  const postAction = usePostUserAction();
  const armStop = useArmStop();
  const closeMission = useCloseMission();
  const killMission = useKillMission();
  const {
    chartOpen,
    inspectorOpen,
    setChartOpen,
  } = useMissionPanelsStore();
  const {
    open: surfacesOpen,
    active: activeSurface,
    setOpen: setSurfacesOpen,
    openSurface,
    back: backSurface,
  } = useMissionSurfacesStore();
  const closeSurfaces = () => setSurfacesOpen(false);

  // The deployment this mission belongs to, from the sector deployments list
  // (resolved as the live-strategy pane resolves it); missions don't name theirs.
  const deploymentsQuery = useDeployments(trade?.sector_id ?? 0);
  const deployments = deploymentsQuery.status === "ready" ? deploymentsQuery.data : [];
  const missionDeployment = useMemo(() => {
    if (trade?.deployment_id != null) {
      return deployments.find((d) => d.id === trade.deployment_id) ?? null;
    }
    const strategyName = (trade as { strategy_name?: string | null } | undefined)?.strategy_name;
    if (strategyName) {
      const byName = deployments.find((d) => {
        if (!d.file) return false;
        try {
          return (JSON.parse(d.file) as { name?: string }).name === strategyName;
        } catch {
          return false;
        }
      });
      if (byName) return byName;
    }
    if (trade?.folder_name) {
      return deployments.find((d) => d.file === trade.folder_name) ?? null;
    }
    return deployments[0] ?? null;
  }, [deployments, trade]);

  // Its orbs: the ones it acted on, plus the deployment's lane orb.
  const missionOrbIds: number[] = [
    ...(trade?.orb_ids ?? []),
    ...(trade?.orb_id != null ? [trade.orb_id] : []),
    ...(missionDeployment?.orb_id != null ? [missionDeployment.orb_id] : []),
  ].filter((id, i, arr) => arr.indexOf(id) === i);
  const orbQueries = useQueries({
    queries: missionOrbIds.map((id) => ({
      queryKey: ["orb", id],
      queryFn: async () => (await api.get<Orb>(`/orbs/${id}`)).data,
      enabled: !!id,
    })),
  });

  // Data threads named in the deployment file's `uses` (thread names).
  const usesNames = useMemo(() => {
    const file = missionDeployment?.file;
    if (!file) return [];
    try {
      const doc = JSON.parse(file) as { uses?: Record<string, { orb?: string; thread?: string }> };
      const names = new Set<string>();
      for (const u of Object.values(doc.uses ?? {})) {
        if (u.orb) names.add(u.orb);
        if (u.thread) names.add(u.thread);
      }
      return [...names];
    } catch {
      return [];
    }
  }, [missionDeployment?.file]);
  const registry = useThreadRegistry();
  // Resolve human-readable token symbols & network names from the mission's orb/strategy threads.
  const missionAssetThreads = useMemo(() => {
    const names = new Set<string>(usesNames);
    for (const q of orbQueries) {
      if (q.data?.network) names.add(q.data.network);
      for (const t of q.data?.threads ?? []) {
        if (t.state === "attached" && t.name) names.add(t.name);
      }
    }
    return [...names];
  }, [usesNames, orbQueries]);
  const missionRawAssetIds = useMemo(() => {
    const ids: Array<string | null | undefined> = [
      ...(trade?.assets ?? []),
      trade?.trading_pair,
      trade?.base_asset,
      trade?.quote_asset,
    ];
    for (const e of trade?.journal ?? []) {
      const c = e.content as unknown as {
        assets?: unknown;
        fee?: { asset?: string } | null;
        moved?: Array<{ asset?: string }> | null;
        trade?: { spot?: { assets?: string[] } };
      };
      if (Array.isArray(c?.assets)) {
        for (const a of c.assets) if (typeof a === "string") ids.push(a);
      }
      if (Array.isArray(c?.trade?.spot?.assets)) {
        for (const a of c.trade.spot.assets) if (typeof a === "string") ids.push(a);
      }
      if (c?.fee?.asset) ids.push(c.fee.asset);
      if (Array.isArray(c?.moved)) {
        for (const m of c.moved) if (m?.asset) ids.push(m.asset);
      }
    }
    return ids;
  }, [trade]);
  const missionAssetDisplay = useAssetDisplayOptions(missionAssetThreads, missionRawAssetIds);
  // "Look now" wakes the scout as any chat does — hidden when no model is set
  // (app/screens.7); /ready's `agents` part is the model's status.
  const ready = useQuery({
    queryKey: ["ready"],
    queryFn: () => api.get<{ parts?: Record<string, { status: string }> }>("/ready").then((r) => r.data),
    retry: false,
    staleTime: 30_000,
  });
  const agentsReady = ready.data?.parts?.agents?.status === "ready";
  const [directive, setDirective] = useState("");
  const [directivesOpen, setDirectivesOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showToolReads, setShowToolReads] = useState(false);
  const summaryStorageKey = `agentix-mission-summary:${tradeId}`;
  const [missionSummary, setMissionSummary] = useState<string>(() => {
    try {
      return localStorage.getItem(`agentix-mission-summary:${tradeId}`) ?? "";
    } catch {
      return "";
    }
  });
  const [summaryDraft, setSummaryDraft] = useState(missionSummary);
  const [summaryPopoverOpen, setSummaryPopoverOpen] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(summaryStorageKey) ?? "";
      setMissionSummary(saved);
      setSummaryDraft(saved);
    } catch {
      setMissionSummary("");
      setSummaryDraft("");
    }
  }, [summaryStorageKey]);

  const handleSaveSummary = () => {
    const trimmed = summaryDraft.trim();
    setMissionSummary(trimmed);
    try {
      if (trimmed) {
        localStorage.setItem(summaryStorageKey, trimmed);
      } else {
        localStorage.removeItem(summaryStorageKey);
      }
    } catch {
      // ignore storage quota errors
    }
    setSummaryPopoverOpen(false);
  };

  const reportMutationError = (err: unknown, fallback: string) => {
    const msg = getApiErrorMessage(err, fallback);
    setActionError(msg);
    toast.error(msg);
  };

  const journalEntries = trade?.journal;
  // 9.5 (screens rule 13): the question a block asks you, pinned at the top until it
  // is answered or its deadline passes. The stream appends new entries, so an answer
  // that lands drops the pin; the 5s poll drops it at the deadline.
  const question: OpenQuestion | null = openQuestion(
    (journalEntries ?? []).map((e) => ({
      seq: (e as unknown as JournalEntryDrawn).seq ?? 0,
      type: e.type,
      content: e.content as unknown as Record<string, unknown>,
    })),
    Date.now(),
  );
  const tradeLoading = tradeState.status === "loading" && !trade;
  const journalLoading = tradeLoading;

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const chatContainerRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    const el = chatContainerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
  };

  const handleSendDirective = (textToSend?: string) => {
    const msg = (textToSend ?? directive).trim();
    if (!msg || postAction.isPending) return;
    setActionError(null);
    postAction.mutate(
      { tradeId, message: msg, action_type: "directive" },
      {
        onSuccess: () => {
          if (textToSend === undefined) setDirective("");
          setActionError(null);
          scrollToBottom();
        },
        onError: (err) => {
          reportMutationError(err, "Could not send message.");
        },
      }
    );
  };

  useEffect(() => {
    scrollToBottom();
  }, [journalEntries?.length]);

  if (tradeLoading || journalLoading) {
    return (
      <div className="flex flex-1 flex-col gap-4 p-4">
        <div className="flex items-center gap-4">
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-6 w-20" />
        </div>
        <div className="space-y-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <Card key={i}>
              <CardContent className="p-4">
                <div className="flex items-start gap-3">
                  <Skeleton className="h-6 w-6 rounded-full" />
                  <div className="space-y-2 flex-1">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                  <Skeleton className="h-4 w-16" />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  if (tradeState.status === "error") {
    return (
      <div className="flex flex-1 flex-col gap-4 p-4 justify-center">
        <ErrorState
          message={tradeState.message}
          detail={tradeState.detail}
          onRetry={tradeState.retry}
        />
      </div>
    );
  }

  if (!trade) {
    return (
      <div className="flex flex-1 flex-col gap-4 p-4 justify-center">
        <EmptyState
          icon={AlertTriangle}
          title="Trade Not Found"
          description="The action you're looking for doesn't exist or has been removed."
        />
      </div>
    );
  }

  // Extract real stop-loss / take-profit levels from resting/sent actions and real journal entries
  // (replacing dead legacy TRADE_EXECUTION lookup).
  const { stopLoss, takeProfit } = (() => {
    let sl: number | undefined;
    let tp: number | undefined;
    const actions = (trade as unknown as { actions?: Array<{ state?: string; trade?: unknown; kind?: string }> }).actions ?? [];
    for (const a of [...actions].reverse()) {
      const raw = typeof a.trade === "string" ? (() => { try { return JSON.parse(a.trade); } catch { return null; } })() : a.trade;
      const ticket = raw && typeof raw === "object" ? (Object.values(raw as Record<string, unknown>)[0] as Record<string, unknown> | undefined) : undefined;
      if (!ticket) continue;
      const tType = String(ticket.type ?? "");
      if (sl === undefined && (tType === "stop_loss" || tType === "stop_loss_limit")) {
        const p = Number(ticket.trigger_price);
        if (Number.isFinite(p) && p > 0) sl = p;
      }
      if (sl === undefined && ticket.stop_loss && typeof ticket.stop_loss === "object") {
        const p = Number((ticket.stop_loss as Record<string, unknown>).trigger_price);
        if (Number.isFinite(p) && p > 0) sl = p;
      }
      if (tp === undefined && (tType === "take_profit" || tType === "take_profit_limit")) {
        const p = Number(ticket.trigger_price);
        if (Number.isFinite(p) && p > 0) tp = p;
      }
      if (tp === undefined && ticket.take_profit && typeof ticket.take_profit === "object") {
        const p = Number((ticket.take_profit as Record<string, unknown>).trigger_price);
        if (Number.isFinite(p) && p > 0) tp = p;
      }
    }
    if (sl === undefined) {
      for (const e of [...(journalEntries ?? [])].reverse()) {
        if (e.type !== "order.modified") continue;
        const sent = (e.content as unknown as { sent?: { type?: string; trigger_price?: number } })?.sent;
        if (sent?.type === "stop_loss" && typeof sent.trigger_price === "number" && sent.trigger_price > 0) {
          sl = sent.trigger_price;
          break;
        }
      }
    }
    return { stopLoss: sl, takeProfit: tp };
  })();

  const createdDate = (() => {
    if (trade.created_at) {
      const d = new Date(trade.created_at);
      if (!Number.isNaN(d.getTime())) return d;
    }
    const firstAt = (journalEntries?.[0] as unknown as { at?: number } | undefined)?.at;
    if (typeof firstAt === "number" && Number.isFinite(firstAt)) {
      const d = new Date(firstAt);
      if (!Number.isNaN(d.getTime())) return d;
    }
    return null;
  })();

  const allEntries = journalEntries ?? [];

  // Surfaces: everything `MissionPaneDrawer` hosted (titles included), plus one
  // per thread the mission uses — its orbs' attached threads, then data
  // threads named in the deployment file's `uses` — deduped by thread name.
  const paneContext: PaneContext = {
    sectorId: trade.sector_id,
    missionId: String(trade.id),
    orbIds: missionOrbIds.map(String),
    mode: detectTradeMode(trade, allEntries),
    readOnly: !isLive,
  };
  const paneSurfaces = buildPaneSurfaces({
    trade,
    journalEntries: allEntries,
    context: paneContext,
    threadPanes: [],
  });
  const releases = registry.data ?? [];
  const orbThreads = orbQueries.flatMap((q) =>
    q.data ? (q.data.threads ?? []).filter((t) => t.state === "attached") : [],
  );
  const missionThreads: { id?: number; name: string; hash: string; ui?: string[] }[] = orbThreads.map((t) => ({
    id: t.id,
    name: t.name,
    hash: t.release_hash,
    ui: releases.find((r) => r.hash === t.release_hash)?.ui,
  }));
  const seenThreadNames = new Set(missionThreads.map((t) => t.name));
  for (const name of usesNames) {
    if (seenThreadNames.has(name)) continue;
    const release =
      releases.find((r) => r.name === name && r.state === "installed") ??
      releases.find((r) => r.name === name);
    if (!release) continue;
    seenThreadNames.add(name);
    missionThreads.push({ name, hash: release.hash, ui: release.ui });
  }
  const threadSurfaces: Surface[] = missionThreads.map((t) => ({
    id: t.id ? `thread-${t.id}` : `thread-${t.name}`,
    title: t.name,
    icon: Layers,
    render: () => <ThreadSurface key={t.name} hash={t.hash} data={{ ...paneContext }} ui={t.ui} />,
  }));
  const surfaces: Surface[] = [...paneSurfaces, ...threadSurfaces];
  const isInternalTelemetry = (e: JournalEntry) => {
    if (e.type === "agent.read" || e.type === "block.moved") return true;
    if (e.type === "scout.answered") {
      const c = e.content as unknown as { changed?: unknown[]; refused?: unknown[] };
      return !c?.changed?.length && !c?.refused?.length;
    }
    return false;
  };
  const hiddenCount = allEntries.filter(isInternalTelemetry).length;
  const visibleEntries = showToolReads
    ? allEntries
    : allEntries.filter((e) => !isInternalTelemetry(e));
  const displayPair =
    formatPairDisplay(
      trade.assets?.length ? trade.assets : trade.trading_pair,
      missionAssetDisplay,
    ) || null;
  const concludedRealized = resolveNetRealized(trade, allEntries);

  return (
    <div
      className="relative -mt-11 flex flex-none flex-col h-[100dvh] max-h-[100dvh] overflow-hidden"
      data-testid="action-chat-view"
    >
      {question && (
        <div className="pt-11 shrink-0">
          <AskUser
            key={`${question.block}:${question.deadline}`}
            tradeId={tradeId}
            question={question}
          />
        </div>
      )}

      {/* The mission stream (with its right pane) over the chart drawer, split by a resize handle. */}
      <BottomPanelSplit
        id="mission"
        open={chartOpen}
        panel={
          <MissionChartDrawer
            trade={trade}
            deployment={missionDeployment}
            journalEntries={allEntries}
            isConcluded={!isLive}
            stopLoss={stopLoss}
            takeProfit={takeProfit}
          />
        }
      >
      {/* Main horizontal split: scrollable mission stream + optional dockable right pane drawer */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Single full-width scroll surface — content glides under the glassy top Header */}
        <div
          ref={chatContainerRef}
          className="flex-1 min-w-0 min-h-0 overflow-y-auto slick-scrollbar"
          data-testid="chat-message-stream"
        >
        <div className="flex min-h-full items-stretch">
          {/* Center chat column: messages + sticky bottom glass composer */}
          <div className="flex flex-1 flex-col min-w-0">
            <div className={cn("mx-auto flex w-full max-w-3xl flex-1 flex-col space-y-4 px-6 pb-8", question ? "pt-4" : "pt-14")}>
              {allEntries.length === 0 && !isLive ? (
                <div className="flex items-center justify-center py-12">
                  <EmptyState
                    icon={Activity}
                    title="No Conversation Yet"
                    description="Ask a question or provide guidance to the AI below to start discussing this trade"
                  />
                </div>
              ) : (
                <>
                  {collapseConsecutiveRefusals(visibleEntries).map((item) =>
                    item.kind === "single" ? (
                      <JournalEntryCard
                        key={item.entry.id}
                        entry={item.entry}
                        assetDisplay={missionAssetDisplay}
                      />
                    ) : (
                      <CollapsedRefusalGroup
                        key={item.id}
                        entryType={item.entryType}
                        reason={item.reason}
                        entries={item.entries}
                        assetDisplay={missionAssetDisplay}
                      />
                    ),
                  )}
                  {isLive && <MissionLiveCard trade={trade} assetDisplay={missionAssetDisplay} />}
                </>
              )}

              {postAction.isPending && (
                <div className="flex gap-3" data-testid="agent-thinking-indicator">
                  <div className="flex-shrink-0 w-8 h-8 rounded-full bg-blue-100 text-blue-600 dark:bg-blue-900/50 dark:text-blue-400 flex items-center justify-center">
                    <Brain className="h-4 w-4" />
                  </div>
                  <div className="flex-1">
                    <div className="inline-block rounded-lg px-4 py-3 bg-blue-50 dark:bg-blue-950/50 text-foreground border border-blue-200 dark:border-blue-800/40 shadow-sm">
                      <div className="flex items-center gap-3">
                        <div className="animate-spin rounded-full h-4 w-4 border-2 border-blue-600 border-t-transparent"></div>
                        <span className="text-sm font-medium">
                          Agent is analyzing directive and formulating response...
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>

            {/* Sticky bottom glass composer (live) or Codex-style floating glass notice (concluded) */}
            <div className="pointer-events-none sticky bottom-0 z-20 mt-auto px-6 pb-3 pt-6 bg-gradient-to-t from-background via-background/75 to-transparent">
              <div className="pointer-events-auto mx-auto w-full max-w-3xl">
                {actionError && (
                  <div
                    role="alert"
                    className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/15 px-3 py-2 text-xs text-destructive backdrop-blur-md"
                    data-testid="action-error-banner"
                  >
                    <span>{actionError}</span>
                    <button
                      type="button"
                      onClick={() => setActionError(null)}
                      className="shrink-0 font-medium underline-offset-2 hover:underline cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {isLive ? (
                  <>
                    <div className="rounded-2xl border border-border/70 bg-card/70 shadow-lg backdrop-blur-xl transition-colors focus-within:border-border">
                      <textarea
                        rows={2}
                        value={directive}
                        onChange={(e) => setDirective(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey && !postAction.isPending) {
                            e.preventDefault();
                            handleSendDirective();
                          }
                        }}
                        placeholder={
                          !agentsReady && ready.isSuccess
                            ? "Configure AGENTIX_MODEL to chat with the scout…"
                            : "Ask about this mission or provide guidance to the scout…"
                        }
                        disabled={postAction.isPending || (!agentsReady && ready.isSuccess)}
                        className="w-full resize-none bg-transparent px-4 pt-3.5 pb-1.5 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none disabled:opacity-50"
                        data-testid="action-directive-input"
                      />

                      {/* Clean T3-style bottom toolbar inside composer (no pill clutter) */}
                      <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
                        <Popover open={directivesOpen} onOpenChange={setDirectivesOpen}>
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              title="Quick directives"
                              aria-label="Quick directives"
                              data-testid="directive-shortcuts-bar"
                              className="grid size-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground cursor-pointer"
                            >
                              <Plus className="size-4" strokeWidth={1.75} />
                            </button>
                          </PopoverTrigger>
                          <PopoverContent
                            align="start"
                            side="top"
                            sideOffset={8}
                            className="w-56 p-1.5 rounded-xl border-border/70 bg-popover/95 backdrop-blur-xl"
                          >
                            <p className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                              Quick directives
                            </p>
                            {[
                              { label: "Run analysis now", prompt: "Look now" },
                              { label: "Drain: no new entries, exits run", prompt: "Drain: no new entries, let exits run" },
                              { label: "Tighten stop loss to 1.5%", prompt: "Tighten stop loss to 1.5%" },
                              { label: "Force close position", prompt: "Force close position" },
                              { label: "Resume normal scouting", prompt: "Resume normal scouting" },
                              { label: "Take profit immediately", prompt: "Take profit immediately" },
                            ].map((shortcut) => (
                              <button
                                key={shortcut.label}
                                type="button"
                                onClick={() => {
                                  setDirectivesOpen(false);
                                  handleSendDirective(shortcut.prompt);
                                }}
                                className="flex w-full items-center rounded-lg px-2 py-1.5 text-left text-xs text-foreground/90 transition-colors hover:bg-accent cursor-pointer"
                                data-testid={`directive-shortcut-${shortcut.label.toLowerCase().replace(/\s+/g, "-")}`}
                              >
                                {shortcut.label}
                              </button>
                            ))}
                          </PopoverContent>
                        </Popover>

                        <div className="flex items-center gap-2 shrink-0">
                          {!agentsReady && ready.isSuccess && (
                            <span
                              className="text-[11px] text-muted-foreground"
                              data-testid="scout-unconfigured-note"
                            >
                              No model
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleSendDirective()}
                            disabled={!directive.trim() || postAction.isPending || (!agentsReady && ready.isSuccess)}
                            aria-label="Send directive"
                            data-testid="send-directive-button"
                            className="grid size-7 place-items-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-35 cursor-pointer"
                          >
                            <ArrowUp className="size-4" strokeWidth={2.25} />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Quiet footer strip under composer */}
                    <div className="flex items-center justify-between gap-3 px-1.5 pt-2 text-[11px] text-muted-foreground">
                      <div className="flex items-center gap-2 min-w-0">
                        {displayPair && (
                          <span className="truncate font-mono text-[11px]" title={displayPair}>
                            {displayPair}
                          </span>
                        )}
                      </div>
                      <StrategyAttribution trade={trade} className="shrink-0" />
                    </div>
                  </>
                ) : (
                  /* Codex / ChatGPT-style floating glass notice card for concluded missions */
                  <div className="flex flex-wrap items-center gap-3.5 rounded-2xl border border-border/75 bg-card/80 px-4 py-3.5 shadow-lg backdrop-blur-xl">
                    <div className="grid size-8 shrink-0 place-items-center rounded-full bg-muted/60 text-muted-foreground">
                      {concludedRealized != null && concludedRealized > 0 ? (
                        <CheckCircle2 className="size-4 text-emerald-500" />
                      ) : concludedRealized != null && concludedRealized < 0 ? (
                        <AlertTriangle className="size-4 text-destructive" />
                      ) : (
                        <CircleMinus className="size-4 text-muted-foreground" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium text-foreground">
                          Mission concluded
                        </p>
                        {concludedRealized != null && (
                          <span
                            className={cn(
                              "font-mono text-xs font-medium tabular-nums",
                              concludedRealized > 0
                                ? "text-emerald-500"
                                : concludedRealized < 0
                                  ? "text-destructive"
                                  : "text-muted-foreground",
                            )}
                          >
                            {concludedRealized > 0 ? "+" : concludedRealized < 0 ? "-" : ""}$
                            {Math.abs(concludedRealized).toFixed(2)}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {missionSummary ? (
                          <span data-testid="concluded-mission-summary">{missionSummary}</span>
                        ) : (
                          <>
                            Read-only archive transcript
                            {displayPair ? ` · ${displayPair}` : ""}.
                          </>
                        )}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setChartOpen(!chartOpen)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-full bg-secondary px-3 text-xs font-medium text-secondary-foreground transition-colors hover:bg-secondary/80 cursor-pointer"
                      >
                        <CandlestickChart className="size-3.5" />
                        {chartOpen ? "Hide chart" : "Open chart"}
                      </button>
                      <Popover
                        open={summaryPopoverOpen}
                        onOpenChange={(open) => {
                          setSummaryPopoverOpen(open);
                          if (open) setSummaryDraft(missionSummary);
                        }}
                      >
                        <PopoverTrigger asChild>
                          <button
                            type="button"
                            data-testid="mission-summary-button"
                            className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground cursor-pointer"
                          >
                            <FileText className="size-3.5" />
                            {missionSummary ? "Edit summary" : "Add summary"}
                          </button>
                        </PopoverTrigger>
                        <PopoverContent
                          align="end"
                          side="top"
                          sideOffset={8}
                          className="w-72 p-3 rounded-xl border-border/70 bg-popover/95 backdrop-blur-xl space-y-2"
                        >
                          <p className="text-xs font-medium text-foreground">
                            Mission summary
                          </p>
                          <textarea
                            rows={3}
                            value={summaryDraft}
                            onChange={(e) => setSummaryDraft(e.target.value)}
                            placeholder="Write a brief takeaway or post-trade note…"
                            data-testid="mission-summary-input"
                            className="w-full resize-none rounded-lg border border-border/60 bg-background/60 px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:border-border"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs cursor-pointer"
                              onClick={() => setSummaryPopoverOpen(false)}
                            >
                              Cancel
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              className="h-7 text-xs cursor-pointer"
                              data-testid="mission-summary-save"
                              onClick={handleSaveSummary}
                            >
                              Save
                            </Button>
                          </div>
                        </PopoverContent>
                      </Popover>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Sticky floating glass right inspector inside the same scroll container */}
          <AnimatePresence initial={false}>
            {inspectorOpen && (
              <MissionInspector
                key="mission-inspector"
                trade={trade}
                isLive={isLive}
                createdDate={createdDate}
                stopLoss={stopLoss}
                takeProfit={takeProfit}
                journalEntries={allEntries}
                assetDisplay={missionAssetDisplay}
                hiddenToolReadCount={hiddenCount}
                showToolReads={showToolReads}
                onToggleToolReads={setShowToolReads}
                closePending={closeMission.isPending}
                armStopPending={armStop.isPending}
                killPending={killMission.isPending}
                onClosePosition={(partFraction) =>
                  closeMission.mutate(
                    { tradeId, part: partFraction },
                    {
                      onSuccess: () => setActionError(null),
                      onError: (err) => reportMutationError(err, "Could not close mission."),
                    },
                  )
                }
                onArmStop={(triggerPrice) =>
                  armStop.mutate(
                    { tradeId, triggerPrice },
                    {
                      onSuccess: () => setActionError(null),
                      onError: (err) => reportMutationError(err, "Could not update stop."),
                    },
                  )
                }
                onKillEntries={(why) =>
                  killMission.mutate(
                    { sectorId: trade.sector_id, missionId: tradeId, why },
                    {
                      onSuccess: () => setActionError(null),
                      onError: (err) => reportMutationError(err, "Could not drain this mission."),
                    },
                  )
                }
              />
            )}
          </AnimatePresence>
        </div>
      </div>

        {/* Dockable right side panel (`PanelRight`) as surfaces */}
        <SurfacePanel
          surfaces={surfaces}
          open={surfacesOpen}
          active={activeSurface}
          onOpen={openSurface}
          onBack={backSurface}
          onClose={closeSurfaces}
        />
      </div>
      </BottomPanelSplit>
    </div>
  );
}

// 9.1b P4 (re-done for the manager): the old card is back verbatim, fed by
// entries.tsx's ONE map. `entryOldType` teaches its switches the new type
// names; anything unmapped keeps its own name and hits the old default
// (Clock). drawEntry still supplies the words.
function JournalEntryCard({
  entry,
  assetDisplay,
}: {
  entry: JournalEntry;
  assetDisplay?: AssetDisplayOptions;
}) {
  const e = entry as unknown as JournalEntryDrawn;
  const drawn = drawEntry(e, assetDisplay);
  const oldType = entryOldType(entry.type);
  const confidence = (e.content as { confidence?: unknown }).confidence;

  // Helper to get dynamic icon
  const getEntryIcon = (entryType: string) => {
    switch (entryType) {
      case "AI_ANALYSIS":
        return <Brain className="h-4 w-4 text-blue-500" />;
      case "AI_DECISION":
        return <CheckCircle className="h-4 w-4 text-purple-500" />;
      case "TRADE_EXECUTION":
        return <Activity className="h-4 w-4 text-green-500" />;
      case "MARKET_DATA":
        return <BarChart3 className="h-4 w-4 text-orange-500" />;
      case "RISK_ANALYSIS":
        return <AlertTriangle className="h-4 w-4 text-red-500" />;

      case "POSITION_MONITOR":
        return <Activity className="h-4 w-4 text-cyan-500" />;
      case "AI_RECOMMENDATION":
        return <Brain className="h-4 w-4 text-indigo-500" />;
      case "USER_ACTION":
        return <CheckCircle className="h-4 w-4 text-emerald-500" />;
      case "SYSTEM_ALERT":
        return <ShieldAlert className="h-4 w-4 text-amber-500" />;
      default:
        return <Clock className="h-4 w-4 text-muted-foreground" />;
    }
  };

  const getEntryTypeLabel = (entryType: string) => {
    switch (entryType) {
      case "AI_ANALYSIS":
        return "AI Analysis";
      case "AI_DECISION":
        return "AI Decision";
      case "TRADE_EXECUTION":
        return "Trade Execution";
      case "MARKET_DATA":
        return "Market Data";
      case "RISK_ANALYSIS":
        return "Risk Analysis";
      case "POSITION_MONITOR":
        return "Position Monitor";
      case "AI_RECOMMENDATION":
        return "AI Recommendation";
      case "USER_ACTION":
        return "User Action";
      case "SYSTEM_ALERT":
        return "System Alert";
      default:
        return entryType
          .toLowerCase()
          .replace(/_/g, " ")
          .replace(/^./, (c) => c.toUpperCase());
    }
  };

  // Detect entry category for styling
  const isWarmup = drawn.title === "Warming up";
  const isAI =
    !isWarmup &&
    (oldType.startsWith("AI_") ||
      oldType === "TRADE_EXECUTION" ||
      oldType === "MARKET_DATA" ||
      oldType === "RISK_ANALYSIS" ||
      oldType === "POSITION_MONITOR");
  const isUser = oldType === "USER_ACTION";
  const isAlert = !isWarmup && oldType === "SYSTEM_ALERT";

  return (
    <div className={`flex gap-3 ${isUser ? "flex-row-reverse" : ""}`} >
      {/* Avatar */}
      <div
        className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center ${
          isAlert
            ? "bg-amber-100 text-amber-600 dark:bg-amber-900/50 dark:text-amber-400"
            : isAI
              ? "bg-blue-100 text-blue-600 dark:bg-blue-900/50 dark:text-blue-400"
              : isUser
                ? "bg-emerald-100 text-emerald-600 dark:bg-emerald-900/50 dark:text-emerald-400"
                : "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400"
        }`}
      >
        {getEntryIcon(oldType)}
      </div>

      {/* Message Bubble */}
      <div className={`flex-1 max-w-[80%] ${isUser ? "text-right" : ""}`} >
        <div
          className={`inline-block rounded-lg px-4 py-3 ${
            isAlert
              ? "bg-amber-50/50 dark:bg-amber-950/20 border border-amber-500/20"
              : isAI
                ? "bg-blue-50 dark:bg-blue-950/50"
                : isUser
                  ? "bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-500/20"
                  : "bg-gray-50 dark:bg-gray-900/50"
          } text-foreground`}
        >
          {/* Header */}
          <div
            className={`flex items-center gap-2 mb-2 ${isUser ? "flex-row-reverse" : ""}`}
          >
            <span className="text-xs font-medium">{drawn.title && drawn.title !== entry.type ? drawn.title : getEntryTypeLabel(oldType)}</span>
            {typeof confidence === "number" && (
              <Badge variant="secondary" className="text-xs">
                {Math.round(confidence * 100)}% confident
              </Badge>
            )}
            <span className="text-xs opacity-60">
              {new Date(e.at).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          </div>

          {/* Main Content */}
          {drawn.body ? (
            <div className="text-sm leading-relaxed mb-2 whitespace-pre-wrap">{drawn.body}</div>
          ) : null}

          {/* Details */}
          {(oldType === "AI_ANALYSIS" || oldType === "AI_DECISION" || oldType === "SYSTEM_ALERT") && (
            <div className="space-y-2 border-t border-border/20 pt-2">
              {oldType === "AI_ANALYSIS" && (
                <AIAnalysisDetails content={entry.content as AIAnalysisContent} />
              )}
              {oldType === "AI_DECISION" && (
                <AIDecisionDetails content={entry.content as AIDecisionContent} />
              )}
              {oldType === "SYSTEM_ALERT" && !drawn.body && (
                <SystemAlertDetails content={(entry.content ?? {}) as unknown as Record<string, unknown>} />
              )}
            </div>
          )}

          {!["AI_ANALYSIS", "AI_DECISION", "USER_ACTION"].includes(oldType) && entry.content != null && (
            <details className="mt-2 text-left">
              <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground select-none">
                Raw payload
              </summary>
              <pre className="mt-1.5 bg-muted/50 max-h-40 overflow-auto rounded p-2 text-xs whitespace-pre-wrap">
                {typeof entry.content === "string"
                  ? entry.content
                  : JSON.stringify(entry.content, null, 2)}
              </pre>
            </details>
          )}

          {/* Screens rule 6: on non-user entries, a rating that writes user.feedback. */}
          {!isUser && <EntryRating entryId={entry.id} />}
        </div>
      </div>
    </div>
  );
}

// 9.2a (screens rule 6): rate one entry — up or down, with a sentence in the
// same POST when there is a reason. Writes one `user.feedback` entry.
function EntryRating({ entryId }: { entryId: number }) {
  const [rating, setRating] = useState<"up" | "down" | null>(null);
  const [comment, setComment] = useState("");
  const [rated, setRated] = useState(false);
  const [saving, setSaving] = useState(false);
  async function rate(r: "up" | "down") {
    setRating(r);
    setSaving(true);
    try {
      await api.post(`/journal/${entryId}/feedback`, comment.trim() ? { rating: r, comment: comment.trim() } : { rating: r });
      setRated(true);
    } catch {
      setRating(null);
    } finally {
      setSaving(false);
    }
  }
  if (rated) return <p className="mt-2 text-xs text-muted-foreground">Rated {rating}.</p>;
  return (
    <div className="mt-2 flex items-center gap-1.5">
      <Button onClick={() => void rate("up")} disabled={saving} size="sm" variant="outline" className="h-7 px-2 text-xs">
        Rate up
      </Button>
      <Button onClick={() => void rate("down")} disabled={saving} size="sm" variant="outline" className="h-7 px-2 text-xs">
        Rate down
      </Button>
      <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="A sentence, if there's a reason (optional)" className="h-7 flex-1 text-xs" />
    </div>
  );
}

// 9.5 (agent-channel rule 10, screens rule 13): the question a block asks you, with
// Yes and No. The answer posts and the pin drops when the journal carries it.
function AskUser({ tradeId, question }: { tradeId: number; question: OpenQuestion }) {
  const [answered, setAnswered] = useState<"yes" | "no" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function answer(a: "yes" | "no") {
    setSaving(true);
    setError(null);
    try {
      await api.post(`/missions/${tradeId}/answer`, answerBody(question, a));
      setAnswered(a);
    } catch (e) {
      // A post that failed shows the host's own sentence so the user can fix it; the question stays up.
      setError(getApiErrorMessage(e, "The answer could not be recorded. The question is still up."));
    } finally {
      setSaving(false);
    }
  }
  if (answered) return <p className="px-4 pt-4 text-xs text-muted-foreground">You answered {answered}.</p>;
  return (
    <div data-testid="user-question" className="mx-4 mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4">
      <p className="text-sm font-medium">{question.title ?? "A block asks you"}</p>
      {question.directions && <p className="mt-1 text-xs text-muted-foreground">{question.directions}</p>}
      <div className="mt-3 flex gap-2">
        <Button data-testid="answer-yes" onClick={() => void answer("yes")} disabled={saving} size="sm">Yes</Button>
        <Button data-testid="answer-no" onClick={() => void answer("no")} disabled={saving} size="sm" variant="outline">No</Button>
      </div>
      {error && <p className="mt-2 text-xs text-destructive" data-testid="user-question-error">{error}</p>}
    </div>
  );
}

// 9.1b P4 (manager): restored with the card. Arguably-ENOUGH pieces read the
// door's sentence: the new refused/kill/fill.not_applied content carries it
// as `reason` (or `why` on a kill), not `message`. The classification arms
// are unchanged; a sentence that does not mention invariants or halts drops
// to the plain costumed box.
function SystemAlertDetails({ content }: { content: Record<string, unknown> }) {
  const message =
    (typeof content.message === "string" ? content.message : null) ??
    (typeof content.reason === "string" ? content.reason : null) ??
    (typeof content.why === "string" ? content.why : null) ??
    "";
  const isInvariantVeto =
    message.includes("invariant") ||
    message.includes("Mechanical invariant") ||
    content.alert_type === "invariant_violation" ||
    content.alert_type === "warning";

  // A kill entry names its level: the card says it in the app's words (Drain / Freeze / Liquidate).
  const killLevel = typeof content.level === "string" && KILL_LEVELS[content.level] ? content.level : null;
  const isHalt =
    killLevel !== null ||
    message.includes("(halt)") ||
    content.severity === "high" ||
    content.requires_action === true;

  if (isInvariantVeto) {
    return (
      <div
        className={cn(
          "rounded-md border p-3.5 space-y-2",
          isHalt
            ? "bg-destructive/10 border-destructive/30 text-destructive dark:text-red-400"
            : "bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200"
        )}
        data-testid="door-veto-card"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldAlert
              className={cn(
                "size-4",
                isHalt ? "text-destructive" : "text-amber-600 dark:text-amber-400"
              )}
            />
            <span className="text-xs font-semibold">
              {killLevel ? `${killLevelState(killLevel)} by a kill` : isHalt ? "Trade Door Veto — Mission Auto-Paused" : "Trade Door Veto — Execution Intercepted"}
            </span>
          </div>
          <Badge
            variant="outline"
            className={cn(
              "text-[10px] uppercase font-mono tracking-wider",
              isHalt
                ? "bg-destructive/20 text-destructive border-destructive/40"
                : "bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40"
            )}
          >
            {killLevel ? killLevelLabel(killLevel) : isHalt ? "HALT ENFORCED" : "DOOR VETO"}
          </Badge>
        </div>
        <p className="text-xs leading-relaxed opacity-90">
          {message}
        </p>
        <p className="text-[10px] text-muted-foreground pt-1 border-t border-border/20">
          Pure JavaScript invariant runtime evaluated at the execution door before money was moved.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-md bg-muted/50 border p-3 text-xs">
      <p>{message}</p>
    </div>
  );
}

function AIAnalysisDetails({ content }: { content: AIAnalysisContent }) {
  // 9.1b P4: the badge reads the scout's `kind`, the metrics grid the
  // confidence as a single Key Metric (key_metrics is gone from the host).
  const kind = (content as unknown as { kind?: string }).kind;
  const confidence = (content as unknown as { confidence?: unknown }).confidence;
  const metrics =
    content.key_metrics ??
    (typeof confidence === "number" ? { Confidence: `${Math.round(confidence * 100)}%` } : undefined);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Badge variant="outline" className="text-xs">
          {content.analysis_type ?? kind}
        </Badge>
      </div>
      {metrics && Object.keys(metrics).length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold opacity-80">Key Metrics</div>
          <div className="grid grid-cols-2 gap-2">
            {Object.entries(metrics).map(([key, value]) => (
              <div key={key} className="bg-muted/50 rounded-md p-2 border border-border/20">
                <div className="text-xs opacity-70 capitalize">{key.replace("_", " ")}</div>
                <div className="text-sm font-semibold">{String(value)}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AIDecisionDetails({ content }: { content: AIDecisionContent }) {
  // 9.1b P4: the decision's account arrives as what the answer `changed` and
  // what it `refused` — the old affected_positions is gone.
  const c = content as unknown as {
    changed?: (string | { name?: string; kind: string })[];
    refused?: { block?: string; block_id?: number; reason?: string }[];
    text?: string | null;
  };
  const changed = (c.changed ?? []).map((x) => (typeof x === "string" ? x : x.name ?? x.kind));
  const refused = (c.refused ?? []).map((r) => `${r.block ?? r.block_id ?? ""}: ${r.reason ?? ""}`.trim());
  return (
    <div className="space-y-3">
      {content.decision_type && (
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-xs">
            {content.decision_type}
          </Badge>
        </div>
      )}
      {(c.text ?? content.reasoning) != null && (
        <div className="bg-muted/50 rounded-md p-3 border border-border/20">
          <div className="text-xs font-semibold opacity-80 mb-1">Reasoning</div>
          <div className="text-sm">{c.text ?? content.reasoning}</div>
        </div>
      )}
      {changed.length > 0 && (
        <div>
          <div className="text-xs font-semibold opacity-80 mb-2">Updated Blocks</div>
          <div className="flex flex-wrap gap-1">
            {changed.map((position, idx) => (
              <Badge key={idx} variant="secondary" className="text-xs">
                {position}
              </Badge>
            ))}
          </div>
        </div>
      )}
      {refused.length > 0 && (
        <div>
          <div className="text-xs font-semibold opacity-80 mb-2">Refused</div>
          <div className="flex flex-wrap gap-1">
            {refused.map((line, idx) => (
              <Badge key={idx} variant="secondary" className="text-xs">
                {line}
              </Badge>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
/* 9.1b P4 CUT LIST (manager rule): `TradeExecutionDetails` is NOT restored */
