/* Ported as it is from agentix-full app/src/orbs/orb-analytics.ts; only the mission shape is local. */
export interface OrbMissionLike {
  id: number;
  mission_state: string;
  realized?: number | null;
  created_at?: string | number;
  trading_pair?: string | null;
  strategy_name?: string | null;
}

export type OrbTimeframe = "24h" | "7d" | "30d" | "90d" | "all";
export type OrbMetricView = "equity" | "daily" | "drawdown";
export type HeatmapBucket = -3 | -2 | -1 | 0 | 1 | 2 | 3;

export interface GradedOrbTrade {
  id: number;
  timestamp: number;
  dateKey: string;
  realized: number;
  pair: string | null;
  strategy: string | null;
}

export interface HeatmapCell {
  weekIndex: number;
  dayOfWeek: number; // 0 = Sun .. 6 = Sat
  dateKey: string;
  label: string;
  pnl: number;
  trades: number;
  wins: number;
  losses: number;
  bucket: HeatmapBucket;
  isFuture: boolean;
}

export interface CalendarMonthTick {
  weekIndex: number;
  label: string;
}

export interface CalendarHeatmapData {
  cells: HeatmapCell[];
  weekCount: number;
  monthTicks: CalendarMonthTick[];
  activeDaysCount: number;
  totalCalendarTrades: number;
}

export interface PerformancePoint {
  key: string;
  label: string;
  fullLabel: string;
  equity: number;
  pnl: number;
  drawdown: number;
  trades: number;
  pair?: string | null;
  strategy?: string | null;
}

export interface AttributionRow {
  name: string;
  pnl: number;
  trades: number;
  wins: number;
  sharePct: number;
}

export interface ScopedPerformanceData {
  netPnl: number;
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  avgTrade: number | null;
  profitFactor: number | null;
  maxDrawdown: number;
  granularity: "intraday" | "daily";
  series: PerformancePoint[];
  attribution: AttributionRow[];
}

const DAY_MS = 86_400_000;
const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Parse a mission timestamp (unix seconds, unix ms, or ISO string) to epoch ms. */
export function parseMissionTimestamp(value: string | number | undefined): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/** Local YYYY-MM-DD key for a Date or epoch ms. */
export function toLocalDateKey(input: Date | number): string {
  const d = typeof input === "number" ? new Date(input) : input;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Format a YYYY-MM-DD key into a readable short label like "Nov 27, 2026". */
export function formatDateKeyLabel(dateKey: string, includeYear = true): string {
  const [yStr, mStr, dStr] = dateKey.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const monthName = SHORT_MONTHS[m - 1] ?? mStr;
  return includeYear ? `${monthName} ${d}, ${y}` : `${monthName} ${d}`;
}

function formatTimeLabel(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** Extract closed, numerically graded trades ordered chronologically ascending. */
export function extractGradedTrades(missions: OrbMissionLike[]): GradedOrbTrade[] {
  const out: GradedOrbTrade[] = [];
  for (const m of missions) {
    if (m.mission_state !== "closed") continue;
    if (typeof m.realized !== "number" || !Number.isFinite(m.realized)) continue;
    const timestamp = parseMissionTimestamp(m.created_at);
    out.push({
      id: m.id,
      timestamp,
      dateKey: timestamp > 0 ? toLocalDateKey(timestamp) : "",
      realized: m.realized,
      pair: m.trading_pair ?? null,
      strategy: m.strategy_name ?? null,
    });
  }
  return out.sort((a, b) => (a.timestamp !== b.timestamp ? a.timestamp - b.timestamp : a.id - b.id));
}

/** Map a day's P&L against the calendar's max absolute daily P&L into a diverging -3..+3 bucket. */
export function mapPnlToBucket(pnl: number, maxAbsPnl: number): HeatmapBucket {
  if (pnl === 0 || maxAbsPnl <= 0) return 0;
  const ratio = Math.min(1, Math.abs(pnl) / maxAbsPnl);
  const level: 1 | 2 | 3 = ratio <= 0.33 ? 1 : ratio <= 0.66 ? 2 : 3;
  return pnl > 0 ? level : (-level as HeatmapBucket);
}

/** Build a GitHub-style calendar grid of daily P&L cells for Recharts <ScatterChart>. */
export function buildCalendarHeatmap(
  gradedTrades: GradedOrbTrade[],
  opts?: { weeks?: number; now?: number },
): CalendarHeatmapData {
  const weekCount = Math.max(4, opts?.weeks ?? 26);
  const nowDate = new Date(opts?.now ?? Date.now());
  const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const todayMs = todayStart.getTime();

  // Start on the Sunday (weekCount - 1) weeks before the current week's Sunday.
  const currentSunday = new Date(todayStart);
  currentSunday.setDate(todayStart.getDate() - todayStart.getDay());
  const startSunday = new Date(currentSunday);
  startSunday.setDate(currentSunday.getDate() - (weekCount - 1) * 7);

  // Aggregate daily stats.
  const byDay = new Map<string, { pnl: number; trades: number; wins: number; losses: number }>();
  for (const t of gradedTrades) {
    if (!t.dateKey) continue;
    const prev = byDay.get(t.dateKey) ?? { pnl: 0, trades: 0, wins: 0, losses: 0 };
    prev.pnl += t.realized;
    prev.trades += 1;
    if (t.realized > 0) prev.wins += 1;
    else if (t.realized < 0) prev.losses += 1;
    byDay.set(t.dateKey, prev);
  }

  // First pass: collect raw cells & maxAbsPnl within the visible window.
  const rawCells: Array<{
    weekIndex: number;
    dayOfWeek: number;
    dateKey: string;
    label: string;
    pnl: number;
    trades: number;
    wins: number;
    losses: number;
    isFuture: boolean;
  }> = [];

  const monthTicks: CalendarMonthTick[] = [];
  let lastMonth = -1;
  let lastTickWeek = -99;
  let maxAbsPnl = 0;
  let activeDaysCount = 0;
  let totalCalendarTrades = 0;

  for (let weekIndex = 0; weekIndex < weekCount; weekIndex++) {
    for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++) {
      const cellDate = new Date(startSunday);
      cellDate.setDate(startSunday.getDate() + weekIndex * 7 + dayOfWeek);
      const isFuture = cellDate.getTime() > todayMs;
      const dateKey = toLocalDateKey(cellDate);

      // Register month tick when a new month appears (prefer top-of-week or 1st of month).
      const month = cellDate.getMonth();
      if (month !== lastMonth) {
        if (weekIndex - lastTickWeek >= 2) {
          monthTicks.push({ weekIndex, label: SHORT_MONTHS[month] ?? "" });
          lastTickWeek = weekIndex;
        }
        lastMonth = month;
      }

      const stat = !isFuture ? byDay.get(dateKey) : undefined;
      const pnl = stat?.pnl ?? 0;
      const trades = stat?.trades ?? 0;
      const wins = stat?.wins ?? 0;
      const losses = stat?.losses ?? 0;

      if (trades > 0) {
        activeDaysCount += 1;
        totalCalendarTrades += trades;
        const abs = Math.abs(pnl);
        if (abs > maxAbsPnl) maxAbsPnl = abs;
      }

      rawCells.push({
        weekIndex,
        dayOfWeek,
        dateKey,
        label: formatDateKeyLabel(dateKey, true),
        pnl,
        trades,
        wins,
        losses,
        isFuture,
      });
    }
  }

  const cells: HeatmapCell[] = rawCells.map((c) => ({
    ...c,
    bucket: c.trades > 0 ? mapPnlToBucket(c.pnl, maxAbsPnl) : 0,
  }));

  return {
    cells,
    weekCount,
    monthTicks,
    activeDaysCount,
    totalCalendarTrades,
  };
}

/** Scope graded trades either to a pinned calendar day or to a rolling timeframe. */
export function scopeGradedTrades(
  gradedTrades: GradedOrbTrade[],
  timeframe: OrbTimeframe,
  selectedDate: string | null,
  now?: number,
): GradedOrbTrade[] {
  if (selectedDate) {
    return gradedTrades.filter((t) => t.dateKey === selectedDate);
  }
  if (timeframe === "all") return gradedTrades;
  const nowMs = now ?? Date.now();
  const windowMs =
    timeframe === "24h"
      ? DAY_MS
      : timeframe === "7d"
        ? 7 * DAY_MS
        : timeframe === "30d"
          ? 30 * DAY_MS
          : 90 * DAY_MS;
  const cutoff = nowMs - windowMs;
  return gradedTrades.filter((t) => t.timestamp >= cutoff);
}

/** Compute headline KPIs, equity/daily/drawdown series, and strategy/pair attribution. */
export function computeScopedPerformance(
  scopedTrades: GradedOrbTrade[],
  opts?: { selectedDate?: string | null },
): ScopedPerformanceData {
  const trades = scopedTrades.length;
  let netPnl = 0;
  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;

  for (const t of scopedTrades) {
    netPnl += t.realized;
    if (t.realized > 0) {
      wins += 1;
      grossProfit += t.realized;
    } else if (t.realized < 0) {
      losses += 1;
      grossLoss += Math.abs(t.realized);
    }
  }

  const winRate = trades > 0 ? (wins / trades) * 100 : null;
  const avgTrade = trades > 0 ? netPnl / trades : null;
  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Number.POSITIVE_INFINITY : null;

  // Determine granularity: intraday when pinned to a single day or when all trades share one day.
  const distinctDays = new Set(scopedTrades.map((t) => t.dateKey).filter(Boolean));
  const useIntraday = Boolean(opts?.selectedDate) || distinctDays.size <= 1;

  const series: PerformancePoint[] = [];
  let runningEquity = 0;
  let peakEquity = 0;
  let maxDrawdown = 0;

  if (useIntraday) {
    scopedTrades.forEach((t, idx) => {
      runningEquity += t.realized;
      if (runningEquity > peakEquity) peakEquity = runningEquity;
      const dd = runningEquity - peakEquity;
      if (dd < maxDrawdown) maxDrawdown = dd;

      const timeStr = t.timestamp > 0 ? formatTimeLabel(t.timestamp) : `#${idx + 1}`;
      series.push({
        key: `${t.id}`,
        label: timeStr,
        fullLabel: t.dateKey ? `${formatDateKeyLabel(t.dateKey, false)} · ${timeStr}` : `Trade #${t.id}`,
        equity: runningEquity,
        pnl: t.realized,
        drawdown: dd,
        trades: 1,
        pair: t.pair,
        strategy: t.strategy,
      });
    });
  } else {
    // Group by local day, preserving chronological order.
    const dayMap = new Map<string, { pnl: number; trades: number }>();
    for (const t of scopedTrades) {
      const key = t.dateKey || "unknown";
      const prev = dayMap.get(key) ?? { pnl: 0, trades: 0 };
      prev.pnl += t.realized;
      prev.trades += 1;
      dayMap.set(key, prev);
    }

    for (const [dateKey, stat] of dayMap.entries()) {
      runningEquity += stat.pnl;
      if (runningEquity > peakEquity) peakEquity = runningEquity;
      const dd = runningEquity - peakEquity;
      if (dd < maxDrawdown) maxDrawdown = dd;

      series.push({
        key: dateKey,
        label: dateKey === "unknown" ? "—" : formatDateKeyLabel(dateKey, false),
        fullLabel: dateKey === "unknown" ? "Unknown date" : formatDateKeyLabel(dateKey, true),
        equity: runningEquity,
        pnl: stat.pnl,
        drawdown: dd,
        trades: stat.trades,
      });
    }
  }

  // Attribution by strategy (fallback to pair, fallback to "Direct").
  const attrMap = new Map<string, { pnl: number; trades: number; wins: number }>();
  for (const t of scopedTrades) {
    const label = t.strategy?.trim() || t.pair?.trim() || "Direct";
    const prev = attrMap.get(label) ?? { pnl: 0, trades: 0, wins: 0 };
    prev.pnl += t.realized;
    prev.trades += 1;
    if (t.realized > 0) prev.wins += 1;
    attrMap.set(label, prev);
  }

  const totalAbsPnl = Array.from(attrMap.values()).reduce((sum, v) => sum + Math.abs(v.pnl), 0);
  const attribution: AttributionRow[] = Array.from(attrMap.entries())
    .map(([name, stat]) => ({
      name,
      pnl: stat.pnl,
      trades: stat.trades,
      wins: stat.wins,
      sharePct:
        totalAbsPnl > 0
          ? (Math.abs(stat.pnl) / totalAbsPnl) * 100
          : trades > 0
            ? (stat.trades / trades) * 100
            : 0,
    }))
    .sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl))
    .slice(0, 5);

  return {
    netPnl,
    trades,
    wins,
    losses,
    winRate,
    avgTrade,
    profitFactor,
    maxDrawdown,
    granularity: useIntraday ? "intraday" : "daily",
    series,
    attribution,
  };
}
