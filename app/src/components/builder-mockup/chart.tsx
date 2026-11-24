import * as React from "react";
import type { TimelineMark } from "@luxalgo/vela";

import { VelaTradingChart, type VelaBar, type VelaPriceLevel, type VelaTimeLine } from "@/components/strategy-builder/vela-chart";

import { ATR, CANDLES, DIP_INDEX, DIP_LOW, ENTRY_INDEX, ENTRY_PRICE, SKIP_INDEX, TICK_SIZE, stopPrice, targetPrice } from "./data";
import { useBuilder, useNav } from "./state";

const FROM = 60;
const BARS: VelaBar[] = CANDLES.slice(FROM).map((c) => ({
  time: c.t,
  open: c.o,
  high: c.h,
  low: c.l,
  close: c.c,
  volume: Math.round(800 + Math.abs(c.c - c.o) * 2400),
}));

/** Vela-powered candlestick chart for the builder mockup: draggable stop line, target/OCO levels, time limit, and timeline marks. */
export function Chart() {
  const p = useBuilder((s) => s.params);
  const set = useBuilder((s) => s.set);
  const { go } = useNav();

  const stop = stopPrice(p);
  const target = targetPrice(p);
  const stopLossPct = (((ENTRY_PRICE - stop) / ENTRY_PRICE) * 100).toFixed(1);
  const targetGainPct = (((target - ENTRY_PRICE) / ENTRY_PRICE) * 100).toFixed(1);

  const levels = React.useMemo<VelaPriceLevel[]>(
    () => [
      {
        id: "stop",
        price: stop,
        label: `${p.stopOrderType === "oco" ? "OCO Stop" : "Stop"} ${p.stopAtr.toFixed(1)}× ATR ($${stop.toFixed(2)} · −${stopLossPct}%)`,
        color: "#ef4444",
        dashed: true,
        draggable: true,
        time: CANDLES[ENTRY_INDEX]!.t,
      },
      {
        id: "target",
        price: target,
        label: `${p.stopOrderType === "oco" ? "OCO TP" : "Target"} ${p.targetAtr}× ATR ($${target.toFixed(2)} · +${targetGainPct}%)`,
        color: "#10b981",
        dashed: true,
        draggable: false,
        time: CANDLES[ENTRY_INDEX]!.t,
      },
      {
        id: "entry",
        price: ENTRY_PRICE,
        label: `Entry $${ENTRY_PRICE.toFixed(2)}`,
        color: "#d96b38",
        dashed: false,
        draggable: false,
        time: CANDLES[ENTRY_INDEX]!.t,
      },
    ],
    [p.stopOrderType, p.stopAtr, p.targetAtr, stop, target, stopLossPct, targetGainPct],
  );

  const vlines = React.useMemo<VelaTimeLine[]>(() => {
    const limitIdx = ENTRY_INDEX + p.holdH;
    const limitTime = limitIdx < CANDLES.length ? CANDLES[limitIdx]!.t : CANDLES[CANDLES.length - 1]!.t + (limitIdx - CANDLES.length + 1) * 3_600_000;
    return [{ id: "stalled", time: limitTime, label: `${p.holdH}h limit`, color: "#f59e0b" }];
  }, [p.holdH]);

  const marks = React.useMemo<TimelineMark[]>(
    () => [
      {
        id: "dip",
        time: CANDLES[DIP_INDEX]!.t,
        group: "signals",
        title: "Dip passed",
        tooltip: `Dip: RSI 32 < ${p.rsi} · low $${DIP_LOW} kept`,
        glyph: { shape: "circle", color: "#d96b38", letter: "D" },
        content: { text: `RSI14 fell to 32.4 (< ${p.rsi}). Kept low $${DIP_LOW} and ATR $${ATR}.` },
      },
      {
        id: "entry",
        time: CANDLES[ENTRY_INDEX]!.t,
        group: "fills",
        title: "Bought 2.5 SOL",
        tooltip: `Filled 2.5 SOL at $${ENTRY_PRICE} (calm, full size)`,
        glyph: { shape: "diamond", color: "#10b981", letter: "B" },
        content: { text: `Mission #41 filled 2.5 SOL at $${ENTRY_PRICE} (ATR 2.0% < ${p.calmPct}%).` },
      },
      {
        id: "skipped",
        time: CANDLES[SKIP_INDEX]!.t,
        group: "skipped",
        title: "Skipped on news",
        tooltip: "Skipped: news score −0.7 (no-go)",
        glyph: { shape: "square", color: "#f59e0b", letter: "!" },
        content: { text: "Mission #39 skipped entry after bad news check-in (score −0.7)." },
      },
    ],
    [p.rsi, p.calmPct],
  );

  const handleLevelDrag = React.useCallback(
    (levelId: string, nextPrice: number) => {
      if (levelId !== "stop") return;
      const snapped = Math.round(nextPrice / TICK_SIZE) * TICK_SIZE;
      const nextAtr = Math.round(((DIP_LOW - snapped) / ATR) * 10) / 10;
      set("stopAtr", Math.min(5, Math.max(0.5, nextAtr)));
    },
    [set],
  );

  const handleMarkClick = React.useCallback(
    (markId: string) => {
      if (markId === "dip") go({ block: "dip", tab: "details", mission: undefined, source: undefined });
      else if (markId === "entry") go({ mission: 41, block: undefined, source: undefined });
      else if (markId === "skipped") go({ mission: 39, block: undefined, source: undefined });
    },
    [go],
  );

  return (
    <div className="mt-1" data-testid="chart">
      <VelaTradingChart
        bars={BARS}
        timeframe="1h"
        height={196}
        levels={levels}
        vlines={vlines}
        marks={marks}
        showEma={50}
        onLevelDrag={handleLevelDrag}
        onMarkClick={handleMarkClick}
        testId="chart-vela"
      />
    </div>
  );
}
