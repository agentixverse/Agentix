import * as React from "react";
import type { TimelineMark } from "@luxalgo/vela";

import type { TestView } from "@/api/hooks/use-tests";
import type { MissionRow } from "@/api/hooks/use-trades";
import type { ChartFeed } from "@/charts/parse-chart-feeds";
import {
  VelaChartGroup,
  type VelaChartGroupMeta,
  type VelaChartRunning,
} from "@/components/charts/vela-chart-group";

import {
  extractSpotInput,
  primaryBarInterval,
  walkStrategyTree,
  type BuilderMode,
  type StrategyDoc,
} from "./types";
import type { VelaBar, VelaPriceLevel } from "./vela-chart";

export type LiveChartMeta = VelaChartGroupMeta;

function scaledMoney(raw: unknown): number | null {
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

export function extractReportBars(report: Record<string, unknown> | null): VelaBar[] {
  if (!report) return [];
  const raw = report.ohlcv ?? report.candles ?? (Array.isArray(report.bars) ? report.bars : null);
  if (!Array.isArray(raw)) return [];
  const out: VelaBar[] = [];
  for (const item of raw) {
    // Studio replay returns compact 6-tuples: [time, open, high, low, close, volume]
    if (Array.isArray(item) && item.length >= 5) {
      const time = Number(item[0]);
      const open = Number(item[1]);
      const high = Number(item[2]);
      const low = Number(item[3]);
      const close = Number(item[4]);
      const volume = item.length >= 6 ? Number(item[5]) : undefined;
      if (time > 0 && Number.isFinite(open) && Number.isFinite(close)) {
        out.push({
          time,
          open,
          high: Number.isFinite(high) ? high : open,
          low: Number.isFinite(low) ? low : open,
          close,
          ...(volume !== undefined && Number.isFinite(volume) ? { volume } : {}),
        });
      }
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const time = Number(r.time ?? r.t ?? r.open_time ?? 0);
    const open = Number(r.open ?? r.o ?? 0);
    const high = Number(r.high ?? r.h ?? open);
    const low = Number(r.low ?? r.l ?? open);
    const close = Number(r.close ?? r.c ?? open);
    const volume =
      r.volume !== undefined ? Number(r.volume) : r.v !== undefined ? Number(r.v) : undefined;
    if (time > 0 && Number.isFinite(open) && Number.isFinite(close)) {
      out.push({
        time,
        open,
        high,
        low,
        close,
        ...(volume !== undefined && Number.isFinite(volume) ? { volume } : {}),
      });
    }
  }
  return out;
}

export function extractFillMarks(report: Record<string, unknown> | null): TimelineMark[] {
  if (!report) return [];
  const fills = Array.isArray(report.fills)
    ? report.fills
    : Array.isArray(report.trades)
      ? report.trades
      : [];
  const marks: TimelineMark[] = [];
  for (let i = 0; i < fills.length; i++) {
    const f = fills[i];
    if (!f || typeof f !== "object") continue;
    const r = f as Record<string, unknown>;
    const time = Number(r.time ?? r.at ?? r.ts ?? 0);
    if (!time) continue;
    const side = String(r.side ?? "buy").toLowerCase();
    const price = r.price !== undefined ? Number(r.price) : undefined;
    const pnl = scaledMoney(r.pnl);
    const isBuy = side === "buy";
    const pricePart = price !== undefined && Number.isFinite(price) ? ` @ $${price.toFixed(2)}` : "";
    const pnlPart =
      pnl !== null ? ` · ${pnl >= 0 ? "+" : "-"}$${Math.abs(pnl).toFixed(2)}` : "";
    marks.push({
      id: `fill-${i}`,
      time,
      group: "fills",
      title: `${side.toUpperCase()} fill`,
      tooltip: `${side.toUpperCase()}${pricePart}${pnlPart}`,
      glyph: {
        shape: isBuy ? "diamond" : "circle",
        color: isBuy ? "#10b981" : "#ef4444",
        letter: isBuy ? "B" : "S",
      },
      content: { text: JSON.stringify(r) },
    });
  }
  return marks;
}

export function extractStrategyLevels(doc: StrategyDoc, lastClose?: number): VelaPriceLevel[] {
  const flat = walkStrategyTree(doc.tree);
  const levels: VelaPriceLevel[] = [];
  for (const p of flat) {
    if (p.node.kind !== "call" || !p.node.tool?.endsWith(".trade")) continue;
    const f = extractSpotInput(p.node);
    if (!f) continue;
    const type = String(f.type ?? "");
    const numOf = (v: unknown): number | null => {
      if (typeof v === "number" && Number.isFinite(v)) return v;
      if (typeof v === "string" && /^\d+(\.\d+)?$/.test(v)) return Number(v);
      return null;
    };
    if (type === "stop_loss" || type === "stop_loss_limit") {
      const explicit = numOf(f.trigger_price);
      const price = explicit ?? (lastClose ? +(lastClose * 0.95).toFixed(2) : null);
      if (price !== null) {
        levels.push({
          id: p.id,
          price,
          label: `${p.node.title || "Stop"} ($${price.toFixed(2)})`,
          color: "#ef4444",
          dashed: true,
          draggable: true,
        });
      }
    } else if (type === "oco") {
      const sl = (f.stop_loss as Record<string, unknown> | undefined)?.trigger_price;
      const tp = (f.take_profit as Record<string, unknown> | undefined)?.trigger_price;
      const slPrice = numOf(sl) ?? (lastClose ? +(lastClose * 0.95).toFixed(2) : null);
      const tpPrice = numOf(tp) ?? (lastClose ? +(lastClose * 1.08).toFixed(2) : null);
      if (slPrice !== null)
        levels.push({
          id: `${p.id}:sl`,
          price: slPrice,
          label: `OCO Stop ($${slPrice.toFixed(2)})`,
          color: "#ef4444",
          dashed: true,
          draggable: true,
        });
      if (tpPrice !== null)
        levels.push({
          id: `${p.id}:tp`,
          price: tpPrice,
          label: `OCO TP ($${tpPrice.toFixed(2)})`,
          color: "#10b981",
          dashed: true,
          draggable: false,
        });
    } else if (type === "take_profit" || type === "take_profit_limit") {
      const price = numOf(f.trigger_price) ?? (lastClose ? +(lastClose * 1.08).toFixed(2) : null);
      if (price !== null) {
        levels.push({
          id: p.id,
          price,
          label: `${p.node.title || "Take Profit"} ($${price.toFixed(2)})`,
          color: "#10b981",
          dashed: true,
          draggable: false,
        });
      }
    }
  }
  return levels;
}

/**
 * Thin strategy adapter over `<VelaChartGroup />`.
 * Keeps strategy-specific Studio replay extraction (`report.ohlcv`, `report.fills`) and draggable
 * stop/TP price levels while delegating all tab, timeframe, data-fetching, and Vela rendering to `VelaChartGroup`.
 */
export function LiveChart({
  doc,
  feeds,
  mode = "build",
  testView,
  activeFeedId,
  onActiveFeedChange,
  timeframeOverride,
  onSelectTimeframe,
  backtestInterval,
  running = null,
  orbId,
  overlay,
  onMetaChange,
  onStopLevelDrag,
}: {
  doc: StrategyDoc;
  feeds: readonly ChartFeed[];
  mode?: BuilderMode;
  testView: TestView | null;
  activeFeedId?: string;
  onActiveFeedChange?: (feedId: string) => void;
  timeframeOverride?: string;
  onSelectTimeframe?: (tf: string) => void;
  backtestInterval?: string;
  running?: VelaChartRunning | null;
  orbId?: number;
  missions?: MissionRow[];
  onRunTest?: () => void;
  overlay?: React.ReactNode;
  onMetaChange?: (meta: LiveChartMeta) => void;
  onStopLevelDrag?: (blockId: string, nextPrice: number) => void;
}) {
  const report = (testView?.report ?? null) as Record<string, unknown> | null;
  const reportBars = React.useMemo(() => extractReportBars(report), [report]);
  const reportMarks = React.useMemo(() => extractFillMarks(report), [report]);
  const effectiveBacktestInterval =
    (typeof report?.interval === "string" && report.interval) ||
    backtestInterval ||
    primaryBarInterval(doc);

  const lastClose = reportBars.length > 0 ? reportBars[reportBars.length - 1]!.close : undefined;
  const levels = React.useMemo(() => extractStrategyLevels(doc, lastClose), [doc, lastClose]);

  const replay = React.useMemo(
    () => ({
      active: mode === "test" && reportBars.length >= 2,
      bars: reportBars,
      marks: reportMarks,
      interval: effectiveBacktestInterval,
    }),
    [mode, reportBars, reportMarks, effectiveBacktestInterval],
  );

  return (
    <VelaChartGroup
      feeds={feeds}
      activeFeedId={activeFeedId}
      onActiveFeedChange={onActiveFeedChange}
      timeframe={timeframeOverride}
      onTimeframeChange={onSelectTimeframe}
      height="fill"
      live={mode === "live"}
      running={running}
      fallbackOrbId={orbId}
      replay={replay}
      levels={levels}
      leftOverlay={overlay}
      onMetaChange={onMetaChange}
      onLevelDrag={(levelId, nextPrice) => {
        const blockId = levelId.split(":")[0]!;
        onStopLevelDrag?.(blockId, nextPrice);
      }}
      testId="live-chart"
      chartTestId="live-vela-chart"
    />
  );
}
