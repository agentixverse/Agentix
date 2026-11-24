import * as React from "react";
import { GripHorizontal } from "lucide-react";

import { ATR, CANDLES, DIP_INDEX, DIP_LOW, EMA50, ENTRY_INDEX, ENTRY_PRICE, SKIP_INDEX, TICK_SIZE, stopPrice, targetPrice } from "./data";
import { useBuilder, useNav } from "./state";

const FROM = 74;
const BARS = CANDLES.slice(FROM);

type CalloutSpec = {
  id: string;
  x: number;
  y: number;
  estW: number;
  tone: keyof typeof TONE;
  onClick: () => void;
  content: React.ReactNode;
};

/** Clamp callouts inside chart bounds and repel overlapping boxes vertically so labels stay legible. */
function layoutCallouts(items: CalloutSpec[], w: number, h: number, padR: number): CalloutSpec[] {
  const minX = 6;
  const maxX = Math.max(minX, w - padR - 8);
  const minY = 4;
  const maxY = h - 26;
  const placed: CalloutSpec[] = [];

  for (const item of items) {
    const x = Math.min(Math.max(minX, item.x), Math.max(minX, maxX - item.estW));
    let y = Math.min(maxY, Math.max(minY, item.y));
    for (let pass = 0; pass < 4; pass++) {
      let collided = false;
      for (const prev of placed) {
        const overlapX = x < prev.x + prev.estW + 6 && x + item.estW + 6 > prev.x;
        const overlapY = Math.abs(y - prev.y) < 26;
        if (overlapX && overlapY) {
          collided = true;
          y = y >= prev.y ? Math.min(maxY, prev.y + 26) : Math.max(minY, prev.y - 26);
        }
      }
      if (!collided) break;
    }
    placed.push({ ...item, x, y });
  }
  return placed;
}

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
    const rawPrice = priceAt(e.clientY - rect.top);
    const snapped = Math.round(rawPrice / TICK_SIZE) * TICK_SIZE;
    const atr = Math.round(((DIP_LOW - snapped) / ATR) * 10) / 10;
    set("stopAtr", Math.min(5, Math.max(0.5, atr)));
  };

  const emaPts = BARS.map((_, k) => `${x(FROM + k)},${y(EMA50[FROM + k]!)}`).join(" ");
  const stopLossPct = (((ENTRY_PRICE - stop) / ENTRY_PRICE) * 100).toFixed(1);
  const targetGainPct = (((target - ENTRY_PRICE) / ENTRY_PRICE) * 100).toFixed(1);

  const rawCallouts: CalloutSpec[] = [
    {
      id: "dip",
      x: x(DIP_INDEX) - 220,
      y: y(DIP_LOW) + 8,
      estW: 210,
      tone: "primary",
      onClick: () => go({ block: "dip", tab: "details", mission: undefined, source: undefined }),
      content: (
        <>
          <b>Dip:</b> RSI 32 &lt; {p.rsi}. Low ${DIP_LOW} kept
        </>
      ),
    },
    {
      id: "entry",
      x: x(ENTRY_INDEX) - 40,
      y: y(CANDLES[ENTRY_INDEX]!.h) - 46,
      estW: 235,
      tone: "primary",
      onClick: () => go({ mission: 41, block: undefined, source: undefined }),
      content: (
        <>
          <b>▲ Bought</b> 2.5 SOL at ${ENTRY_PRICE}: calm, full
        </>
      ),
    },
    {
      id: "stop",
      x: x(ENTRY_INDEX) + 8,
      y: y(stop) + 4,
      estW: 245,
      tone: "red",
      onClick: () => go({ block: "stop", tab: "details", mission: undefined, source: undefined }),
      content: (
        <>
          <GripHorizontal className="inline size-3" /> <b>{p.stopOrderType === "oco" ? "OCO Stop" : "Stop"}</b> {p.stopAtr.toFixed(1)}× ATR: −{stopLossPct}% · drag
        </>
      ),
    },
    {
      id: "target",
      x: x(ENTRY_INDEX) + 8,
      y: y(target) - 24,
      estW: 195,
      tone: "green",
      onClick: () => go({ block: "target", tab: "details", mission: undefined, source: undefined }),
      content: (
        <>
          <b>{p.stopOrderType === "oco" ? "★ OCO TP" : "★ Target"}</b> {p.targetAtr}× ATR: +{targetGainPct}%
        </>
      ),
    },
    {
      id: "limit",
      x: limitX != null ? limitX - 110 : w - pad.r - 170,
      y: pad.t - 6,
      estW: 165,
      tone: "amber",
      onClick: () => go({ block: "stalled", tab: "details", mission: undefined, source: undefined }),
      content:
        limitX != null ? (
          <>
            <b>⏱ {p.holdH} h</b>: sells if still open
          </>
        ) : (
          <>
            <b>⏱ {p.holdH} h limit</b> past chart →
          </>
        ),
    },
    {
      id: "skip",
      x: x(SKIP_INDEX) - 60,
      y: y(CANDLES[SKIP_INDEX]!.h) - 30,
      estW: 195,
      tone: "muted",
      onClick: () => go({ mission: 39, block: undefined, source: undefined }),
      content: (
        <>
          <b>Skipped:</b> news −0.7, no-go
        </>
      ),
    },
  ];

  const callouts = layoutCallouts(rawCallouts, w, h, pad.r);

  return (
    <div ref={ref} className="relative h-[190px] w-full overflow-hidden select-none" data-testid="chart">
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
        <rect x={x(ENTRY_INDEX)} width={Math.max(0, (limitX ?? w - pad.r) - x(ENTRY_INDEX))} y={y(target)} height={Math.max(0, y(ENTRY_PRICE) - y(target))} className="fill-emerald-500/[0.07]" />
        <rect x={x(ENTRY_INDEX)} width={Math.max(0, (limitX ?? w - pad.r) - x(ENTRY_INDEX))} y={y(ENTRY_PRICE)} height={Math.max(0, y(stop) - y(ENTRY_PRICE))} className="fill-red-500/[0.07]" />

        <polyline points={emaPts} fill="none" className="stroke-sky-500/70" strokeWidth={1.5} />

        {/* candles */}
        {BARS.map((c, k) => {
          const i = FROM + k;
          const up = c.c >= c.o;
          return (
            <g key={i} className={up ? "fill-emerald-500 stroke-emerald-500" : "fill-red-500 stroke-red-500"}>
              <line x1={x(i)} x2={x(i)} y1={y(c.h)} y2={y(c.l)} strokeWidth={1} />
              <rect x={x(i) - bw * 0.32} width={Math.max(1.5, bw * 0.64)} y={y(Math.max(c.o, c.c))} height={Math.max(1, Math.abs(y(c.o) - y(c.c)))} rx={1} />
            </g>
          );
        })}

        {/* target / OCO TP */}
        <line x1={x(ENTRY_INDEX)} x2={w - pad.r} y1={y(target)} y2={y(target)} className="stroke-emerald-500" strokeWidth={p.stopOrderType === "oco" ? 2 : 1.5} strokeDasharray="6 4" />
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

      {/* live drag readout badge */}
      {dragging ? (
        <div
          style={{ left: Math.min(w - pad.r - 190, x(ENTRY_INDEX) + 12), top: Math.max(6, y(stop) - 28) }}
          className="pointer-events-none absolute z-20 rounded-md border border-red-500/50 bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white tabular-nums shadow-md"
        >
          −{stopLossPct}% · {p.stopAtr.toFixed(1)}× ATR · ${stop.toFixed(2)} (tick $0.01)
        </div>
      ) : null}

      {/* clamped & repelled callouts */}
      {callouts.map((c) => (
        <Callout key={c.id} x={c.x} y={c.y} tone={c.tone} onClick={c.onClick}>
          {c.content}
        </Callout>
      ))}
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
      style={{ left: x, top: y }}
      className={`absolute rounded-lg border px-2 py-0.5 text-left text-[11px] whitespace-nowrap shadow-sm backdrop-blur transition-transform duration-150 active:scale-[0.98] [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5 ${TONE[tone]}`}
    >
      {children}
    </button>
  );
}
