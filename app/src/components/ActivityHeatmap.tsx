import { useMemo, useState } from "react";
import { Maximize2 } from "lucide-react";
import type { BacktestFill, OhlcvBar } from "../types";
import { formatPct, formatPrice, formatShortDate } from "../utils/format";

interface ActivityHeatmapProps {
  bars: OhlcvBar[];
  fills: BacktestFill[];
  pairLabel: string;
  loading?: boolean;
  onExpandReport: () => void;
  onSelectFill?: (fill: BacktestFill) => void;
}

interface HeatmapCell {
  index: number;
  startAt: number;
  endAt: number;
  returnPct: number;
  intensity: 0 | 1 | 2 | 3 | 4;
  closePrice: number;
  fills: BacktestFill[];
}

const COLS = 12;
const ROWS = 6;
const TOTAL_CELLS = COLS * ROWS;

const LEMON_BG: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: "var(--agx-lemon-0)",
  1: "var(--agx-lemon-1)",
  2: "var(--agx-lemon-2)",
  3: "var(--agx-lemon-3)",
  4: "var(--agx-lemon-4)",
};

export function ActivityHeatmap({
  bars,
  fills,
  pairLabel,
  loading = false,
  onExpandReport,
  onSelectFill,
}: ActivityHeatmapProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const cells = useMemo<HeatmapCell[]>(() => {
    if (!bars.length) {
      return Array.from({ length: TOTAL_CELLS }, (_, idx) => ({
        index: idx,
        startAt: 0,
        endAt: 0,
        returnPct: 0,
        intensity: 0 as const,
        closePrice: 0,
        fills: [],
      }));
    }

    const bucketSize = Math.max(1, bars.length / TOTAL_CELLS);
    const raw: Omit<HeatmapCell, "intensity">[] = [];

    for (let i = 0; i < TOTAL_CELLS; i++) {
      const startIdx = Math.min(bars.length - 1, Math.floor(i * bucketSize));
      const endIdx = Math.min(bars.length - 1, Math.max(startIdx, Math.floor((i + 1) * bucketSize) - 1));
      const first = bars[startIdx]!;
      const last = bars[endIdx]!;
      const retPct = first.open > 0 ? ((last.close - first.open) / first.open) * 100 : 0;
      const cellFills = fills.filter((f) => f.at >= first.at && f.at <= last.at + 3_600_000);
      raw.push({
        index: i,
        startAt: first.at,
        endAt: last.at,
        returnPct: retPct,
        closePrice: last.close,
        fills: cellFills,
      });
    }

    const magnitudes = raw.map((c) => Math.abs(c.returnPct) + c.fills.length * 2.5);
    const maxMag = Math.max(0.5, ...magnitudes);

    return raw.map((c, idx) => {
      const score = magnitudes[idx]! / maxMag;
      let intensity: 0 | 1 | 2 | 3 | 4 = 0;
      if (c.fills.length > 0 && score > 0.55) intensity = 4;
      else if (c.fills.length > 0 || score > 0.65) intensity = 3;
      else if (score > 0.38) intensity = 2;
      else if (score > 0.16) intensity = 1;
      return { ...c, intensity };
    });
  }, [bars, fills]);

  // Default spotlight cell (prefer the strongest fill cell if nothing hovered)
  const spotlightIdx = useMemo(() => {
    if (hoveredIdx !== null) return hoveredIdx;
    const withFill = cells.find((c) => c.fills.length > 0);
    if (withFill) return withFill.index;
    let best = -1;
    let bestScore = -1;
    for (const c of cells) {
      const mag = Math.abs(c.returnPct);
      if (mag > bestScore && c.startAt > 0) {
        bestScore = mag;
        best = c.index;
      }
    }
    return best >= 0 ? best : null;
  }, [hoveredIdx, cells]);

  const activeCell = spotlightIdx !== null ? cells[spotlightIdx] : null;
  const activeCol = activeCell ? activeCell.index % COLS : 0;
  const activeRow = activeCell ? Math.floor(activeCell.index / COLS) : 0;

  return (
    <div className="agx-tile relative flex flex-col justify-between rounded-[14px] p-5 min-h-[228px]">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <h3 className="text-[14px] font-medium tracking-[-0.015em] text-[var(--agx-ink)] leading-snug">
            Signal &amp; Fill Cadence
          </h3>
          <p className="text-[11.5px] text-[var(--agx-ink-3)] mt-0.5 tabular-nums">
            {bars.length > 0
              ? `${pairLabel} · ${bars.length} closed bars · ${fills.length} fill${fills.length === 1 ? "" : "s"}`
              : loading
                ? "Loading historical CoinGecko candles..."
                : "Awaiting replay tape"}
          </p>
        </div>

        <button
          type="button"
          onClick={onExpandReport}
          aria-label="Open full 5-tab backtest report"
          title="Open full backtest report"
          className="agx-pill flex h-8 w-8 items-center justify-center rounded-[9px] text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
        >
          <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.65} />
        </button>
      </div>

      {/* Lemon-Yellow Matrix Grid */}
      <div
        className="relative grid gap-[5px]"
        style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))` }}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {cells.map((cell) => {
          const isSpotlight = spotlightIdx === cell.index && cell.startAt > 0;
          const hasFill = cell.fills.length > 0;
          return (
            <button
              key={cell.index}
              type="button"
              onMouseEnter={() => setHoveredIdx(cell.index)}
              onFocus={() => setHoveredIdx(cell.index)}
              onClick={() => {
                if (hasFill && onSelectFill) {
                  onSelectFill(cell.fills[0]!);
                } else {
                  onExpandReport();
                }
              }}
              aria-label={
                cell.startAt
                  ? `${formatShortDate(cell.startAt)}: ${formatPct(cell.returnPct)}${hasFill ? `, ${cell.fills.length} fills` : ""}`
                  : "Empty bucket"
              }
              className="relative aspect-[1.28/1] w-full rounded-[3px] transition-transform duration-150 ease-out hover:scale-[1.08] focus-visible:scale-[1.08]"
              style={{
                backgroundColor: LEMON_BG[cell.intensity],
                boxShadow: isSpotlight ? "inset 0 0 0 1.25px rgba(25,23,24,0.45)" : undefined,
              }}
            >
              {hasFill && (
                <span
                  className="pointer-events-none absolute left-1/2 top-1/2 h-[4.5px] w-[4.5px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--agx-ink)]"
                  title={`${cell.fills.length} fill(s)`}
                />
              )}
            </button>
          );
        })}

        {/* Floating Reference White Pill Tooltip anchored to active cell */}
        {activeCell && activeCell.startAt > 0 && (
          <div
            className="pointer-events-none absolute z-10 whitespace-nowrap rounded-[7px] bg-white px-2.5 py-1 text-[11px] font-medium text-[var(--agx-ink)] tabular-nums"
            style={{
              left: `${Math.min(82, Math.max(18, ((activeCol + 0.5) / COLS) * 100))}%`,
              top: `${Math.max(0, (activeRow / ROWS) * 100 - 4)}%`,
              transform: "translate(-50%, -92%)",
              boxShadow: "0 2px 10px rgba(25,23,24,0.12), 0 0 0 1px rgba(25,23,24,0.06)",
            }}
          >
            <span>{formatPct(activeCell.returnPct)}</span>
            <span className="mx-1.5 text-[var(--agx-ink-3)]">·</span>
            <span className="text-[var(--agx-ink-2)]">
              {activeCell.fills.length > 0
                ? `${activeCell.fills.length} ${activeCell.fills[0]!.side}`
                : formatPrice(activeCell.closePrice)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
