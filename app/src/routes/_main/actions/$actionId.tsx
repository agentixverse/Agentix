import { createFileRoute } from "@tanstack/react-router";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Brain,
  CheckCircle,
  Clock,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@/hooks/navigation";
import { useEffect, useRef, useState } from "react";

import api, { getApiErrorMessage } from "@/api/client";

import {
  useArmStop,
  useCloseMission,
  useKillMission,
  usePostUserAction,
  useRunTradeCycle,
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
import { drawEntry, entryOldType } from "@/journal/entries";
import type { JournalEntry as JournalEntryDrawn } from "@/journal/stream";
import { answerBody, openQuestion, type OpenQuestion } from "@/missions/question";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Card, CardContent } from "@/components/atoms/card";
import { Input } from "@/components/atoms/input";
import { Skeleton } from "@/components/atoms/skeleton";
import { ErrorState } from "@/components/molecules/data-surface";
import { EmptyState } from "@/components/molecules/empty-state";
import { StrategyAttribution } from "@/components/molecules/strategy-attribution";
import { useRedirectOnForeignSector } from "@/hooks/use-sector-scope";
import { cn } from "@/utils";

export const Route = createFileRoute("/_main/actions/$actionId")({
  component: ActionDetailPage,
});

function ActionDetailPage() {
  const params = useParams();
  const tradeId = Number(params.actionId);

  // Initial read to determine if active
  const initialQuery = useTradeDetails(tradeId);
  const tradePreview = initialQuery.status === "ready" ? initialQuery.data : null;
  const isLive = tradePreview?.mission_state === "live" || tradePreview?.mission_state === "exploring";
  // The live tape stays on while the mission is exploring, live or closing —
  // the close event arrives on it, so closing must keep the stream open.
  const isStreaming =
    tradePreview?.mission_state === "exploring" ||
    tradePreview?.mission_state === "live" ||
    tradePreview?.mission_state === "closing";

  // 5s polling stream fallback for live actions
  const tradeState = useTradeDetails(tradeId, { refetchInterval: isLive ? 5000 : false });
  const trade = tradeState.status === "ready" ? tradeState.data : tradePreview;

  // Zero-latency SSE live tape subscription with Last-Event-ID tracking
  useTradeStream(trade?.sector_id ?? null, { enabled: isStreaming });

  // 9.2a: the journal's first read (GET /missions/:id/journal). The row carries
  // no journal and the stream only appends what arrives after it opens (a closed
  // mission's stream never opens), so seed the cache from the page; the stream
  // dedups by id on top of it.
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!tradeId || Number.isNaN(tradeId)) return;
    let cancelled = false;
    api.get<JournalEntry[]>(`/missions/${tradeId}/journal?limit=500`).then(
      ({ data }) => {
        if (cancelled || !data?.length) return;
        queryClient.setQueryData<TradeDetail>(["trades", tradeId], (prev) => {
          if (!prev) return prev;
          const have = new Set((prev.journal ?? []).map((e) => e.id));
          const fresh = data.filter((e) => !have.has(e.id));
          if (!fresh.length) return prev;
          const seq = (e: JournalEntry) => (e as unknown as JournalEntryDrawn).seq ?? 0;
          return { ...prev, journal: [...(prev.journal ?? []), ...fresh].sort((a, b) => seq(a) - seq(b)) };
        });
      },
      () => {},
    );
    return () => { cancelled = true; };
  }, [tradeId, queryClient]);

  // Second of the three id-addressed detail routes. Same rule: the workspace
  // moved, so a trade from the previous sector is no longer where we are.
  useRedirectOnForeignSector(trade?.sector_id, "/actions");

  const postAction = usePostUserAction();
  const runCycleMutation = useRunTradeCycle();
  const armStop = useArmStop();
  const closeMission = useCloseMission();
  const killMission = useKillMission();
  const [part, setPart] = useState("100");
  const [triggerPrice, setTriggerPrice] = useState("");
  const [showKillWhy, setShowKillWhy] = useState(false);
  const [killWhy, setKillWhy] = useState("stop new entries — you pressed it");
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
    setDirective("");
    scrollToBottom();
    postAction.mutate(
      { tradeId, message: msg, action_type: "directive" },
      {
        onSettled: () => {
          scrollToBottom();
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

  const getStatusColor = (status: string) => {
    // The real enum is ANALYZING | REJECTED | EXECUTING | SUCCEEDED | FAILED.
    // PROPOSED / APPROVED / COMPLETED / CANCELLED were branches for statuses
    // `trade_actions` has never had — the same phantom set that made the
    // Approve/Reject buttons unreachable.
    switch (status) {
      case "ANALYZING":
        return "bg-amber-500/10 text-amber-600 border-amber-500/20 dark:text-amber-400";
      case "EXECUTING":
        return "bg-orange-500/10 text-orange-600 border-orange-500/20 dark:text-orange-400";
      case "SUCCEEDED":
        return "bg-emerald-500/10 text-emerald-600 border-emerald-500/20 dark:text-emerald-400";
      case "FAILED":
      case "REJECTED":
        return "bg-red-500/10 text-red-600 border-red-500/20 dark:text-red-400";
      default:
        return "bg-slate-500/10 text-slate-600 border-slate-500/20 dark:text-slate-400";
    }
  };

  const reversedEntries = [...(journalEntries ?? [])].reverse();
  const executionEntry = reversedEntries.find((e) => e.type === "TRADE_EXECUTION");
  const execContent = executionEntry?.content as TradeExecutionContent | undefined;
  const proposal = execContent?.trade_details;
  const isEnter = proposal?.proposalType === "ENTER_POSITION" ? proposal : null;

  const entryPrice = trade.realized ?? null;
  const stopLoss = isEnter?.stopLossPrice;
  const takeProfit = isEnter?.takeProfitPrice;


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

  return (
    <div className="flex flex-1 flex-col h-[calc(100svh-4rem)] min-h-0 overflow-hidden" data-testid="action-chat-view">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3 p-4 pb-3 border-b shrink-0">
        <div className="flex-1 min-w-[200px]">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold">
              {trade.summary || `Mission #${trade.id}`}
            </h1>
            {trade.trading_pair && (
              <Badge variant="outline" className="font-mono text-xs">
                {trade.trading_pair}
              </Badge>
            )}
            <Badge variant="secondary" className="text-xs capitalize">
              {trade.mission_state}
            </Badge>
            {isLive && (
              <Badge variant="secondary" className="text-xs bg-emerald-500/10 text-emerald-600 border-emerald-500/20 dark:text-emerald-400">
                Live
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2 mt-1">
            {createdDate && (
              <>
                <p className="text-xs text-muted-foreground">
                  Created {createdDate.toLocaleDateString()} at{" "}
                  {createdDate.toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </p>
                <span className="text-muted-foreground">·</span>
              </>
            )}
            <StrategyAttribution trade={trade} showCompilation />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant="outline" className={getStatusColor(trade.status)}>
            {trade.status}
          </Badge>

          {isLive && (
            <>
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs bg-blue-500/10 text-blue-600 border-blue-500/20 hover:bg-blue-500/20 dark:text-blue-400 cursor-pointer"
                disabled={runCycleMutation.isPending}
                data-testid="run-analysis-now-button"
                onClick={() => runCycleMutation.mutate(tradeId)}
              >
                <Sparkles className="size-3.5" />
                {runCycleMutation.isPending ? "Analyzing..." : "Run Analysis Now"}
              </Button>

              {/* 9.2b (app/screens.7): the four one-click actions, each the same
                  request as the words would be. Close arrives with the door's
                  { part } change; stop, kill and look-now post here. A resting
                  stop may not move until 9.4a, so the stop button shows only
                  while none rests and says why otherwise. */}
              {/* Close all or part (screens rule 7): a fraction of what the mission
                  holds, converted per coin inside the door. 100% is the
                  whole close. */}
              <span className="flex items-center gap-1.5">
                <Input
                  value={part}
                  onChange={(e) => setPart(e.target.value)}
                  placeholder="%" 
                  inputMode="decimal"
                  className="h-8 w-16 text-xs"
                  data-testid="close-part"
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1.5 text-xs cursor-pointer"
                  disabled={!(Number(part) > 0 && Number(part) <= 100) || closeMission.isPending}
                  data-testid="close-button"
                  onClick={() => closeMission.mutate({ tradeId, part: Number(part) / 100 })}
                >
                  Close
                </Button>
              </span>
              {(() => {
                const restingStop = trade.actions?.find((a) => a.state === "resting");
                return (
                  <span className="flex items-center gap-1.5">
                    {restingStop && (
                      <span className="text-xs text-muted-foreground" data-testid="stop-resting-note">
                        Stop resting ({restingStop.id})
                      </span>
                    )}
                    <Input
                      value={triggerPrice}
                      onChange={(e) => setTriggerPrice(e.target.value)}
                      placeholder="Trigger price"
                      inputMode="decimal"
                      className="h-8 w-28 text-xs"
                      data-testid="stop-trigger-price"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1.5 text-xs cursor-pointer"
                      disabled={!/^\d+(\.\d+)?$/.test(triggerPrice.trim()) || armStop.isPending}
                      data-testid="tighten-stop-button"
                      onClick={() => armStop.mutate({ tradeId, triggerPrice: triggerPrice.trim() })}
                    >
                      {restingStop ? "Move stop" : "Tighten the stop"}
                    </Button>
                  </span>
                );
              })()}
              {showKillWhy ? (
                <span className="flex items-center gap-1.5">
                  <Input
                    value={killWhy}
                    onChange={(e) => setKillWhy(e.target.value)}
                    placeholder="Why"
                    className="h-8 w-56 text-xs"
                    data-testid="kill-why"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5 text-xs cursor-pointer"
                    disabled={killWhy.trim().length === 0 || killMission.isPending}
                    data-testid="kill-confirm"
                    onClick={() => killMission.mutate({ sectorId: trade.sector_id, missionId: tradeId, why: killWhy.trim() })}
                  >
                    Stop new entries
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 text-xs cursor-pointer"
                    data-testid="kill-cancel"
                    onClick={() => setShowKillWhy(false)}
                  >
                    Cancel
                  </Button>
                </span>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1.5 text-xs cursor-pointer"
                  data-testid="stop-new-entries-button"
                  onClick={() => setShowKillWhy(true)}
                >
                  Stop new entries
                </Button>
              )}
              {agentsReady && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1.5 text-xs cursor-pointer"
                  disabled={postAction.isPending}
                  data-testid="look-now-button"
                  onClick={() => postAction.mutate({ tradeId, message: "Look now", action_type: "directive" })}
                >
                  Look now
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Live Engine Heartbeat Banner */}
      {isLive && (() => {
        const hb = trade as unknown as {
          strategy_name?: string | null;
          pair?: string | null;
          interval?: string | null;
          last_checked_at?: number | null;
          next_check_at?: number | null;
          waiting_on?: { id: string; title: string; status: string } | null;
        };
        const now = Date.now();
        const formatAgo = (ts: number) => {
          const sec = Math.max(0, Math.round((now - ts) / 1000));
          if (sec < 60) return "just now";
          const min = Math.round(sec / 60);
          if (min < 60) return `${min}m ago`;
          const hr = Math.round(min / 60);
          return `${hr}h ago`;
        };
        const formatIn = (ts: number) => {
          const sec = Math.max(0, Math.round((ts - now) / 1000));
          if (sec < 60) return `${sec}s`;
          const min = Math.round(sec / 60);
          if (min < 60) return `${min}m`;
          const hr = Math.floor(min / 60);
          const rem = min % 60;
          return rem > 0 ? `${hr}h ${rem}m` : `${hr}h`;
        };
        const displayPair = (trade.trading_pair || hb.pair || "").replace("/", " / ");
        const waitingTitle = hb.waiting_on?.title
          ? hb.waiting_on.title.charAt(0).toUpperCase() + hb.waiting_on.title.slice(1)
          : null;

        return (
          <div
            className="bg-emerald-500/[0.06] border-b border-emerald-500/20 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0"
            data-testid="live-reflex-strip"
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-600 dark:text-emerald-400">
                <span className="size-2 rounded-full bg-emerald-500 motion-safe:animate-pulse" />
                <span>Alive</span>
              </div>
              <span className="text-muted-foreground/50">·</span>
              {hb.last_checked_at ? (
                <>
                  <span className="text-muted-foreground">
                    Last checked <span className="font-medium text-foreground">{formatAgo(hb.last_checked_at)}</span>
                  </span>
                  {hb.next_check_at ? (
                    <>
                      <span className="text-muted-foreground/50">·</span>
                      <span className="text-muted-foreground">
                        Next check in <span className="font-medium text-foreground">{formatIn(hb.next_check_at)}</span>
                      </span>
                    </>
                  ) : null}
                </>
              ) : (
                <span className="text-muted-foreground">Warming up market data &amp; indicators…</span>
              )}
              {waitingTitle ? (
                <>
                  <span className="text-muted-foreground/50">·</span>
                  <span className="text-muted-foreground">
                    {hb.waiting_on?.status || "Watching"}{" "}
                    <span className="font-semibold text-foreground">{waitingTitle}</span>
                    {displayPair ? <> on <span className="font-mono font-medium text-foreground">{displayPair}</span></> : null}
                  </span>
                </>
              ) : null}
            </div>

            <div className="flex items-center gap-3 font-mono text-xs">
              {stopLoss && (
                <span className="bg-red-500/10 text-red-600 dark:text-red-400 px-1.5 py-0.5 rounded border border-red-500/20">
                  SL: {typeof stopLoss === "number" ? `${stopLoss}%` : String(stopLoss)}
                </span>
              )}
              {takeProfit && (
                <span className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 rounded border border-emerald-500/20">
                  TP: {typeof takeProfit === "number" ? `${takeProfit}%` : String(takeProfit)}
                </span>
              )}
              {entryPrice != null && (
                <div>
                  <span className="text-muted-foreground text-[10px] mr-1">REALIZED:</span>
                  <span className="font-semibold">${Number(entryPrice).toFixed(2)}</span>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {question && <AskUser key={`${question.block}:${question.deadline}`} tradeId={tradeId} question={question} />}

      {/* Chat-style Journal */}
      <div ref={chatContainerRef} className="flex-1 overflow-auto p-4 space-y-4" data-testid="chat-message-stream">
        {journalEntries?.length === 0 ? (
          <div className="flex items-center justify-center py-12">
            <EmptyState
              icon={Activity}
              title="No Conversation Yet"
              description="Ask a question or provide guidance to the AI below to start discussing this trade"
            />
          </div>
        ) : (
          journalEntries?.map((entry) => (
            <JournalEntryCard key={entry.id} entry={entry} />
          ))
        )}

        {(postAction.isPending || runCycleMutation.isPending) && (
          <div className="flex gap-3" data-testid="agent-thinking-indicator">
            <div className="flex-shrink-0 w-8 h-8 rounded-full bg-blue-100 text-blue-600 dark:bg-blue-900/50 dark:text-blue-400 flex items-center justify-center">
              <Brain className="h-4 w-4" />
            </div>
            <div className="flex-1">
              <div className="inline-block rounded-lg px-4 py-3 bg-blue-50 dark:bg-blue-950/50 text-foreground border border-blue-200 dark:border-blue-800/40 shadow-sm">
                <div className="flex items-center gap-3">
                  <div className="animate-spin rounded-full h-4 w-4 border-2 border-blue-600 border-t-transparent"></div>
                  <span className="text-sm font-medium">
                    {runCycleMutation.isPending
                      ? "Agent is running live market evaluation cycle..."
                      : "Agent is analyzing directive and formulating response..."}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Chat Input - Sticky */}
      <div className="sticky bottom-0 border-t bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 p-4">
        {isLive ? (
          <div className="flex flex-col gap-2">
            {/* Quick Directive Suggestions */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none" data-testid="directive-shortcuts-bar">
              <span className="text-[11px] text-muted-foreground font-medium shrink-0">
                Directives:
              </span>
              {[
                "Halt new entries",
                "Tighten stop loss to 1.5%",
                "Force close position",
                "Resume normal scouting",
                "Take profit immediately",
              ].map((shortcut) => (
                <button
                  key={shortcut}
                  type="button"
                  onClick={() => handleSendDirective(shortcut)}
                  className="inline-flex items-center rounded-full border bg-muted/40 hover:bg-accent px-2.5 py-0.5 text-xs text-muted-foreground hover:text-foreground transition-colors shrink-0 whitespace-nowrap cursor-pointer"
                  data-testid={`directive-shortcut-${shortcut.toLowerCase().replace(/\s+/g, "-")}`}
                >
                  {shortcut}
                </button>
              ))}
            </div>

            <div className="flex items-end gap-3">
              <div className="flex-1">
                <Input
                  value={directive}
                  onChange={(e) => setDirective(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !postAction.isPending) {
                      e.preventDefault();
                      handleSendDirective();
                    }
                  }}
                  placeholder="Ask about this trade or provide guidance to the AI..."
                  disabled={postAction.isPending}
                  className="min-h-[44px]"
                  data-testid="action-directive-input"
                />
              </div>
              <Button
                onClick={() => handleSendDirective()}
                disabled={!directive.trim() || postAction.isPending}
                size="default"
                className="h-[44px] px-4 cursor-pointer"
                data-testid="send-directive-button"
              >
                <Send className="h-4 w-4" />
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <CheckCircle className="size-4 text-emerald-500" />
              This action has concluded — read-only archive transcript.
            </span>
            {trade.realized != null && (
              <span
                className={cn(
                  "font-mono font-medium",
                  trade.realized > 0
                    ? "text-emerald-600 dark:text-emerald-400"
                    : trade.realized < 0
                    ? "text-destructive"
                    : ""
                )}
              >
                {trade.realized > 0 ? "+" : ""}${trade.realized.toFixed(2)}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// 9.1b P4 (re-done for the manager): the old card is back verbatim, fed by
// entries.tsx's ONE map. `entryOldType` teaches its switches the new type
// names; anything unmapped keeps its own name and hits the old default
// (Clock). drawEntry still supplies the words.
function JournalEntryCard({ entry }: { entry: JournalEntry }) {
  const e = entry as unknown as JournalEntryDrawn;
  const drawn = drawEntry(e);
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

  const isHalt =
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
              {isHalt ? "Trade Door Veto — Mission Auto-Paused" : "Trade Door Veto — Execution Intercepted"}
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
            {isHalt ? "HALT ENFORCED" : "DOOR VETO"}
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
          <div className="text-xs font-semibold opacity-80 mb-2">Affected Positions</div>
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
