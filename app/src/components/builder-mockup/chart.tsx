import * as React from "react";
import { GripHorizontal } from "lucide-react";

import { ATR, CANDLES, DIP_INDEX, DIP_LOW, EMA50, ENTRY_INDEX, ENTRY_PRICE, SKIP_INDEX, stopPrice, targetPrice } from "./data";
import { useBuilder, useNav } from "./state";

const FROM = 74;
const BARS = CANDLES.slice(FROM);

/** The chart explains itself: a callout in plain words on each entry, stop, target and skipped signal. */
export function Chart() {
  const p = useBuilder((s) => s.params);
  const set = useBuilder((s) => s.set);
  const { go } = useNav();
  const ref = React.useRef<HTMLDivElement>(null);
  const [w, setW] = React.useState(900);
  const h = 190;
  const pad = { l: 8, r: 64, t: 18, b: 22 };
  const [dragging, setDragging] = React.useState(false);

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(e!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const stop = stopPrice(p);
  const target = targetPrice(p);
  const lo = Math.min(...BARS.map((c) => c.l), stop) - 0.3;
  const hi = Math.max(...BARS.map((c) => c.h), target) + 0.3;
  const iw = w - pad.l - pad.r;
  const ih = h - pad.t - pad.b;
  const bw = iw / BARS.length;
  const x = (i: number) => pad.l + (i - FROM) * bw + bw / 2;
  const y = (v: number) => pad.t + ((hi - v) / (hi - lo)) * ih;
  const priceAt = (py: number) => hi - ((py - pad.t) / ih) * (hi - lo);

  const limitIndex = ENTRY_INDEX + p.holdH;
  const limitX = limitIndex < FROM + BARS.length ? x(limitIndex) : null;

  const onMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    const price = priceAt(e.clientY - rect.top);
    const atr = Math.round(((DIP_LOW - price) / ATR) * 10) / 10;
    set("stopAtr", Math.min(5, Math.max(0.5, atr)));
  };

  const emaPts = BARS.map((_, k) => `${x(FROM + k)},${y(EMA50[FROM + k]!)}`).join(" ");

  return (
    <div ref={ref} className="relative h-[190px] w-full select-none" data-testid="chart">
      <svg
        width={w}
        height={h}
        className="overflow-visible"
        onPointerMove={onMove}
        onPointerUp={() => setDragging(false)}
        onPointerLeave={() => setDragging(false)}
      >
        {/* grid */}
        {[0, 1, 2, 3, 4].map((k) => {
          const v = lo + ((hi - lo) * k) / 4;
          return (
            <g key={k}>
              <line x1={pad.l} x2={w - pad.r} y1={y(v)} y2={y(v)} className="stroke-border" strokeDasharray="2 4" />
              <text x={w - pad.r + 6} y={y(v) + 3} className="fill-muted-foreground text-[10px] tabular-nums">
                {v.toFixed(2)}
              </text>
            </g>
          );
        })}

        {/* the trade's zone: entry to stop, entry to target */}
        <rect x={x(ENTRY_INDEX)} width={(limitX ?? w - pad.r) - x(ENTRY_INDEX)} y={y(target)} height={y(ENTRY_PRICE) - y(target)} className="fill-emerald-500/[0.07]" />
        <rect x={x(ENTRY_INDEX)} width={(limitX ?? w - pad.r) - x(ENTRY_INDEX)} y={y(ENTRY_PRICE)} height={y(stop) - y(ENTRY_PRICE)} className="fill-red-500/[0.07]" />

        <polyline points={emaPts} fill="none" className="stroke-sky-500/70" strokeWidth={1.5} />

        {/* candles */}
        {BARS.map((c, k) => {
          const i = FROM + k;
          const up = c.c >= c.o;
          return (
            <g key={i} className={up ? "fill-emerald-500 stroke-emerald-500" : "fill-red-500 stroke-red-500"}>
              <line x1={x(i)} x2={x(i)} y1={y(c.h)} y2={y(c.l)} strokeWidth={1} />
              <rect x={x(i) - bw * 0.32} width={bw * 0.64} y={y(Math.max(c.o, c.c))} height={Math.max(1, Math.abs(y(c.o) - y(c.c)))} rx={1} />
            </g>
          );
        })}

        {/* target */}
        <line x1={x(ENTRY_INDEX)} x2={w - pad.r} y1={y(target)} y2={y(target)} className="stroke-emerald-500" strokeWidth={1.5} strokeDasharray="6 4" />
        <text x={w - pad.r + 6} y={y(target) + 3} className="fill-emerald-500 text-[10px] font-bold tabular-nums">
          {target.toFixed(2)}
        </text>

        {/* time limit */}
        {limitX != null ? (
          <g>
            <line x1={limitX} x2={limitX} y1={pad.t} y2={h - pad.b} className="stroke-amber-500" strokeWidth={1.5} strokeDasharray="3 3" />
          </g>
        ) : null}

        {/* the stop: drag it */}
        <g className="cursor-ns-resize" onPointerDown={(e) => (e.currentTarget.setPointerCapture?.(e.pointerId), setDragging(true))} data-testid="chart-stop">
          <line x1={x(ENTRY_INDEX)} x2={w - pad.r} y1={y(stop)} y2={y(stop)} stroke="transparent" strokeWidth={14} />
          <line x1={x(ENTRY_INDEX)} x2={w - pad.r} y1={y(stop)} y2={y(stop)} className="stroke-red-500" strokeWidth={dragging ? 2.5 : 1.5} strokeDasharray="6 4" />
          <rect x={w - pad.r + 2} y={y(stop) - 9} width={58} height={18} rx={5} className="fill-red-500" />
          <text x={w - pad.r + 31} y={y(stop) + 3.5} textAnchor="middle" className="fill-white text-[10.5px] font-bold tabular-nums">
            {stop.toFixed(2)}
          </text>
        </g>

        {/* entry marker */}
        <path d={`M ${x(ENTRY_INDEX)} ${y(ENTRY_PRICE) + 6} l -6 10 h 12 z`} className="fill-primary" />
        <circle cx={x(DIP_INDEX)} cy={y(DIP_LOW)} r={3.5} className="fill-background stroke-primary" strokeWidth={2} />
        <path d={`M ${x(SKIP_INDEX)} ${y(CANDLES[SKIP_INDEX]!.l) + 8} l -5 8 h 10 z`} className="fill-muted-foreground/60" />
      </svg>

      {/* callouts, in plain words */}
      <Callout x={x(DIP_INDEX) - 250} y={y(DIP_LOW) + 10} tone="primary" onClick={() => go({ block: "dip", tab: "details", mission: undefined, source: undefined })}>
        <b>Dip:</b> RSI 32 &lt; {p.rsi}. Low ${DIP_LOW} kept
      </Callout>
      <Callout x={x(ENTRY_INDEX) - 40} y={y(CANDLES[ENTRY_INDEX]!.h) - 52} tone="primary" onClick={() => go({ mission: 41, block: undefined, source: undefined })}>
        <b>▲ Bought</b> 2.5 SOL at ${ENTRY_PRICE}: calm, full size
      </Callout>
      <Callout x={x(ENTRY_INDEX) + 8} y={y(stop) + 5} tone="red" onClick={() => go({ block: "stop", tab: "details", mission: undefined, source: undefined })}>
        <GripHorizontal className="inline size-3" /> <b>Stop</b> {p.stopAtr.toFixed(1)}× ATR: −{(((ENTRY_PRICE - stop) / ENTRY_PRICE) * 100).toFixed(1)}% if hit · drag
      </Callout>
      <Callout x={x(ENTRY_INDEX) + 8} y={y(target) - 26} tone="green" onClick={() => go({ block: "target", tab: "details", mission: undefined, source: undefined })}>
        <b>★ Target</b> {p.targetAtr}× ATR: +{(((target - ENTRY_PRICE) / ENTRY_PRICE) * 100).toFixed(1)}%
      </Callout>
      {limitX != null ? (
        <Callout x={limitX - 110} y={pad.t - 4} tone="amber" onClick={() => go({ block: "stalled", tab: "details", mission: undefined, source: undefined })}>
          <b>⏱ {p.holdH} h</b>: sells if still open
        </Callout>
      ) : (
        <Callout x={w - pad.r - 160} y={pad.t - 4} tone="amber" onClick={() => go({ block: "stalled", tab: "details", mission: undefined, source: undefined })}>
          <b>⏱ {p.holdH} h limit</b> is past the chart →
        </Callout>
      )}
      <Callout x={x(SKIP_INDEX) - 60} y={y(CANDLES[SKIP_INDEX]!.h) - 34} tone="muted" onClick={() => go({ mission: 39, block: undefined, source: undefined })}>
        <b>Skipped:</b> news −0.7, you said no-go
      </Callout>
    </div>
  );
}

const TONE = {
  primary: "border-primary/40 bg-background/95 text-foreground [&_b]:text-primary",
  red: "border-red-500/40 bg-background/95 text-foreground [&_b]:text-red-500",
  green: "border-emerald-500/40 bg-background/95 text-foreground [&_b]:text-emerald-500",
  amber: "border-amber-500/40 bg-background/95 text-foreground [&_b]:text-amber-500",
  muted: "border-border bg-background/95 text-muted-foreground",
};

function Callout({ x, y, tone, children, onClick }: { x: number; y: number; tone: keyof typeof TONE; children: React.ReactNode; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ left: Math.max(4, x), top: y }}
      className={`absolute rounded-lg border px-2 py-1 text-left text-[11px] whitespace-nowrap shadow-sm backdrop-blur transition-transform hover:-translate-y-0.5 ${TONE[tone]}`}
    >
      {children}
    </button>
  );
}
