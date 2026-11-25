import * as React from "react";
import type { TimelineMark } from "@luxalgo/vela";
import { TrendingUp } from "lucide-react";

import type { TestView } from "@/api/hooks/use-tests";
import type { MissionRow } from "@/api/hooks/use-trades";

import { primaryBarInterval, primaryTradeConnection, walkStrategyTree, type BuilderMode, type StrategyDoc } from "./types";
import { VelaTradingChart, type VelaBar, type VelaPriceLevel } from "./vela-chart";

function extractReportBars(report: Record<string, unknown> | null): VelaBar[] {
  if (!report) return [];
  const raw = report.ohlcv ?? report.candles ?? (Array.isArray(report.bars) ? report.bars : null);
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

/** Map a strategy asset pair (e.g. `paper:eth`/`paper:usdc` or `binance:SOL`/`binance:USDT`) to a public Binance symbol for live preview. */
function toBinancePreviewSymbol(assets: string[]): string | undefined {
  if (assets.length < 2) return "ETHUSDT";
  const base = assets[0]!.split(":").pop()?.toUpperCase().replace(/^WBTC$/, "BTC") ?? "ETH";
  const quote = assets[1]!.split(":").pop()?.toUpperCase().replace(/^USDC$/, "USDT") ?? "USDT";
  if (/^[A-Z0-9]{2,10}$/.test(base) && /^[A-Z0-9]{2,10}$/.test(quote)) {
    return `${base}${quote}`;
  }
  return "ETHUSDT";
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
  missions: MissionRow[];
  onRunTest: () => void;
  onStopLevelDrag?: (blockId: string, nextPrice: number) => void;
}) {
  const trade = primaryTradeConnection(doc);
  const interval = primaryBarInterval(doc);
  const pairLabel = trade?.assets.length ? trade.assets.map((a) => a.split(":").pop()?.toUpperCase()).join("/") : "ETH/USDC";
  const report = (testView?.report ?? null) as Record<string, unknown> | null;
  const bars = React.useMemo(() => extractReportBars(report), [report]);
  const marks = React.useMemo(() => extractFillMarks(report), [report]);
  const lastClose = bars.length > 0 ? bars[bars.length - 1]!.close : undefined;
  const levels = React.useMemo(() => extractStrategyLevels(doc, lastClose), [doc, lastClose]);
  const liveSymbol = React.useMemo(() => toBinancePreviewSymbol(trade?.assets ?? []), [trade]);

  return (
    <section className="shrink-0 rounded-2xl border bg-card px-3 pt-2 pb-2" data-testid="live-chart">
      <div className="flex items-center gap-2 px-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
        <TrendingUp className="size-3.5 shrink-0" />
        <span className="shrink-0">{pairLabel}</span>
        <span className="truncate">
          · {interval} · {bars.length >= 2 ? "Vela Studio replay" : `Vela live (${liveSymbol})`}
        </span>
        {testView?.state === "failed" ? (
          <span className="truncate font-normal tracking-normal text-red-500 normal-case">
            Test #{testView.id} failed: {testView.reason ?? "error"}
          </span>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-2 font-normal tracking-normal whitespace-nowrap normal-case tabular-nums">
          <span>{testView ? `Test #${testView.id} (${testView.state})` : `${missions.length} mission${missions.length === 1 ? "" : "s"}`}</span>
          {mode !== "live" && bars.length < 2 ? (
            <button
              type="button"
              onClick={onRunTest}
              className="rounded-md bg-primary/12 px-2 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/20 active:scale-[0.97]"
            >
              Run Studio test
            </button>
          ) : null}
        </span>
      </div>

      <div className="mt-1.5">
        <VelaTradingChart
          bars={bars}
          liveSymbol={bars.length >= 2 ? undefined : liveSymbol}
          timeframe={interval}
          height={186}
          levels={levels}
          marks={marks}
          onLevelDrag={(levelId, nextPrice) => {
            const blockId = levelId.split(":")[0]!;
            onStopLevelDrag?.(blockId, nextPrice);
          }}
          testId="live-vela-chart"
        />
      </div>
    </section>
  );
}
