import * as React from "react";
import { ChevronDown, Minus, Plus } from "lucide-react";

import { cn } from "@/utils";

import { SOURCES, type LiveState, type SourceId } from "./data";
import { useNav } from "./state";

/** A number inside a sentence, with − and +. `nodrag` keeps the canvas from panning while you click. */
export function Stepper({
  value,
  step,
  min,
  max,
  format,
  onChange,
  testId,
}: {
  value: number;
  step: number;
  min: number;
  max: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  testId?: string;
}) {
  const bump = (d: number) => onChange(Math.min(max, Math.max(min, +(value + d).toFixed(2))));
  return (
    <span
      className="nodrag nopan inline-flex items-center gap-0.5 rounded-lg border border-primary/30 bg-primary/10 px-0.5 align-middle text-primary"
      onClick={(e) => e.stopPropagation()}
      data-testid={testId}
    >
      <button
        type="button"
        aria-label="less"
        className="grid size-6 place-items-center rounded-md transition-[background-color,transform] duration-150 hover:bg-primary/20 active:scale-[0.92]"
        onClick={() => bump(-step)}
      >
        <Minus className="size-3" />
      </button>
      <span className="min-w-9 text-center font-outfit text-[13px] font-semibold tabular-nums">{format(value)}</span>
      <button
        type="button"
        aria-label="more"
        className="grid size-6 place-items-center rounded-md transition-[background-color,transform] duration-150 hover:bg-primary/20 active:scale-[0.92]"
        onClick={() => bump(step)}
      >
        <Plus className="size-3" />
      </button>
    </span>
  );
}

/** A choice inside a sentence: "RSI below [35 ▾]". */
export function InlineSelect<T extends number | string>({
  value,
  options,
  format,
  onChange,
  testId,
}: {
  value: T;
  options: T[];
  format: (v: T) => string;
  onChange: (v: T) => void;
  testId?: string;
}) {
  return (
    <span className="nodrag nopan relative inline-flex align-middle" onClick={(e) => e.stopPropagation()}>
      <select
        data-testid={testId}
        className="cursor-pointer appearance-none rounded-lg border border-primary/30 bg-primary/10 py-0.5 pr-6 pl-2 font-outfit text-[13px] font-semibold text-primary tabular-nums transition-colors duration-150 outline-none hover:bg-primary/15"
        value={String(value)}
        onChange={(e) => {
          const raw = e.target.value;
          const found = options.find((o) => String(o) === raw);
          if (found !== undefined) onChange(found);
        }}
      >
        {options.map((o) => (
          <option key={String(o)} value={String(o)}>
            {format(o)}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-1.5 size-3 -translate-y-1/2 text-primary" />
    </span>
  );
}

/** A source the block reads, as a chip you can click to open it. */
export function SourceChip({ id, className }: { id: SourceId; className?: string }) {
  const { go, search } = useNav();
  const active = search.source === id;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        go({ source: id, block: undefined, mission: undefined, tab: "reads" });
      }}
      className={cn(
        "nodrag inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 align-middle text-[11px] font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97]",
        active ? "border-sky-500/60 bg-sky-500/15 text-sky-600 dark:text-sky-300" : "border-border bg-muted/60 text-muted-foreground hover:text-foreground",
        className,
      )}
    >
      <span className="size-1.5 rounded-full bg-sky-500" />
      {SOURCES[id].label}
    </button>
  );
}

const STATE_STYLE: Record<LiveState, { label: string; cls: string; dot: string; pulse?: boolean }> = {
  idle: { label: "idle", cls: "bg-muted text-muted-foreground", dot: "bg-muted-foreground/50" },
  listening: { label: "listening", cls: "bg-sky-500/12 text-sky-600 dark:text-sky-300", dot: "bg-sky-500", pulse: true },
  waiting: { label: "waiting", cls: "bg-amber-500/12 text-amber-600 dark:text-amber-300", dot: "bg-amber-500", pulse: true },
  passed: { label: "passed", cls: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300", dot: "bg-emerald-500" },
  spent: { label: "spent", cls: "bg-violet-500/12 text-violet-600 dark:text-violet-300", dot: "bg-violet-500" },
  locked: { label: "locked", cls: "bg-zinc-500/15 text-zinc-600 dark:text-zinc-300", dot: "bg-zinc-500" },
  failed: { label: "failed", cls: "bg-red-500/12 text-red-600 dark:text-red-300", dot: "bg-red-500" },
  cant_say: { label: "can't say", cls: "bg-muted text-muted-foreground", dot: "bg-muted-foreground" },
};

export function StateBadge({ state, className }: { state: LiveState; className?: string }) {
  const s = STATE_STYLE[state];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold", s.cls, className)}>
      <span className="relative flex size-1.5">
        {s.pulse ? <span className={cn("absolute inline-flex size-full rounded-full opacity-60 motion-safe:animate-ping", s.dot)} /> : null}
        <span className={cn("relative inline-flex size-1.5 rounded-full", s.dot)} />
      </span>
      {s.label}
    </span>
  );
}

export function Sparkline({ values, className, stroke = "currentColor" }: { values: number[]; className?: string; stroke?: string }) {
  const w = 80;
  const h = 24;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - ((v - min) / (max - min || 1)) * (h - 4) - 2}`);
  const id = React.useId();
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={className} preserveAspectRatio="none">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={stroke} stopOpacity="0.25" />
          <stop offset="1" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,${h} ${pts.join(" ")} ${w},${h}`} fill={`url(#${id})`} />
      <polyline points={pts.join(" ")} fill="none" stroke={stroke} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** Health as five segments, as in the Process Engine reference. */
export function HealthBar({ share }: { share: number }) {
  const lit = Math.round(share * 5);
  const color = share > 0.6 ? "bg-emerald-500" : share > 0.3 ? "bg-amber-500" : "bg-red-500";
  return (
    <span className="inline-flex gap-0.5">
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} className={cn("h-3 w-1.5 rounded-[2px]", i < lit ? color : "bg-muted-foreground/20")} />
      ))}
    </span>
  );
}
