import * as React from "react";
import type { TimelineMark } from "@luxalgo/vela";
import { TrendingUp } from "lucide-react";

import type { OrbMission } from "@/api/hooks/use-orbs";
import type { TestView } from "@/api/hooks/use-tests";

import { primaryBarInterval, primaryTradeConnection, walkStrategyTree, type BuilderMode, type StrategyDoc } from "./types";
import { VelaTradingChart, type VelaBar, type VelaPriceLevel } from "./vela-chart";

function extractReportBars(report: Record<string, unknown> | null): VelaBar[] {
  if (!report) return [];
  const raw = report.bars ?? report.candles ?? report.ohlcv;
  if (!Array.isArray(raw)) return [];
  const out: VelaBar[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const time = Number(r.time ?? r.t ?? r.open_time ?? 0);
    const open = Number(r.open ?? r.o ?? 0);
    const high = Number(r.high ?? r.h ?? open);
    const low = Number(r.low ?? r.l ?? open);
    const close = Number(r.close ?? r.c ?? open);
    const volume = r.volume !== undefined ? Number(r.volume) : r.v !== undefined ? Number(r.v) : undefined;
    if (time > 0 && Number.isFinite(open) && Number.isFinite(close)) {
      out.push({ time, open, high, low, close, ...(volume !== undefined && Number.isFinite(volume) ? { volume } : {}) });
    }
  }
  return out;
}

function extractFillMarks(report: Record<string, unknown> | null): TimelineMark[] {
  if (!report) return [];
  const fills = Array.isArray(report.fills) ? report.fills : Array.isArray(report.trades) ? report.trades : [];
  const marks: TimelineMark[] = [];
  for (let i = 0; i < fills.length; i++) {
    const f = fills[i];
    if (!f || typeof f !== "object") continue;
    const r = f as Record<string, unknown>;
    const time = Number(r.time ?? r.at ?? r.ts ?? 0);
    if (!time) continue;
    const side = String(r.side ?? "buy").toLowerCase();
    const price = r.price !== undefined ? Number(r.price) : undefined;
    const isBuy = side === "buy";
    marks.push({
      id: `fill-${i}`,
      time,
      group: "fills",
      title: `${side.toUpperCase()} fill`,
      tooltip: `${side.toUpperCase()}${price !== undefined && Number.isFinite(price) ? ` @ $${price.toFixed(2)}` : ""}`,
      glyph: { shape: isBuy ? "diamond" : "circle", color: isBuy ? "#10b981" : "#ef4444", letter: isBuy ? "B" : "S" },
      content: { text: JSON.stringify(r) },
    });
  }
  return marks;
}

function extractStrategyLevels(doc: StrategyDoc, lastClose?: number): VelaPriceLevel[] {
  const flat = walkStrategyTree(doc.tree);
  const levels: VelaPriceLevel[] = [];
  for (const p of flat) {
    if (p.node.type !== "order") continue;
    const f = p.node.fields ?? {};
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
        levels.push({ id: p.id, price, label: `${p.node.title || "Stop"} ($${price.toFixed(2)})`, color: "#ef4444", dashed: true, draggable: true });
      }
    } else if (type === "oco") {
      const sl = (f.stop_loss as Record<string, unknown> | undefined)?.trigger_price;
      const tp = (f.take_profit as Record<string, unknown> | undefined)?.trigger_price;
      const slPrice = numOf(sl) ?? (lastClose ? +(lastClose * 0.95).toFixed(2) : null);
      const tpPrice = numOf(tp) ?? (lastClose ? +(lastClose * 1.08).toFixed(2) : null);
      if (slPrice !== null) levels.push({ id: `${p.id}:sl`, price: slPrice, label: `OCO Stop ($${slPrice.toFixed(2)})`, color: "#ef4444", dashed: true, draggable: true });
      if (tpPrice !== null) levels.push({ id: `${p.id}:tp`, price: tpPrice, label: `OCO TP ($${tpPrice.toFixed(2)})`, color: "#10b981", dashed: true, draggable: false });
    } else if (type === "take_profit" || type === "take_profit_limit") {
      const price = numOf(f.trigger_price) ?? (lastClose ? +(lastClose * 1.08).toFixed(2) : null);
      if (price !== null) levels.push({ id: p.id, price, label: `${p.node.title || "Take Profit"} ($${price.toFixed(2)})`, color: "#10b981", dashed: true, draggable: false });
    }
  }
  return levels;
}

/** Real Vela candlestick chart panel for the Live Strategy Builder. */
export function LiveChart({
  doc,
  mode,
  testView,
  missions,
  onRunTest,
  onStopLevelDrag,
}: {
  doc: StrategyDoc;
  mode: BuilderMode;
  testView: TestView | null;
  missions: OrbMission[];
  onRunTest: () => void;
  onStopLevelDrag?: (blockId: string, nextPrice: number) => void;
}) {
  const trade = primaryTradeConnection(doc);
  const interval = primaryBarInterval(doc);
  const pairLabel = trade?.assets.length ? trade.assets.map((a) => a.split(":").pop()).join("/") : "Spot";
  const report = (testView?.report ?? null) as Record<string, unknown> | null;
  const bars = React.useMemo(() => extractReportBars(report), [report]);
  const marks = React.useMemo(() => extractFillMarks(report), [report]);
  const lastClose = bars.length > 0 ? bars[bars.length - 1]!.close : undefined;
  const levels = React.useMemo(() => extractStrategyLevels(doc, lastClose), [doc, lastClose]);
  const fillsCount = Array.isArray(report?.fills) ? report.fills.length : typeof report?.trades === "number" ? report.trades : 0;

  return (
    <section className="shrink-0 rounded-2xl border bg-card px-3 pt-2 pb-2" data-testid="live-chart">
      <div className="flex items-center gap-2 px-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
        <TrendingUp className="size-3.5 shrink-0" />
        <span className="shrink-0">{pairLabel}</span>
        <span className="truncate">
          · {interval} · {mode === "test" ? "Vela Studio replay chart" : mode === "live" ? "Live deployment telemetry" : "Strategy chart"}
        </span>
        <span className="ml-auto shrink-0 font-normal tracking-normal whitespace-nowrap normal-case tabular-nums">
          {testView ? `Test #${testView.id} (${testView.state})` : `${missions.length} mission${missions.length === 1 ? "" : "s"}`}
        </span>
      </div>

      {bars.length >= 2 ? (
        <div className="mt-1.5">
          <VelaTradingChart
            bars={bars}
            timeframe={interval}
            height={176}
            levels={levels}
            marks={marks}
            onLevelDrag={(levelId, nextPrice) => {
              const blockId = levelId.split(":")[0]!;
              onStopLevelDrag?.(blockId, nextPrice);
            }}
            testId="live-vela-chart"
          />
        </div>
      ) : (
        <div className="mt-1.5 flex h-[132px] items-center justify-between rounded-xl border border-dashed bg-muted/20 px-5 text-[12.5px]">
          <div>
            <div className="font-semibold text-foreground">
              {testView?.state === "queued" || testView?.state === "running"
                ? `Studio replay #${testView.id} is ${testView.state}…`
                : testView?.state === "failed"
                  ? `Test #${testView.id} failed: ${testView.reason ?? "unknown error"}`
                  : testView?.state === "done"
                    ? `Test #${testView.id} finished (${fillsCount} fill${fillsCount === 1 ? "" : "s"}; no OHLCV bar series in report).`
                    : mode === "live"
                      ? `Live deployment tracking ${missions.length} mission${missions.length === 1 ? "" : "s"} on ${trade?.thread ?? "venue"}.`
                      : "No OHLCV bars loaded yet — run a Studio test to render candlesticks in Vela."}
            </div>
            <p className="mt-0.5 text-[12px] text-muted-foreground">
              Vela WebGL2/Canvas2D candlestick chart mounts automatically with fill marks and draggable stop/TP levels once bar data arrives.
            </p>
          </div>
          {mode !== "live" ? (
            <button
              type="button"
              onClick={onRunTest}
              className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-[12px] font-semibold text-primary-foreground transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97]"
            >
              Run Studio test
            </button>
          ) : null}
        </div>
      )}
    </section>
  );
}
