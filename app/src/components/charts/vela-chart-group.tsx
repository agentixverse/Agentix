import * as React from "react";
import type { TimelineMark } from "@luxalgo/vela";
import { AlertCircle } from "lucide-react";
import { Skeleton } from "@/components/atoms/skeleton";

import { getApiErrorMessage } from "@/api/client";
import {
  extractSupportedIntervalsFromError,
  parseMarketBarTuples,
  useMarketBars,
} from "@/api/hooks/use-market-bars";
import type { ChartFeed } from "@/charts/parse-chart-feeds";
import {
  VelaTradingChart,
  type VelaBar,
  type VelaPriceLevel,
  type VelaTimeLine,
} from "@/components/strategy-builder/vela-chart";
import { cn } from "@/utils";
import { friendlyVenueError } from "@/utils/venue-errors";

const CHART_TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;

export interface VelaChartReplay {
  active: boolean;
  bars: VelaBar[];
  marks?: TimelineMark[];
  interval: string;
}

export interface VelaChartGroupMeta {
  activeFeedId: string;
  resolvedThread: string;
  supportedIntervals: string[];
  simulated: boolean;
  isBacktestReplay: boolean;
}

export interface VelaChartRunning {
  roomKey?: string;
  feedId?: string;
  interval: string;
}

export interface GroupedChartTab {
  /** Stable tab ID without interval (`<thread>:<base>:<quote>`). */
  id: string;
  /** Pair label shown on the tab (e.g. `"SOL/USDT"`). */
  label: string;
  /** Optional secondary label when feeds span multiple distinct threads. */
  sublabel?: string;
  /** All room keys collapsed into this tab (e.g. `["bars", "bars_1h"]`). */
  roomKeys: string[];
  /** Room-declared intervals in order; `intervals[0]` is the default timeframe. */
  intervals: string[];
  /** Representative feed for this tab (first room in the group). */
  primaryFeed: ChartFeed;
  /** All underlying feeds in this group. */
  feeds: ChartFeed[];
}

/** Group feeds by thread + asset pair so multi-timeframe rooms for the same pair collapse into one tab. */
export function groupChartFeedsByRoom(feeds: readonly ChartFeed[]): GroupedChartTab[] {
  const byKey = new Map<string, GroupedChartTab>();
  // A feed's source is its orb when it has one (an account: two orbs on one venue stay apart), else its thread.
  const sourceOf = (f: ChartFeed) => (f.orbId !== undefined ? `orb:${f.orbId}` : f.resolvedThread || f.requestedThread || "venue");
  const distinctThreads = new Set(feeds.map(sourceOf));
  const showSublabel = distinctThreads.size > 1;

  for (const feed of feeds) {
    const thread = sourceOf(feed);
    const base = feed.assets[0]?.toLowerCase() ?? "";
    const quote = feed.assets[1]?.toLowerCase() ?? "";
    const groupKey = `${thread}:${base}:${quote}`;
    const existing = byKey.get(groupKey);
    if (existing) {
      if (!existing.roomKeys.includes(feed.roomKey)) existing.roomKeys.push(feed.roomKey);
      if (!existing.intervals.includes(feed.interval)) existing.intervals.push(feed.interval);
      existing.feeds.push(feed);
      continue;
    }
    byKey.set(groupKey, {
      id: `${thread}:${feed.assets[0] ?? ""}:${feed.assets[1] ?? ""}`,
      label: feed.pairLabel,
      ...(showSublabel ? { sublabel: feed.sublabel ?? feed.orbName ?? (feed.resolvedThread || feed.requestedThread) } : {}),
      roomKeys: [feed.roomKey],
      intervals: [feed.interval],
      primaryFeed: feed,
      feeds: [feed],
    });
  }
  return Array.from(byKey.values());
}

/** True when `running` points at this tab (by room key and/or feed id). */
export function isTabRunning(tab: GroupedChartTab | undefined, running: VelaChartRunning | null | undefined): boolean {
  if (!running || !tab) return false;
  if (running.roomKey && !tab.roomKeys.includes(running.roomKey)) return false;
  if (running.feedId && tab.id !== running.feedId && !tab.feeds.some((f) => f.id === running.feedId)) return false;
  return true;
}

/**
 * Which feed and interval a tab opens on before the user picks a timeframe:
 * a running run on this tab wins, then the specific feed `selectedId` names,
 * then the tab's first room interval.
 */
export function resolveTabStart(
  tab: GroupedChartTab,
  selectedId: string | null | undefined,
  running: VelaChartRunning | null | undefined,
): { feed: ChartFeed; interval: string } {
  const selectedFeed = selectedId ? tab.feeds.find((f) => f.id === selectedId) : undefined;
  if (isTabRunning(tab, running) && running?.interval) {
    const feed =
      tab.feeds.find((f) => f.interval === running.interval) ?? selectedFeed ?? tab.primaryFeed;
    return { feed, interval: running.interval };
  }
  if (selectedFeed) return { feed: selectedFeed, interval: selectedFeed.interval };
  return { feed: tab.primaryFeed, interval: tab.intervals[0] ?? tab.primaryFeed.interval };
}

export interface VelaChartGroupProps {
  feeds: readonly ChartFeed[];
  /** Controlled active feed/tab ID. Omit for uncontrolled tab state. */
  activeFeedId?: string;
  onActiveFeedChange?: (feedId: string) => void;
  /** Controlled timeframe override (e.g. `"5m"`). Omit for uncontrolled timeframe state. */
  timeframe?: string;
  onTimeframeChange?: (timeframe: string) => void;
  /** `"fill"` measures container height via ResizeObserver; number sets a fixed chart height in px. */
  height?: number | "fill";
  /** Poll `GET /market/bars` every 15s when true (Live mode / open mission). */
  live?: boolean;
  /** Active run indicator: highlights ONLY the matching tab and timeframe while running. */
  running?: VelaChartRunning | null;
  /** Optional historical time range (e.g. concluded mission window). */
  from?: number;
  to?: number;
  /** Fallback orb ID when a feed doesn't carry one. */
  fallbackOrbId?: number;
  /** Optional offline backtest replay bars/marks (used by Strategy Studio Test mode). */
  replay?: VelaChartReplay;
  levels?: VelaPriceLevel[];
  vlines?: VelaTimeLine[];
  marks?: TimelineMark[];
  onLevelDrag?: (levelId: string, nextPrice: number) => void;
  onMetaChange?: (meta: VelaChartGroupMeta) => void;
  /** Optional extra badges/controls rendered beside the timeframe switcher in the top-left overlay. */
  leftOverlay?: React.ReactNode;
  /** Optional extra controls rendered beside the source badge in the top-right (e.g. range pill + close button). */
  rightActions?: React.ReactNode;
  testId?: string;
  chartTestId?: string;
  className?: string;
}

/** Concave 12×12 quarter-circle fillet for the active folder tab's bottom shoulder. */
function TabShoulderFillet({ side }: { side: "left" | "right" }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute bottom-0 size-3 fill-white dark:fill-[#1c202c]",
        side === "left" ? "-left-3" : "-right-3",
      )}
    >
      <path
        d={
          side === "left"
            ? "M 0 12 A 12 12 0 0 0 12 0 L 12 12 Z"
            : "M 0 0 A 12 12 0 0 0 12 12 L 0 12 Z"
        }
      />
    </svg>
  );
}

/**
 * Shared sculpted folder-tab multi-chart component used by both `/strategy` and `/mission`.
 *
 * Resource guarantee: mounts AT MOST ONE `<VelaTradingChart />` and runs AT MOST ONE
 * `useMarketBars(...)` query strictly for the currently active tab's `ChartFeed`.
 */
export function VelaChartGroup({
  feeds,
  activeFeedId,
  onActiveFeedChange,
  timeframe,
  onTimeframeChange,
  height = "fill",
  live = false,
  running = null,
  from,
  to,
  fallbackOrbId,
  replay,
  levels = [],
  vlines = [],
  marks = [],
  onLevelDrag,
  onMetaChange,
  leftOverlay,
  rightActions,
  testId = "vela-chart-group",
  chartTestId = "live-vela-chart",
  className,
}: VelaChartGroupProps) {
  const [internalTabId, setInternalTabId] = React.useState<string | null>(null);
  const [internalTimeframe, setInternalTimeframe] = React.useState<string | null>(null);

  const groupedTabs = React.useMemo(() => groupChartFeedsByRoom(feeds), [feeds]);

  const selectedId = activeFeedId ?? internalTabId;
  const activeTab = React.useMemo(
    () =>
      groupedTabs.find(
        (t) => t.id === selectedId || t.feeds.some((f) => f.id === selectedId),
      ) ?? groupedTabs[0],
    [groupedTabs, selectedId],
  );
  const tabStart = activeTab ? resolveTabStart(activeTab, selectedId, running) : null;
  const activeFeed = tabStart?.feed;

  // Reset uncontrolled tab/timeframe when grouped tab list changes completely
  const tabsSignature = groupedTabs.map((t) => t.id).join("|");
  React.useEffect(() => {
    setInternalTabId((prev) => (prev && groupedTabs.some((t) => t.id === prev) ? prev : null));
    setInternalTimeframe(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabsSignature]);

  const handleSelectTab = (tab: GroupedChartTab) => {
    if (tab.id === activeTab?.id) return;
    if (onActiveFeedChange) onActiveFeedChange(tab.primaryFeed.id);
    else setInternalTabId(tab.id);
    // Reset timeframe override to the newly selected tab's first room interval
    if (onTimeframeChange) {
      onTimeframeChange(tab.intervals[0] ?? tab.primaryFeed.interval);
    } else {
      setInternalTimeframe(null);
    }
  };

  const handleSelectTimeframe = (nextTf: string) => {
    if (onTimeframeChange) onTimeframeChange(nextTf);
    else setInternalTimeframe(nextTf);
  };

  const nativeInterval = tabStart?.interval ?? "1m";
  const activeInterval = timeframe || internalTimeframe || nativeInterval;

  // Measure chart canvas container when `height === "fill"`
  const canvasWrapRef = React.useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = React.useState<number>(
    typeof height === "number" ? height : 360,
  );

  React.useEffect(() => {
    if (typeof height === "number") {
      setMeasuredHeight(height);
      return;
    }
    const el = canvasWrapRef.current;
    if (!el) return;
    let raf = 0;
    const sync = () => {
      const h = Math.max(160, Math.floor(el.getBoundingClientRect().height));
      setMeasuredHeight((prev) => (Math.abs(prev - h) >= 4 ? h : prev));
    };
    sync();
    const ro = new ResizeObserver(() => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(sync);
    });
    ro.observe(el);
    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [height]);

  const isPrimaryFeed = !activeTab || activeTab.id === groupedTabs[0]?.id;
  const activeTabRunning = isTabRunning(activeTab, running);
  const useReplay = Boolean(
    replay?.active &&
      replay.bars.length >= 2 &&
      isPrimaryFeed &&
      activeInterval === replay.interval,
  );

  // Strictly ONE active market-bars query (never fires for inactive tabs or during offline replay)
  const marketBarsQuery = useMarketBars({
    thread: activeFeed ? activeFeed.resolvedThread || activeFeed.requestedThread : undefined,
    assets: activeFeed?.assets ?? [],
    interval: activeInterval,
    from,
    to,
    orbId: activeFeed?.orbId ?? fallbackOrbId,
    enabled: Boolean(activeFeed && !useReplay),
    live: live && !useReplay,
  });

  const apiBars = React.useMemo(
    () => parseMarketBarTuples(marketBarsQuery.data?.bars),
    [marketBarsQuery.data?.bars],
  );
  const bars = useReplay ? (replay?.bars ?? []) : apiBars;
  const effectiveMarks = useReplay ? (replay?.marks ?? []) : marks;

  const errorIntervals = React.useMemo(
    () => extractSupportedIntervalsFromError(marketBarsQuery.error),
    [marketBarsQuery.error],
  );
  const resolvedThread =
    marketBarsQuery.data?.thread ||
    activeFeed?.resolvedThread ||
    activeFeed?.requestedThread ||
    "venue";
  const supportedIntervals = React.useMemo(() => {
    if (marketBarsQuery.data?.intervals?.length) return marketBarsQuery.data.intervals;
    if (errorIntervals.length) return errorIntervals;
    return activeFeed?.supportedIntervals ?? [];
  }, [marketBarsQuery.data?.intervals, errorIntervals, activeFeed?.supportedIntervals]);
  const simulated = marketBarsQuery.data?.simulated ?? activeFeed?.simulated ?? false;

  const onMetaChangeRef = React.useRef(onMetaChange);
  onMetaChangeRef.current = onMetaChange;
  const intervalsKey = supportedIntervals.join(",");
  const activeFeedIdValue = activeFeed?.id ?? "";
  React.useEffect(() => {
    onMetaChangeRef.current?.({
      activeFeedId: activeFeedIdValue,
      resolvedThread,
      supportedIntervals: intervalsKey ? intervalsKey.split(",") : [],
      simulated,
      isBacktestReplay: useReplay,
    });
  }, [activeFeedIdValue, resolvedThread, intervalsKey, simulated, useReplay]);

  const pairLabel = activeFeed?.pairLabel ?? "SOL/USDC";
  // Where the bars come from, as you know it: the orb (account) by name, else the thread. The venue thread is the title.
  const sourceLabel = useReplay
    ? `Backtest · ${activeInterval}`
    : `${activeFeed?.orbName ?? resolvedThread} · ${activeInterval}`;
  const showLoading = !useReplay && marketBarsQuery.isPending && bars.length < 2;
  const showError = !useReplay && marketBarsQuery.isError && bars.length < 2;
  const showEmpty =
    !useReplay && !marketBarsQuery.isPending && !marketBarsQuery.isError && bars.length < 2;
  const rawError = showError
    ? getApiErrorMessage(marketBarsQuery.error, `${resolvedThread} serves no ${activeInterval} bars`)
    : null;
  const errorMessage = rawError ? friendlyVenueError(rawError, resolvedThread) : null;
  // A venue that is down or slow is not an interval problem: offer a retry, not other intervals.
  const venueTrouble = rawError !== null && errorMessage !== rawError && !/price history/.test(errorMessage ?? "");

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden bg-white dark:bg-[#1c202c]",
        height === "fill" ? "size-full min-h-[160px]" : "w-full",
        className,
      )}
      data-testid={testId}
    >
      {/* Sculpted folder-tab strip (always rendered so even a single feed looks like a tab) */}
      {groupedTabs.length > 0 ? (
        <div
          role="tablist"
          aria-label="Chart feeds"
          data-testid="vela-chart-tabs"
          className="flex shrink-0 items-end gap-0.5 overflow-x-auto bg-[#eef0f4] px-3 pt-1.5 select-none dark:bg-[#12151f] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {groupedTabs.map((tab) => {
            const isActive = tab.id === activeTab?.id;
            const tabRunning = isTabRunning(tab, running);
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-testid={`vela-tab-${tab.id}`}
                title={`${tab.roomKeys.join(", ")} (${tab.primaryFeed.useKind}: ${tab.primaryFeed.requestedThread} → ${tab.primaryFeed.resolvedThread})`}
                onClick={() => handleSelectTab(tab)}
                className={cn(
                  "relative flex h-8 shrink-0 cursor-pointer items-center gap-1.5 px-3.5 font-mono text-[11px] transition-[color,background-color] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]",
                  isActive
                    ? "z-10 rounded-t-[11px] bg-white font-semibold text-zinc-900 dark:bg-[#1c202c] dark:text-zinc-100"
                    : "rounded-t-[9px] bg-transparent font-medium text-zinc-500 hover:bg-black/[0.04] hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/[0.04] dark:hover:text-zinc-200",
                )}
              >
                {isActive ? <TabShoulderFillet side="left" /> : null}
                {isActive ? <TabShoulderFillet side="right" /> : null}
                {tabRunning ? (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-primary motion-safe:animate-pulse"
                    aria-label="running"
                  />
                ) : null}
                <span>{tab.label}</span>
                {tab.sublabel ? (
                  <span
                    className={cn(
                      "text-[10px] font-normal",
                      isActive
                        ? "text-zinc-500 dark:text-zinc-400"
                        : "text-zinc-400 dark:text-zinc-500",
                    )}
                  >
                    {tab.sublabel}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Chart canvas surface */}
      <div
        ref={canvasWrapRef}
        style={typeof height === "number" ? { height } : undefined}
        className={cn(
          "relative overflow-hidden bg-white dark:bg-[#1c202c]",
          height === "fill" ? "min-h-[160px] flex-1" : "w-full shrink-0",
        )}
      >
        {/* Top-left floating control pill: timeframe switcher + optional caller slot (pair lives in the tab above) */}
        <div className="pointer-events-none absolute top-2.5 left-3 z-10 flex max-w-[calc(100%-13rem)] flex-wrap items-center gap-2">
          <div className="pointer-events-auto flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg bg-background/85 px-2.5 py-1 text-[11px] backdrop-blur-md ring-1 ring-inset ring-border/60">
            <div
              className="inline-flex items-center rounded bg-muted/70 p-0.5 font-mono text-[10px]"
              role="group"
              aria-label="Chart timeframe"
            >
              {CHART_TIMEFRAMES.map((tf) => {
                const selected = activeInterval === tf;
                const isSupported =
                  supportedIntervals.length === 0 || supportedIntervals.includes(tf);
                const isRunningInterval = activeTabRunning && running?.interval === tf;
                return (
                  <button
                    key={tf}
                    type="button"
                    disabled={!isSupported}
                    onClick={() => handleSelectTimeframe(tf)}
                    data-testid={`timeframe-${tf}`}
                    title={
                      !isSupported
                        ? `${resolvedThread} does not serve ${tf} bars`
                        : isRunningInterval
                          ? `${tf} (running)`
                          : `Switch chart to ${tf}`
                    }
                    className={cn(
                      "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors",
                      !isSupported
                        ? "cursor-not-allowed text-muted-foreground/40"
                        : isRunningInterval
                          ? "cursor-pointer bg-primary/15 text-primary ring-1 ring-inset ring-primary/40"
                          : selected
                            ? "cursor-pointer bg-card text-foreground shadow-2xs"
                            : "cursor-pointer text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {isRunningInterval ? (
                      <span
                        className="size-1 rounded-full bg-primary motion-safe:animate-pulse"
                        aria-label="running interval"
                      />
                    ) : null}
                    <span>{tf}</span>
                  </button>
                );
              })}
            </div>

            {leftOverlay}
          </div>
        </div>

        {/* Top-right floating source pill + optional caller actions */}
        <div className="pointer-events-none absolute top-2.5 right-3 z-10 flex items-center gap-1.5">
          <div
            data-testid="chart-source-badge"
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-md bg-background/85 px-2 py-1 font-mono text-[10.5px] text-muted-foreground backdrop-blur-md ring-1 ring-inset ring-border/60"
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                useReplay
                  ? "bg-primary"
                  : live
                    ? "bg-emerald-500 motion-safe:animate-pulse"
                    : showError
                      ? "bg-destructive"
                      : "bg-muted-foreground/70",
              )}
            />
            <span className="text-foreground/90" title={activeFeed?.orbName ? `${activeFeed.orbName} #${activeFeed.orbId}, bars from ${resolvedThread}` : undefined}>
              {sourceLabel}
            </span>
            {simulated && !useReplay ? (
              <span className="text-[9.5px] text-muted-foreground/80">sim</span>
            ) : null}
          </div>

          {rightActions ? (
            <div className="pointer-events-auto flex items-center gap-1.5">{rightActions}</div>
          ) : null}
        </div>

        {/* Strictly ONE VelaTradingChart instance for the active feed */}
        {bars.length >= 2 ? (
          <VelaTradingChart
            bars={bars}
            timeframe={activeInterval}
            height={measuredHeight}
            levels={levels}
            vlines={vlines}
            marks={effectiveMarks}
            flush
            onLevelDrag={onLevelDrag}
            testId={chartTestId}
          />
        ) : (
          <div
            className="flex size-full flex-col items-center justify-center gap-2.5 px-6 text-center"
            data-testid="live-chart-status"
          >
            {showLoading ? (
              <div
                className="flex size-full items-end gap-3 p-4"
                role="status"
                aria-label={`Loading ${resolvedThread} ${pairLabel} (${activeInterval}) bars`}
              >
                <div className="flex h-full flex-1 items-end justify-between gap-1.5 pt-8 pb-2">
                  {[38, 52, 46, 64, 58, 72, 62, 78, 70, 84, 74, 68, 82, 90, 76, 86].map((pct, i) => (
                    <Skeleton
                      key={i}
                      className="flex-1 rounded-sm"
                      style={{ height: `${pct}%` }}
                    />
                  ))}
                </div>
                <div className="flex h-full w-14 shrink-0 flex-col justify-between py-4">
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-4/5" />
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-3/4" />
                  <Skeleton className="h-3 w-full" />
                </div>
              </div>
            ) : showError ? (
              <>
                <div className="inline-flex max-w-md items-start gap-1.5 text-center text-xs font-medium text-destructive">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                  <span>{errorMessage}</span>
                </div>
                {rawError && rawError !== errorMessage ? (
                  <div className="max-w-md text-center font-mono text-[10.5px] text-muted-foreground">{rawError}</div>
                ) : null}
                {venueTrouble ? (
                  <button
                    type="button"
                    onClick={() => void marketBarsQuery.refetch()}
                    className="cursor-pointer rounded bg-muted px-2.5 py-1 text-[11px] font-medium text-foreground ring-1 ring-inset ring-border transition-colors hover:bg-muted/70"
                  >
                    Try again
                  </button>
                ) : supportedIntervals.length > 0 ? (
                  <div className="flex flex-wrap items-center justify-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                    <span>Supported intervals:</span>
                    {supportedIntervals.map((iv) => (
                      <button
                        key={iv}
                        type="button"
                        onClick={() => handleSelectTimeframe(iv)}
                        className="cursor-pointer rounded bg-muted px-2 py-0.5 text-foreground ring-1 ring-inset ring-border transition-colors hover:bg-muted/70"
                      >
                        {iv}
                      </button>
                    ))}
                  </div>
                ) : null}
              </>
            ) : showEmpty ? (
              <>
                <div className="font-mono text-xs text-muted-foreground">
                  {activeFeed?.resolvedThread || activeFeed?.requestedThread
                    ? `${resolvedThread} has no ${activeInterval} bars for ${pairLabel}.`
                    : "No market-data thread configured for this chart."}
                </div>
                {supportedIntervals.filter((iv) => iv !== activeInterval).length > 0 ? (
                  <div className="flex flex-wrap items-center justify-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                    <span>Try interval:</span>
                    {supportedIntervals
                      .filter((iv) => iv !== activeInterval)
                      .map((iv) => (
                        <button
                          key={iv}
                          type="button"
                          onClick={() => handleSelectTimeframe(iv)}
                          className="cursor-pointer rounded bg-muted px-2 py-0.5 text-foreground ring-1 ring-inset ring-border transition-colors hover:bg-muted/70"
                        >
                          {iv}
                        </button>
                      ))}
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
