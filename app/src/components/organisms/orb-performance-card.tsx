import * as React from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  usePlotArea,
} from "recharts";
import { X } from "lucide-react";

import { Tabs, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import type { OrbMissionLike } from "@/orbs/orb-metrics";
import {
  buildCalendarHeatmap,
  computeScopedPerformance,
  extractGradedTrades,
  formatDateKeyLabel,
  scopeGradedTrades,
  type AttributionRow,
  type HeatmapBucket,
  type HeatmapCell,
  type OrbMetricView,
  type OrbTimeframe,
  type PerformancePoint,
} from "@/orbs/orb-analytics";
import { cn } from "@/utils";

const TIMEFRAME_OPTIONS: Array<{ id: OrbTimeframe; label: string; title: string }> = [
  { id: "24h", label: "24h", title: "Past 24 hours" },
  { id: "7d", label: "7d", title: "Past 7 days" },
  { id: "30d", label: "30d", title: "Past 30 days" },
  { id: "90d", label: "90d", title: "Past 90 days" },
  { id: "all", label: "All", title: "All time" },
];

const METRIC_OPTIONS: Array<{ id: OrbMetricView; label: string }> = [
  { id: "equity", label: "Equity" },
  { id: "daily", label: "Daily P&L" },
  { id: "drawdown", label: "Drawdown" },
];

const DAY_LABELS = ["", "Mon", "", "Wed", "", "Fri", ""] as const;
const GAIN = "#10b981";
const LOSS = "#ef4444";

export function formatSignedUsd(value: number): string {
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatAxisUsd(value: number): string {
  if (value === 0) return "$0";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
  return `${sign}$${abs.toFixed(abs >= 10 ? 0 : 1)}`;
}

function toneClass(value: number | null | undefined): string {
  if (value == null || value === 0) return "text-foreground";
  return value > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400";
}

function heatmapFill(bucket: HeatmapBucket, trades: number): { fill: string; fillOpacity: number } {
  switch (bucket) {
    case 3:
      return { fill: "#059669", fillOpacity: 0.95 };
    case 2:
      return { fill: "#059669", fillOpacity: 0.65 };
    case 1:
      return { fill: "#059669", fillOpacity: 0.36 };
    case -1:
      return { fill: "#dc2626", fillOpacity: 0.36 };
    case -2:
      return { fill: "#dc2626", fillOpacity: 0.65 };
    case -3:
      return { fill: "#dc2626", fillOpacity: 0.95 };
    default:
      return trades > 0
        ? { fill: "var(--muted-foreground)", fillOpacity: 0.35 }
        : { fill: "var(--hm-empty)", fillOpacity: 1 };
  }
}

/** Section label in the same voice as the sidebar's "MISSIONS" heading. */
export function SectionLabel({
  children,
  meta,
  className,
}: {
  children: React.ReactNode;
  meta?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-baseline gap-2", className)}>
      <h2 className="font-mono text-[11px] font-semibold tracking-[0.12em] text-foreground uppercase">
        {children}
      </h2>
      {meta ? (
        <span className="font-mono text-[10px] text-muted-foreground/65 tabular-nums">{meta}</span>
      ) : null}
    </div>
  );
}

function PlotAreaCellSizer({
  weekCount,
  gap,
  onCellSize,
}: {
  weekCount: number;
  gap: number;
  onCellSize: (size: number) => void;
}) {
  const plotArea = usePlotArea();
  React.useEffect(() => {
    if (!plotArea || plotArea.width <= 0 || plotArea.height <= 0) return;
    const maxW = Math.floor(plotArea.width / weekCount - gap);
    const maxH = Math.floor(plotArea.height / 7 - gap);
    onCellSize(Math.max(8, Math.min(20, maxW, maxH)));
  }, [plotArea?.width, plotArea?.height, weekCount, gap, onCellSize]);
  return null;
}

function HeatmapTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: HeatmapCell }>;
}) {
  const cell = payload?.[0]?.payload;
  if (!active || !cell || cell.isFuture) return null;
  return (
    <div className="rounded-lg border border-border/70 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="font-medium text-foreground">{cell.label}</p>
      {cell.trades > 0 ? (
        <>
          <p className={cn("mt-1 font-mono text-sm font-medium tabular-nums", toneClass(cell.pnl))}>
            {formatSignedUsd(cell.pnl)}
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
            {cell.trades} {cell.trades === 1 ? "trade" : "trades"} · {cell.wins}W / {cell.losses}L
          </p>
        </>
      ) : (
        <p className="mt-0.5 text-muted-foreground">No closed trades</p>
      )}
    </div>
  );
}

function SeriesTooltip({
  active,
  payload,
  metric,
}: {
  active?: boolean;
  payload?: Array<{ payload?: PerformancePoint }>;
  metric: OrbMetricView;
}) {
  const pt = payload?.[0]?.payload;
  if (!active || !pt) return null;
  const primary = metric === "drawdown" ? pt.drawdown : metric === "daily" ? pt.pnl : pt.equity;
  return (
    <div className="min-w-[10rem] rounded-lg border border-border/70 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="font-medium text-foreground">{pt.fullLabel}</p>
      <div className="mt-1.5 space-y-1 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-muted-foreground">
            {metric === "drawdown" ? "Drawdown" : metric === "daily" ? "P&L" : "Cumulative"}
          </span>
          <span className={cn("font-medium", toneClass(primary))}>{formatSignedUsd(primary)}</span>
        </div>
        {metric === "equity" ? (
          <div className="flex items-center justify-between gap-4 text-[11px]">
            <span className="text-muted-foreground">Period</span>
            <span className="text-foreground">{formatSignedUsd(pt.pnl)}</span>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-4 text-[11px] text-muted-foreground">
          <span>{pt.strategy || pt.pair || "Trades"}</span>
          <span>
            {pt.trades} {pt.trades === 1 ? "trade" : "trades"}
          </span>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: number | null }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-medium text-muted-foreground/80">{label}</p>
      <p className={cn("mt-1.5 font-mono text-xl font-bold tracking-tight tabular-nums", toneClass(tone ?? 0))}>
        {value}
      </p>
    </div>
  );
}

export interface PerformanceRailContext {
  attribution: AttributionRow[];
  scopeLabel: string;
}

export function OrbPerformanceCard({
  missions,
  holdings,
  running,
}: {
  missions: OrbMissionLike[];
  holdings?: React.ReactNode;
  running?: (ctx: PerformanceRailContext) => React.ReactNode;
}) {
  const [timeframe, setTimeframe] = React.useState<OrbTimeframe>("30d");
  const [metric, setMetric] = React.useState<OrbMetricView>("equity");
  const [selectedDate, setSelectedDate] = React.useState<string | null>(null);
  const [cellSize, setCellSize] = React.useState<number>(15);
  const [matrixWidth, setMatrixWidth] = React.useState<number>(1060);
  const matrixWrapRef = React.useRef<HTMLDivElement | null>(null);
  const gradientId = React.useId().replace(/:/g, "");

  const gradedTrades = React.useMemo(() => extractGradedTrades(missions), [missions]);
  const hasTrades = gradedTrades.length > 0;

  React.useEffect(() => {
    const el = matrixWrapRef.current;
    if (!el) return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setMatrixWidth(w);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasTrades]);

  const weekCount = 52;
  const pitch = Math.max(240, matrixWidth - 36) / weekCount;
  const cellGap = pitch >= 16 ? 3 : 2;
  const matrixHeight = Math.max(120, Math.round(pitch * 7 + 26));

  const heatmap = React.useMemo(
    () => buildCalendarHeatmap(gradedTrades, { weeks: weekCount }),
    [gradedTrades],
  );
  const scopedTrades = React.useMemo(
    () => scopeGradedTrades(gradedTrades, timeframe, selectedDate),
    [gradedTrades, timeframe, selectedDate],
  );
  const perf = React.useMemo(
    () => computeScopedPerformance(scopedTrades, { selectedDate }),
    [scopedTrades, selectedDate],
  );

  // Fall back to "All" once if the default 30d window is empty but older trades exist.
  const autoAdjustedRef = React.useRef(false);
  React.useEffect(() => {
    if (autoAdjustedRef.current) return;
    if (hasTrades && scopedTrades.length === 0 && !selectedDate && timeframe === "30d") {
      autoAdjustedRef.current = true;
      setTimeframe("all");
    }
  }, [hasTrades, scopedTrades.length, selectedDate, timeframe]);

  const monthTickMap = React.useMemo(() => {
    const map = new Map<number, string>();
    for (const t of heatmap.monthTicks) map.set(t.weekIndex, t.label);
    return map;
  }, [heatmap.monthTicks]);
  const monthTickValues = React.useMemo(
    () => heatmap.monthTicks.map((t) => t.weekIndex),
    [heatmap.monthTicks],
  );

  const handleCellSize = React.useCallback((next: number) => {
    setCellSize((prev) => (prev === next ? prev : next));
  }, []);

  const renderHeatmapCell = React.useCallback(
    (props: unknown) => {
      const { cx, cy, payload } = props as { cx?: number; cy?: number; payload?: HeatmapCell };
      if (typeof cx !== "number" || typeof cy !== "number" || !payload || payload.isFuture) {
        return <g />;
      }
      const { fill, fillOpacity } = heatmapFill(payload.bucket, payload.trades);
      const isSelected = selectedDate === payload.dateKey;
      const dimmed = Boolean(selectedDate) && !isSelected;
      const radius = Math.max(2.5, Math.round(cellSize * 0.22));
      return (
        <rect
          x={cx - cellSize / 2}
          y={cy - cellSize / 2}
          width={cellSize}
          height={cellSize}
          rx={radius}
          ry={radius}
          fill={fill}
          fillOpacity={dimmed ? fillOpacity * 0.38 : fillOpacity}
          stroke={isSelected ? "var(--foreground)" : "none"}
          strokeWidth={isSelected ? 1.5 : 0}
          className="cursor-pointer outline-none transition-opacity duration-150"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() =>
            setSelectedDate((prev) => (prev === payload.dateKey ? null : payload.dateKey))
          }
        />
      );
    },
    [cellSize, selectedDate],
  );

  const scopeLabel = selectedDate
    ? formatDateKeyLabel(selectedDate, true)
    : (TIMEFRAME_OPTIONS.find((t) => t.id === timeframe)?.title ?? "All time");
  const equityStroke = perf.netPnl >= 0 ? GAIN : LOSS;
  const metricLabel = METRIC_OPTIONS.find((m) => m.id === metric)?.label ?? "Equity";

  const xAxisProps = {
    axisLine: false,
    tickLine: false,
    tickSize: 0,
    tickMargin: 6,
    height: 18,
    tick: { fontSize: 11 },
  } as const;

  const axisProps = {
    axisLine: false,
    tickLine: false,
    tick: { fontSize: 11 },
  } as const;

  const leftYAxisProps = {
    axisLine: false,
    tickLine: false,
    tickSize: 0,
    tickMargin: 8,
    width: 48,
    tick: { fontSize: 11, textAnchor: "start" as const, dx: -38 },
  } as const;

  return (
    <div className="flex flex-col gap-12 [--hm-empty:rgba(0,0,0,0.08)] dark:[--hm-empty:rgba(0,0,0,0.3)]">
      {/* CONTROLS + MAIN 2-COL OVERVIEW grouped tightly */}
      <div className="flex flex-col gap-7">
        {hasTrades ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs
              value={selectedDate ? "" : timeframe}
              onValueChange={(next) => {
                setSelectedDate(null);
                setTimeframe(next as OrbTimeframe);
              }}
            >
              <TabsList aria-label="Timeframe" className="w-fit">
                {TIMEFRAME_OPTIONS.map((opt) => (
                  <TabsTrigger key={opt.id} value={opt.id} title={opt.title}>
                    {opt.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>

            <Tabs
              value={metric}
              onValueChange={(next) => setMetric(next as OrbMetricView)}
            >
              <TabsList aria-label="Metric" className="w-fit">
                {METRIC_OPTIONS.map((opt) => (
                  <TabsTrigger key={opt.id} value={opt.id}>
                    {opt.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
        ) : null}

        {/* MAIN 2-COL ROW — Left: P&L + Holdings, Right: Chart (stretches with Holdings) */}
        <section aria-label="Overview" className="grid gap-8 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-12">
          <div className="flex min-w-0 flex-col gap-7">
            {hasTrades ? (
              <div>
                <div
                  className={cn(
                    "font-outfit text-[2.25rem] leading-none font-medium tracking-[-0.03em] tabular-nums sm:text-[2.5rem]",
                    perf.trades === 0 ? "text-muted-foreground" : toneClass(perf.netPnl),
                  )}
                >
                  {perf.trades > 0 ? formatSignedUsd(perf.netPnl) : "—"}
                </div>
                <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground/80">
                  <span className="tabular-nums">
                    {perf.trades} {perf.trades === 1 ? "trade" : "trades"}
                    {perf.trades > 0 ? ` · ${perf.wins}W / ${perf.losses}L` : ""}
                  </span>
                  {selectedDate ? (
                    <button
                      type="button"
                      onClick={() => setSelectedDate(null)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground transition-opacity hover:opacity-80"
                    >
                      {formatDateKeyLabel(selectedDate, false)}
                      <X className="size-3" />
                    </button>
                  ) : null}
                </p>
              </div>
            ) : null}

            {holdings}
          </div>

          <div className="flex min-w-0 flex-col">
            {!hasTrades ? (
              <div className="flex min-h-[310px] flex-1 items-center justify-center rounded-2xl bg-black/[0.03] text-center dark:bg-black/15">
                <p className="text-sm text-muted-foreground">No closed trades yet</p>
              </div>
            ) : (
              <>
                <SectionLabel className="mb-2.5">{metricLabel}</SectionLabel>
                {perf.series.length === 0 ? (
                  <div className="flex min-h-[310px] flex-1 flex-col items-center justify-center gap-2 rounded-2xl bg-black/[0.03] text-center dark:bg-black/15">
                    <p className="text-sm text-muted-foreground">No trades in this window</p>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDate(null);
                        setTimeframe("all");
                      }}
                      className="cursor-pointer text-xs font-medium text-primary hover:underline"
                    >
                      All time
                    </button>
                  </div>
                ) : (
                  <div className="min-h-[310px] w-full flex-1 [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-surface]:outline-none">
                    <ResponsiveContainer width="100%" height="100%">
                      {metric === "daily" ? (
                        <BarChart data={perf.series} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                          <CartesianGrid vertical={false} stroke="var(--border)" strokeOpacity={0.3} />
                          <XAxis dataKey="label" {...xAxisProps} minTickGap={28} />
                          <YAxis {...leftYAxisProps} tickFormatter={formatAxisUsd} />
                          <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeDasharray="3 3" strokeOpacity={0.4} />
                          <Tooltip cursor={{ fill: "var(--muted)", fillOpacity: 0.35 }} content={<SeriesTooltip metric="daily" />} />
                          <Bar dataKey="pnl" maxBarSize={28} radius={[3, 3, 3, 3]} isAnimationActive={false}>
                            {perf.series.map((entry) => (
                              <Cell key={entry.key} fill={entry.pnl >= 0 ? GAIN : LOSS} fillOpacity={0.88} />
                            ))}
                          </Bar>
                        </BarChart>
                      ) : (
                        <AreaChart data={perf.series} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                          <defs>
                            <linearGradient id={`fill-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
                              {metric === "drawdown" ? (
                                <>
                                  <stop offset="0%" stopColor={LOSS} stopOpacity={0.04} />
                                  <stop offset="100%" stopColor={LOSS} stopOpacity={0.26} />
                                </>
                              ) : (
                                <>
                                  <stop offset="0%" stopColor={equityStroke} stopOpacity={0.22} />
                                  <stop offset="100%" stopColor={equityStroke} stopOpacity={0} />
                                </>
                              )}
                            </linearGradient>
                          </defs>
                          <CartesianGrid vertical={false} stroke="var(--border)" strokeOpacity={0.3} />
                          <XAxis dataKey="label" {...xAxisProps} minTickGap={28} />
                          <YAxis
                            {...leftYAxisProps}
                            tickFormatter={formatAxisUsd}
                            domain={metric === "drawdown" ? ["auto", 0] : ["auto", "auto"]}
                          />
                          <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeDasharray="3 3" strokeOpacity={0.4} />
                          <Tooltip
                            cursor={{ stroke: "var(--muted-foreground)", strokeOpacity: 0.35 }}
                            content={<SeriesTooltip metric={metric} />}
                          />
                          <Area
                            type="monotone"
                            dataKey={metric === "drawdown" ? "drawdown" : "equity"}
                            baseValue={metric === "drawdown" ? 0 : undefined}
                            stroke={metric === "drawdown" ? LOSS : equityStroke}
                            strokeWidth={2.25}
                            fill={`url(#fill-${gradientId})`}
                            isAnimationActive={false}
                            dot={
                              perf.series.length === 1
                                ? { r: 3.5, fill: metric === "drawdown" ? LOSS : equityStroke }
                                : false
                            }
                          />
                        </AreaChart>
                      )}
                    </ResponsiveContainer>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </div>

      {/* PERFORMANCE STATS */}
      {hasTrades ? (
        <section aria-label="Performance">
          <SectionLabel>Performance</SectionLabel>
          <div className="mt-4 flex flex-wrap items-start justify-between gap-x-8 gap-y-5">
            <Stat
              label="Total trades"
              value={String(perf.trades)}
            />
            <Stat
              label="Profit factor"
              value={
                perf.profitFactor === null
                  ? "—"
                  : Number.isFinite(perf.profitFactor)
                    ? perf.profitFactor.toFixed(2)
                    : "∞"
              }
            />
            <Stat
              label="Win rate"
              value={perf.winRate !== null ? `${perf.winRate.toFixed(0)}%` : "—"}
            />
            <Stat
              label="Avg trade"
              value={perf.avgTrade !== null ? formatSignedUsd(perf.avgTrade) : "—"}
              tone={perf.avgTrade}
            />
            <Stat
              label="Max drawdown"
              value={perf.trades > 0 ? formatSignedUsd(perf.maxDrawdown) : "—"}
              tone={perf.maxDrawdown}
            />
          </div>
        </section>
      ) : null}

      {/* ACTIVITY — GitHub-style daily P&L matrix */}
      {hasTrades ? (
        <section aria-label="Activity">
          <SectionLabel className="mb-2.5">Activity</SectionLabel>

          <div
            ref={matrixWrapRef}
            style={{ height: matrixHeight }}
            className="w-full select-none [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-layer]:outline-none [&_.recharts-surface]:outline-none [&_.recharts-wrapper]:outline-none [&_svg]:outline-none [&_svg_*]:outline-none"
          >
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart accessibilityLayer={false} margin={{ top: 4, right: 4, bottom: 2, left: 0 }}>
                <PlotAreaCellSizer weekCount={heatmap.weekCount} gap={cellGap} onCellSize={handleCellSize} />
                <XAxis
                  orientation="top"
                  type="number"
                  dataKey="weekIndex"
                  domain={[-0.5, heatmap.weekCount - 0.5]}
                  ticks={monthTickValues}
                  tickFormatter={(v: number) => monthTickMap.get(v) ?? ""}
                  {...axisProps}
                  height={20}
                />
                <YAxis
                  reversed
                  type="number"
                  dataKey="dayOfWeek"
                  domain={[-0.5, 6.5]}
                  ticks={[1, 3, 5]}
                  tickFormatter={(d: number) => DAY_LABELS[d] ?? ""}
                  axisLine={false}
                  tickLine={false}
                  tickSize={0}
                  tickMargin={6}
                  tick={{ fontSize: 11, textAnchor: "start", dx: -24 }}
                  width={32}
                />
                <Tooltip cursor={false} isAnimationActive={false} content={<HeatmapTooltip />} />
                <Scatter data={heatmap.cells} isAnimationActive={false} shape={renderHeatmapCell} />
              </ScatterChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-[11px] text-muted-foreground/75">
            <span className="pl-8 tabular-nums">
              {heatmap.activeDaysCount} active {heatmap.activeDaysCount === 1 ? "day" : "days"}
            </span>
            <div className="flex items-center gap-2">
              <span>Loss</span>
              <div className="flex items-center gap-[3px]" aria-hidden="true">
                {([-3, -2, -1, 0, 1, 2, 3] as HeatmapBucket[]).map((b) => {
                  const { fill, fillOpacity } = heatmapFill(b, b === 0 ? 0 : 1);
                  return (
                    <span
                      key={b}
                      className="size-2.5 rounded-[3px]"
                      style={{ backgroundColor: fill, opacity: fillOpacity }}
                    />
                  );
                })}
              </div>
              <span>Profit</span>
            </div>
          </div>
        </section>
      ) : null}

      {/* RUNNING STRATEGIES */}
      {running ? running({ attribution: perf.attribution, scopeLabel }) : null}
    </div>
  );
}
