import * as React from "react";
import { useTheme } from "next-themes";
import { Vela, createTheme, type TimelineMark } from "@luxalgo/vela";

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
 * Handles mount, in-place data/timeframe updates, light/dark theme sync, drawings/levels,
 * timeline marks, ResizeObserver, and strict teardown on unmount.
 */
export function VelaTradingChart({
  bars,
  timeframe = "1h",
  height = 210,
  levels = [],
  vlines = [],
  marks = [],
  showEma,
  onLevelDrag,
  onMarkClick,
  testId = "vela-chart",
}: {
  bars: VelaBar[];
  timeframe?: string;
  height?: number;
  levels?: VelaPriceLevel[];
  vlines?: VelaTimeLine[];
  marks?: TimelineMark[];
  showEma?: number;
  onLevelDrag?: (levelId: string, nextPrice: number) => void;
  onMarkClick?: (markId: string) => void;
  testId?: string;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const chartRef = React.useRef<Vela | null>(null);
  const readyRef = React.useRef(false);
  const ownedDrawingIdsRef = React.useRef<Map<string, string>>(new Map()); // logical levelId -> vela drawing id
  const onLevelDragRef = React.useRef(onLevelDrag);
  const onMarkClickRef = React.useRef(onMarkClick);
  const isUpdatingDrawingsRef = React.useRef(false);

  onLevelDragRef.current = onLevelDrag;
  onMarkClickRef.current = onMarkClick;

  const { resolvedTheme } = useTheme();
  const velaTheme = resolvedTheme === "light" ? LIGHT_THEME : DARK_THEME;
  const hasBars = bars.length > 0;

  // 1. Mount Vela once bars are available and tear down cleanly on unmount
  React.useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasBars) return;

    let disposed = false;
    const chart = new Vela(el, {
      data: bars,
      timeframe,
      theme: velaTheme,
      height,
      drawings: false, // hide Vela's standalone toolbar; programmatic drawings + drag still work
    });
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
          // fail-soft if indicator not registered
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
    // Mount once per container/height once bars arrive; data, theme, and overlays update in-place below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height, hasBars]);

  // 2. Update bars & timeframe in-place
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !readyRef.current || bars.length === 0) return;
    void chart.setMarket({ data: bars, timeframe });
  }, [bars, timeframe]);

  // 3. Swap theme live when Agentix light/dark mode changes
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setTheme(velaTheme);
  }, [velaTheme]);

  // 4. Sync price levels (`hline`) and time limits (`vline`)
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;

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

        const anchorTime = bars[bars.length - 1]!.time;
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

        const midPrice = bars[bars.length - 1]!.close;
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
      className="relative w-full overflow-hidden rounded-xl"
      data-testid={testId}
    />
  );
}
