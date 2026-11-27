import * as React from "react";
import { useTheme } from "next-themes";
import { Vela, createTheme, type TimelineMark } from "@luxalgo/vela";
import { BinanceProvider } from "@luxalgo/vela/providers/binance";

export type VelaBar = {
  time: number; // epoch ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

export type VelaPriceLevel = {
  id: string;
  price: number;
  label: string;
  color: string;
  dashed?: boolean;
  draggable?: boolean;
  time?: number;
};

export type VelaTimeLine = {
  id: string;
  time: number;
  label: string;
  color: string;
};

const DARK_THEME = createTheme({
  colors: {
    background: "#1c202c",
    accent: "#d96b38", // Agentix terracotta --primary
  },
});

const LIGHT_THEME = createTheme({
  colors: {
    background: "#ffffff",
    accent: "#d96b38",
  },
});

/**
 * Clean React lifecycle wrapper around `@luxalgo/vela` (WebGL2/Canvas2D candlestick chart).
 * Supports both offline OHLCV `bars` (e.g. from Studio replay `report.ohlcv`) AND live
 * public market feeds via `BinanceProvider` (`liveSymbol`, e.g. `"ETHUSDT"`).
 */
export function VelaTradingChart({
  bars = [],
  liveSymbol,
  timeframe = "1h",
  height = 210,
  levels = [],
  vlines = [],
  marks = [],
  showEma,
  onLevelDrag,
  onMarkClick,
  testId = "vela-chart",
  flush = false,
  live = true,
}: {
  bars?: VelaBar[];
  liveSymbol?: string;
  timeframe?: string;
  height?: number;
  levels?: VelaPriceLevel[];
  vlines?: VelaTimeLine[];
  marks?: TimelineMark[];
  showEma?: number;
  onLevelDrag?: (levelId: string, nextPrice: number) => void;
  onMarkClick?: (markId: string) => void;
  testId?: string;
  flush?: boolean;
  live?: boolean;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const chartRef = React.useRef<Vela | null>(null);
  const readyRef = React.useRef(false);
  const ownedDrawingIdsRef = React.useRef<Map<string, string>>(new Map());
  const onLevelDragRef = React.useRef(onLevelDrag);
  const onMarkClickRef = React.useRef(onMarkClick);
  const isUpdatingDrawingsRef = React.useRef(false);

  onLevelDragRef.current = onLevelDrag;
  onMarkClickRef.current = onMarkClick;

  const { resolvedTheme } = useTheme();
  const velaTheme = resolvedTheme === "light" ? LIGHT_THEME : DARK_THEME;
  const useOffline = bars.length >= 2;
  const modeKey = useOffline ? "offline" : liveSymbol ? `live:${liveSymbol}:${live ? "1" : "0"}` : "empty";

  // 1. Mount Vela once per modeKey/height and tear down cleanly on unmount
  React.useEffect(() => {
    const el = containerRef.current;
    if (!el || modeKey === "empty") return;

    let disposed = false;
    const chart = useOffline
      ? new Vela(el, {
          data: bars,
          timeframe,
          theme: velaTheme,
          height,
          drawings: false,
        })
      : new Vela(el, {
          symbol: liveSymbol,
          timeframe,
          theme: velaTheme,
          height,
          drawings: false,
          live,
        });

    if (!useOffline && liveSymbol) {
      try {
        chart.data.registerProvider("binance", new BinanceProvider());
        void chart.setMarket({ symbol: `binance:${liveSymbol}`, timeframe });
      } catch {
        // fail-soft
      }
    }

    chartRef.current = chart;

    const offEdited = chart.on("drawing:edited", (payload: unknown) => {
      if (isUpdatingDrawingsRef.current || !onLevelDragRef.current) return;
      const rec = payload as { id?: string; drawing?: { id?: string; anchors?: { price?: number }[] }; anchors?: { price?: number }[] } | null;
      const drawingId = rec?.id ?? rec?.drawing?.id;
      if (!drawingId) return;
      for (const [logicalId, velaId] of ownedDrawingIdsRef.current.entries()) {
        if (velaId === drawingId) {
          const all = chart.drawings.all() as Array<{ id: string; anchors?: { price?: number }[] }>;
          const found = all.find((d) => d.id === drawingId);
          const price = found?.anchors?.[0]?.price ?? rec?.drawing?.anchors?.[0]?.price ?? rec?.anchors?.[0]?.price;
          if (typeof price === "number" && Number.isFinite(price)) {
            onLevelDragRef.current(logicalId, price);
          }
          break;
        }
      }
    });

    const offMark = chart.on("mark:click", (payload: unknown) => {
      const rec = payload as { id?: string; mark?: { id?: string } } | null;
      const markId = rec?.id ?? rec?.mark?.id;
      if (markId && onMarkClickRef.current) onMarkClickRef.current(markId);
    });

    void chart.ready().then(() => {
      if (disposed) return;
      readyRef.current = true;
      if (showEma && showEma > 0) {
        try {
          chart.addNativeIndicator("moving-average", { inputs: { length: showEma, type: "ema" } });
        } catch {
          // fail-soft
        }
      }
      chart.resize();
    });

    const ro = new ResizeObserver(() => {
      if (!disposed) chart.resize();
    });
    ro.observe(el);

    return () => {
      disposed = true;
      readyRef.current = false;
      ownedDrawingIdsRef.current.clear();
      ro.disconnect();
      if (typeof offEdited === "function") offEdited();
      if (typeof offMark === "function") offMark();
      chart.destroy();
      chartRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height, modeKey]);

  // 2. Update offline bars & timeframe in-place
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !readyRef.current) return;
    if (useOffline) {
      void chart.setMarket({ data: bars, timeframe });
    } else if (liveSymbol) {
      void chart.setMarket({ symbol: `binance:${liveSymbol}`, timeframe });
    }
  }, [bars, timeframe, useOffline, liveSymbol]);

  // 3. Swap theme live when Agentix light/dark mode changes
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setTheme(velaTheme);
  }, [velaTheme]);

  // 4. Sync price levels (`hline`) and time limits (`vline`)
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart || (levels.length === 0 && vlines.length === 0)) return;

    const applyDrawings = () => {
      if (!chart.drawings.supported) return;
      isUpdatingDrawingsRef.current = true;
      try {
        for (const velaId of ownedDrawingIdsRef.current.values()) {
          try {
            chart.drawings.remove(velaId);
          } catch {
            // already removed
          }
        }
        ownedDrawingIdsRef.current.clear();

        const anchorTime = bars.length > 0 ? bars[bars.length - 1]!.time : Date.now();
        for (const lvl of levels) {
          const added = chart.drawings.add("hline", {
            anchors: [{ time: lvl.time ?? anchorTime, price: lvl.price }],
            style: {
              lineColor: lvl.color,
              lineWidth: lvl.draggable ? 2 : 1.5,
              lineStyle: lvl.dashed === false ? "solid" : "dashed",
            },
            text: { value: lvl.label, size: "small", hAlign: "right", vAlign: "top" },
          });
          if (added?.id) {
            ownedDrawingIdsRef.current.set(lvl.id, added.id);
            if (!lvl.draggable) {
              try {
                chart.drawings.lock(added.id);
              } catch {
                // ignore
              }
            }
          }
        }

        const midPrice = bars.length > 0 ? bars[bars.length - 1]!.close : levels[0]?.price ?? 100;
        for (const vl of vlines) {
          const added = chart.drawings.add("vline", {
            anchors: [{ time: vl.time, price: midPrice }],
            style: { lineColor: vl.color, lineWidth: 1.5, lineStyle: "dashed" },
            text: { value: vl.label, size: "small", hAlign: "left", vAlign: "top" },
          });
          if (added?.id) {
            ownedDrawingIdsRef.current.set(`v:${vl.id}`, added.id);
            try {
              chart.drawings.lock(added.id);
            } catch {
              // ignore
            }
          }
        }
      } finally {
        isUpdatingDrawingsRef.current = false;
      }
    };

    if (readyRef.current) applyDrawings();
    else void chart.ready().then(applyDrawings);
  }, [bars, levels, vlines]);

  // 5. Sync timeline marks (entries, dips, fills, skipped signals)
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const applyMarks = () => {
      try {
        chart.marks
          .defineGroup({ id: "signals", label: "Signals" })
          .defineGroup({ id: "fills", label: "Fills" })
          .defineGroup({ id: "skipped", label: "Skipped" })
          .set(marks);
      } catch {
        // fail-soft
      }
    };
    if (readyRef.current) applyMarks();
    else void chart.ready().then(applyMarks);
  }, [marks]);

  return (
    <div
      ref={containerRef}
      style={{ height }}
      className={flush ? "relative w-full overflow-hidden" : "relative w-full overflow-hidden rounded-xl"}
      data-testid={testId}
    />
  );
}
