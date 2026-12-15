import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, usePlotArea } from "recharts";
import { X } from "lucide-react";
import {
  buildCalendarHeatmap,
  computeScopedPerformance,
  extractGradedTrades,
  formatDateKeyLabel,
  scopeGradedTrades,
  type HeatmapBucket,
  type HeatmapCell,
  type OrbMetricView,
  type OrbMissionLike,
  type OrbTimeframe,
  type PerformancePoint,
} from "../lib/orbAnalytics";
import { Segmented } from "./ui";

/**
 * An orb's performance, ported from agentix-full's orb-performance-card in this app's look: what its closed
 * missions made or lost over a window (equity, daily P&L, drawdown), the headline stats, and a year of days.
 * Each closed mission is one graded trade; its result comes from the books (GET /api/orbs/:id/missions).
 */

const TIMEFRAMES: OrbTimeframe[] = ["24h", "7d", "30d", "90d", "all"];
const TIMEFRAME_LABEL: Record<OrbTimeframe, string> = { "24h": "24h", "7d": "7d", "30d": "30d", "90d": "90d", all: "All" };
const TIMEFRAME_TITLE: Record<OrbTimeframe, string> = { "24h": "Past 24 hours", "7d": "Past 7 days", "30d": "Past 30 days", "90d": "Past 90 days", all: "All time" };
const METRICS: OrbMetricView[] = ["equity", "daily", "drawdown"];
const METRIC_LABEL: Record<OrbMetricView, string> = { equity: "Equity", daily: "Daily P&L", drawdown: "Drawdown" };
const DAY_LABELS = ["", "Mon", "", "Wed", "", "Fri", ""] as const;
const GAIN = "#1d7a58"; // --agx-positive; SVG gradients need the value itself
const LOSS = "#bc362f"; // --agx-negative

export function formatSignedUsd(value: number): string {
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatAxisUsd(value: number): string {
  if (value === 0) return "$0";
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
  return `${sign}$${abs.toFixed(abs >= 10 ? 0 : 1)}`;
}

const tone = (v: number | null | undefined) => (v == null || v === 0 ? "text-[var(--agx-ink)]" : v > 0 ? "text-[var(--agx-positive)]" : "text-[var(--agx-negative)]");

function heatmapFill(bucket: HeatmapBucket, trades: number): { fill: string; fillOpacity: number } {
  if (bucket > 0) return { fill: GAIN, fillOpacity: [0, 0.36, 0.65, 0.95][bucket]! };
  if (bucket < 0) return { fill: LOSS, fillOpacity: [0, 0.36, 0.65, 0.95][-bucket]! };
  return trades > 0 ? { fill: "var(--agx-ink-3)", fillOpacity: 0.35 } : { fill: "rgba(0,0,0,0.07)", fillOpacity: 1 };
}

const Label = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => <h2 className={`text-[12px] font-medium text-[var(--agx-ink-3)] ${className}`}>{children}</h2>;

function PlotAreaCellSizer({ weekCount, gap, onCellSize }: { weekCount: number; gap: number; onCellSize: (n: number) => void }) {
  const plot = usePlotArea();
  useEffect(() => {
    if (!plot || plot.width <= 0 || plot.height <= 0) return;
    onCellSize(Math.max(8, Math.min(20, Math.floor(plot.width / weekCount - gap), Math.floor(plot.height / 7 - gap))));
  }, [plot?.width, plot?.height, weekCount, gap, onCellSize]);
  return null;
}

const tipBox = "rounded-[10px] bg-white px-3 py-2 text-[12px] text-[var(--agx-ink)] shadow-[0_6px_24px_rgba(0,0,0,0.12)] ring-1 ring-black/5";

function HeatmapTip({ active, payload }: { active?: boolean; payload?: Array<{ payload?: HeatmapCell }> }) {
  const c = payload?.[0]?.payload;
  if (!active || !c || c.isFuture) return null;
  return (
    <div className={tipBox}>
      <p className="font-medium">{c.label}</p>
      {c.trades > 0 ? (
        <>
          <p className={`mt-1 text-[13px] tabular-nums ${tone(c.pnl)}`}>{formatSignedUsd(c.pnl)}</p>
          <p className="mt-0.5 text-[11px] tabular-nums text-[var(--agx-ink-3)]">
            {c.trades} {c.trades === 1 ? "trade" : "trades"} · {c.wins}W / {c.losses}L
          </p>
        </>
      ) : (
        <p className="mt-0.5 text-[var(--agx-ink-3)]">No closed trades</p>
      )}
    </div>
  );
}

function SeriesTip({ active, payload, metric }: { active?: boolean; payload?: Array<{ payload?: PerformancePoint }>; metric: OrbMetricView }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  const v = metric === "drawdown" ? p.drawdown : metric === "daily" ? p.pnl : p.equity;
  return (
    <div className={`${tipBox} min-w-[10rem]`}>
      <p className="font-medium">{p.fullLabel}</p>
      <div className="mt-1.5 space-y-1 tabular-nums">
        <div className="flex justify-between gap-4">
          <span className="text-[var(--agx-ink-3)]">{metric === "drawdown" ? "Drawdown" : metric === "daily" ? "P&L" : "Total"}</span>
          <span className={tone(v)}>{formatSignedUsd(v)}</span>
        </div>
        {metric === "equity" && (
          <div className="flex justify-between gap-4 text-[11px]">
            <span className="text-[var(--agx-ink-3)]">That day</span>
            <span>{formatSignedUsd(p.pnl)}</span>
          </div>
        )}
        <div className="flex justify-between gap-4 text-[11px] text-[var(--agx-ink-3)]">
          <span>{p.strategy || p.pair || "Trades"}</span>
          <span>
            {p.trades} {p.trades === 1 ? "trade" : "trades"}
          </span>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, t }: { label: string; value: string; t?: number | null }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-[var(--agx-ink-3)]">{label}</p>
      <p className={`mt-1 text-[22px] font-light tracking-[-0.02em] tabular-nums ${tone(t ?? 0)}`}>{value}</p>
    </div>
  );
}

export function OrbPerformance({ missions, holdings }: { missions: OrbMissionLike[]; holdings: React.ReactNode }) {
  const [timeframe, setTimeframe] = useState<OrbTimeframe>("30d");
  const [metric, setMetric] = useState<OrbMetricView>("equity");
  const [day, setDay] = useState<string | null>(null);
  const [cellSize, setCellSize] = useState(15);
  const [matrixWidth, setMatrixWidth] = useState(1060);
  const matrixRef = useRef<HTMLDivElement | null>(null);
  const gid = useId().replace(/:/g, "");

  const graded = useMemo(() => extractGradedTrades(missions as never), [missions]);
  const has = graded.length > 0;

  useEffect(() => {
    const el = matrixRef.current;
    if (!el) return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setMatrixWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [has]);

  const weekCount = 52;
  const pitch = Math.max(240, matrixWidth - 36) / weekCount;
  const cellGap = pitch >= 16 ? 3 : 2;
  const matrixHeight = Math.max(120, Math.round(pitch * 7 + 26));

  const heatmap = useMemo(() => buildCalendarHeatmap(graded, { weeks: weekCount }), [graded]);
  const scoped = useMemo(() => scopeGradedTrades(graded, timeframe, day), [graded, timeframe, day]);
  const perf = useMemo(() => computeScopedPerformance(scoped, { selectedDate: day }), [scoped, day]);

  // the default 30 days are empty but older trades exist: show all time, once
  const adjusted = useRef(false);
  useEffect(() => {
    if (adjusted.current) return;
    if (has && scoped.length === 0 && !day && timeframe === "30d") {
      adjusted.current = true;
      setTimeframe("all");
    }
  }, [has, scoped.length, day, timeframe]);

  const monthTicks = useMemo(() => new Map(heatmap.monthTicks.map((t) => [t.weekIndex, t.label])), [heatmap.monthTicks]);
  const onCellSize = useCallback((n: number) => setCellSize((p) => (p === n ? p : n)), []);

  const renderCell = useCallback(
    (props: unknown) => {
      const { cx, cy, payload } = props as { cx?: number; cy?: number; payload?: HeatmapCell };
      if (typeof cx !== "number" || typeof cy !== "number" || !payload || payload.isFuture) return <g />;
      const { fill, fillOpacity } = heatmapFill(payload.bucket, payload.trades);
      const picked = day === payload.dateKey;
      const r = Math.max(2.5, Math.round(cellSize * 0.22));
      return (
        <rect
          x={cx - cellSize / 2}
          y={cy - cellSize / 2}
          width={cellSize}
          height={cellSize}
          rx={r}
          ry={r}
          fill={fill}
          fillOpacity={day && !picked ? fillOpacity * 0.38 : fillOpacity}
          stroke={picked ? "var(--agx-ink)" : "none"}
          strokeWidth={picked ? 1.5 : 0}
          className="cursor-pointer outline-none transition-opacity duration-150"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setDay((p) => (p === payload.dateKey ? null : payload.dateKey))}
        />
      );
    },
    [cellSize, day],
  );

  const stroke = perf.netPnl >= 0 ? GAIN : LOSS;
  const xAxis = { axisLine: false, tickLine: false, tickSize: 0, tickMargin: 6, height: 18, tick: { fontSize: 11 } } as const;
  const yAxis = { axisLine: false, tickLine: false, tickSize: 0, tickMargin: 8, width: 48, tick: { fontSize: 11, textAnchor: "start" as const, dx: -38 } } as const;
  const chartText = "[&_.recharts-cartesian-axis-tick_text]:fill-[var(--agx-ink-3)] [&_.recharts-surface]:outline-none";

  return (
    <div className="flex flex-col gap-12">
      <div className="flex flex-col gap-7">
        {has && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Segmented
              value={day ? ("" as OrbTimeframe) : timeframe}
              options={TIMEFRAMES}
              labels={TIMEFRAME_LABEL}
              onChange={(t) => {
                setDay(null);
                setTimeframe(t);
              }}
            />
            <Segmented value={metric} options={METRICS} labels={METRIC_LABEL} onChange={setMetric} />
          </div>
        )}

        <section aria-label="Overview" className="grid gap-8 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-12">
          <div className="flex min-w-0 flex-col gap-7">
            {has && (
              <div>
                <p className={`text-[38px] font-light leading-none tracking-[-0.03em] tabular-nums ${perf.trades === 0 ? "text-[var(--agx-ink-3)]" : tone(perf.netPnl)}`}>
                  {perf.trades > 0 ? formatSignedUsd(perf.netPnl) : "—"}
                </p>
                <p className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--agx-ink-3)]">
                  <span className="tabular-nums">
                    {perf.trades} {perf.trades === 1 ? "trade" : "trades"}
                    {perf.trades > 0 ? ` · ${perf.wins}W / ${perf.losses}L` : ""} · {day ? formatDateKeyLabel(day, true) : TIMEFRAME_TITLE[timeframe].toLowerCase()}
                  </span>
                  {day && (
                    <button type="button" onClick={() => setDay(null)} className="inline-flex items-center gap-1 rounded-[7px] bg-black/[0.05] px-1.5 py-0.5 text-[11.5px] text-[var(--agx-ink)] hover:bg-black/[0.08]">
                      {formatDateKeyLabel(day, false)} <X className="h-3 w-3" />
                    </button>
                  )}
                </p>
              </div>
            )}
            {holdings}
          </div>

          <div className="flex min-w-0 flex-col">
            {!has ? (
              <div className="flex min-h-[260px] flex-1 flex-col items-center justify-center rounded-[16px] bg-black/[0.03] px-6 text-center">
                <p className="text-[13.5px] text-[var(--agx-ink)]">No closed trades yet</p>
                <p className="mt-1 max-w-[42ch] text-[12.5px] text-[var(--agx-ink-3)]">Each mission that buys and then sells shows up here with what it made or lost.</p>
              </div>
            ) : (
              <>
                <Label className="mb-2.5">{METRIC_LABEL[metric]}</Label>
                {perf.series.length === 0 ? (
                  <div className="flex min-h-[310px] flex-1 flex-col items-center justify-center gap-2 rounded-[16px] bg-black/[0.03] text-center">
                    <p className="text-[13px] text-[var(--agx-ink-3)]">No trades in this window</p>
                    <button
                      type="button"
                      onClick={() => {
                        setDay(null);
                        setTimeframe("all");
                      }}
                      className="rounded-[7px] px-1.5 py-0.5 text-[12.5px] text-[var(--agx-ink)] hover:bg-black/[0.045]"
                    >
                      Show all time
                    </button>
                  </div>
                ) : (
                  <div className={`min-h-[310px] w-full flex-1 ${chartText}`}>
                    <ResponsiveContainer width="100%" height="100%">
                      {metric === "daily" ? (
                        <BarChart data={perf.series} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                          <CartesianGrid vertical={false} stroke="rgba(0,0,0,0.07)" />
                          <XAxis dataKey="label" {...xAxis} minTickGap={28} />
                          <YAxis {...yAxis} tickFormatter={formatAxisUsd} />
                          <ReferenceLine y={0} stroke="var(--agx-ink-3)" strokeDasharray="3 3" strokeOpacity={0.5} />
                          <Tooltip cursor={{ fill: "rgba(0,0,0,0.04)" }} content={<SeriesTip metric="daily" />} />
                          <Bar dataKey="pnl" maxBarSize={28} radius={[3, 3, 3, 3]} isAnimationActive={false}>
                            {perf.series.map((p) => (
                              <Cell key={p.key} fill={p.pnl >= 0 ? GAIN : LOSS} fillOpacity={0.88} />
                            ))}
                          </Bar>
                        </BarChart>
                      ) : (
                        <AreaChart data={perf.series} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                          <defs>
                            <linearGradient id={`fill-${gid}`} x1="0" y1="0" x2="0" y2="1">
                              {metric === "drawdown" ? (
                                <>
                                  <stop offset="0%" stopColor={LOSS} stopOpacity={0.04} />
                                  <stop offset="100%" stopColor={LOSS} stopOpacity={0.22} />
                                </>
                              ) : (
                                <>
                                  <stop offset="0%" stopColor={stroke} stopOpacity={0.18} />
                                  <stop offset="100%" stopColor={stroke} stopOpacity={0} />
                                </>
                              )}
                            </linearGradient>
                          </defs>
                          <CartesianGrid vertical={false} stroke="rgba(0,0,0,0.07)" />
                          <XAxis dataKey="label" {...xAxis} minTickGap={28} />
                          <YAxis {...yAxis} tickFormatter={formatAxisUsd} domain={metric === "drawdown" ? ["auto", 0] : ["auto", "auto"]} />
                          <ReferenceLine y={0} stroke="var(--agx-ink-3)" strokeDasharray="3 3" strokeOpacity={0.5} />
                          <Tooltip cursor={{ stroke: "var(--agx-ink-3)", strokeOpacity: 0.4 }} content={<SeriesTip metric={metric} />} />
                          <Area
                            type="monotone"
                            dataKey={metric === "drawdown" ? "drawdown" : "equity"}
                            baseValue={metric === "drawdown" ? 0 : undefined}
                            stroke={metric === "drawdown" ? LOSS : stroke}
                            strokeWidth={2}
                            fill={`url(#fill-${gid})`}
                            isAnimationActive={false}
                            dot={perf.series.length === 1 ? { r: 3.5, fill: metric === "drawdown" ? LOSS : stroke } : false}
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

      {has && (
        <section aria-label="Performance">
          <Label>Performance</Label>
          <div className="mt-3 flex flex-wrap items-start justify-between gap-x-8 gap-y-5">
            <Stat label="Trades" value={String(perf.trades)} />
            <Stat label="Profit factor" value={perf.profitFactor === null ? "—" : Number.isFinite(perf.profitFactor) ? perf.profitFactor.toFixed(2) : "∞"} />
            <Stat label="Win rate" value={perf.winRate !== null ? `${perf.winRate.toFixed(0)}%` : "—"} />
            <Stat label="Average trade" value={perf.avgTrade !== null ? formatSignedUsd(perf.avgTrade) : "—"} t={perf.avgTrade} />
            <Stat label="Worst drop" value={perf.trades > 0 ? formatSignedUsd(perf.maxDrawdown) : "—"} t={perf.maxDrawdown} />
          </div>
        </section>
      )}

      {has && (
        <section aria-label="Activity">
          <Label className="mb-2.5">Activity</Label>
          <div ref={matrixRef} style={{ height: matrixHeight }} className={`w-full select-none ${chartText} [&_svg]:outline-none [&_svg_*]:outline-none`}>
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart accessibilityLayer={false} margin={{ top: 4, right: 4, bottom: 2, left: 0 }}>
                <PlotAreaCellSizer weekCount={heatmap.weekCount} gap={cellGap} onCellSize={onCellSize} />
                <XAxis
                  orientation="top"
                  type="number"
                  dataKey="weekIndex"
                  domain={[-0.5, heatmap.weekCount - 0.5]}
                  ticks={heatmap.monthTicks.map((t) => t.weekIndex)}
                  tickFormatter={(v: number) => monthTicks.get(v) ?? ""}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11 }}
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
                <Tooltip cursor={false} isAnimationActive={false} content={<HeatmapTip />} />
                <Scatter data={heatmap.cells} isAnimationActive={false} shape={renderCell} />
              </ScatterChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-[11.5px] text-[var(--agx-ink-3)]">
            <span className="pl-8 tabular-nums">
              {heatmap.activeDaysCount} active {heatmap.activeDaysCount === 1 ? "day" : "days"}
            </span>
            <div className="flex items-center gap-2">
              <span>Loss</span>
              <div className="flex items-center gap-[3px]" aria-hidden="true">
                {([-3, -2, -1, 0, 1, 2, 3] as HeatmapBucket[]).map((b) => {
                  const { fill, fillOpacity } = heatmapFill(b, 0);
                  return <span key={b} className="h-2.5 w-2.5 rounded-[3px]" style={{ backgroundColor: fill, opacity: fillOpacity }} />;
                })}
              </div>
              <span>Profit</span>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
