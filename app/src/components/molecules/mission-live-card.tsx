import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown, Clock, Radio } from "lucide-react";

import type { TradeDetail } from "@/api/types";
import { cn } from "@/utils";
import { formatPairDisplay, type AssetDisplayOptions } from "@/utils/asset-display";

export type MissionPipelineStep = {
  id: string;
  title: string;
  state: "done" | "watching" | "upcoming";
  rule?: string | null;
};

type HeartbeatFields = {
  strategy_name?: string | null;
  pair?: string | null;
  interval?: string | null;
  last_checked_at?: number | null;
  next_check_at?: number | null;
  waiting_on?: { id: string; title: string; status: string; rule?: string | null } | null;
  steps?: MissionPipelineStep[];
};

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

function formatStepLabel(raw: string): string {
  const clean = raw.replace(/[-_]+/g, " ").trim();
  if (!clean) return "Step";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function formatCountdown(targetMs: number, nowMs: number): string {
  const totalSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, "0")}m`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, "0")}s`;
  return `${secs}s`;
}

function formatLastChecked(ts: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (sec < 45) return "Checked just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `Last checked ${min}m ago`;
  const hr = Math.floor(min / 60);
  return `Last checked ${hr}h ago`;
}

function buildHeadline(
  missionState: string,
  pair: string | null,
  waitingTitle: string | null,
  interval: string | null,
  hasChecked: boolean,
): string {
  const pairLabel = pair ? pair.replace("/", " / ") : "the market";
  if (missionState === "live" || missionState === "closing") {
    return `Managing your ${pairLabel} position`;
  }
  if (!hasChecked && interval) {
    return `Waiting for the next ${interval} candle on ${pairLabel}`;
  }
  if (waitingTitle) {
    const lower = waitingTitle.toLowerCase();
    const article = /^[aeiou]/.test(lower) ? "an" : "a";
    return `Watching ${pairLabel} for ${article} ${lower}`;
  }
  return `Watching ${pairLabel} for an entry`;
}

export function MissionLiveCard({
  trade,
  assetDisplay,
}: {
  trade: TradeDetail;
  assetDisplay?: AssetDisplayOptions;
}) {
  const hb = trade as unknown as HeartbeatFields;
  const [now, setNow] = React.useState(() => Date.now());
  const [showRule, setShowRule] = React.useState(false);

  // Tick smoothly every second for the tabular-nums countdown
  React.useEffect(() => {
    if (!hb.next_check_at) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hb.next_check_at]);

  const rawPair = trade.assets?.length ? trade.assets : (trade.trading_pair || hb.pair || null);
  const pair = formatPairDisplay(rawPair, assetDisplay) || null;
  const strategyName = hb.strategy_name || trade.folder_name || null;
  const interval = hb.interval || null;
  const waiting = hb.waiting_on ?? null;
  const hasChecked = typeof hb.last_checked_at === "number" && hb.last_checked_at > 0;
  const isPositionLive = trade.mission_state === "live" || trade.mission_state === "closing";

  const steps: MissionPipelineStep[] =
    hb.steps && hb.steps.length > 0
      ? hb.steps
      : [
          {
            id: waiting?.id ?? "entry",
            title: waiting?.title ?? "Entry signal",
            state: "watching",
            rule: waiting?.rule ?? null,
          },
          { id: "enter", title: "Enter trade", state: "upcoming" },
        ];

  const activeRule = waiting?.rule ?? steps.find((s) => s.state === "watching")?.rule ?? null;
  const headline = buildHeadline(trade.mission_state, pair, waiting?.title ?? null, interval, hasChecked);

  return (
    <div className="flex gap-3" data-testid="mission-live-card">
      {/* Engine Avatar */}
      <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/12 text-emerald-600 ring-1 ring-emerald-500/20 dark:text-emerald-400">
        <Radio className="size-4" strokeWidth={1.75} />
      </div>

      {/* Tactile Live Update Card */}
      <div className="w-full max-w-[540px] rounded-2xl border border-border/80 bg-card/95 p-5 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_12px_32px_-12px_rgba(0,0,0,0.28)]">
        {/* Top row: Conversational headline + strategy anchor */}
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <span className="relative flex size-2 shrink-0" aria-hidden="true">
                <span className="absolute inline-flex size-full rounded-full bg-emerald-400 opacity-60 motion-safe:animate-ping" />
                <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
              </span>
              <span className="text-[11px] font-medium tracking-wide text-emerald-600 uppercase dark:text-emerald-400">
                {isPositionLive ? "In position" : "Monitoring"}
              </span>
            </div>
            <h2 className="text-[15px] leading-snug font-semibold tracking-[-0.01em] text-foreground [text-wrap:balance]">
              {headline}
            </h2>
          </div>

          {(strategyName || interval) && (
            <span className="shrink-0 rounded-lg border border-border/70 bg-muted/40 px-2 py-1 font-mono text-[11px] text-muted-foreground">
              {[strategyName, interval].filter(Boolean).join(" · ")}
            </span>
          )}
        </div>

        {/* Visual Strategy Step Rail — wraps cleanly so step titles never clip mid-word */}
        <ol
          className="mt-4 flex flex-wrap items-center gap-y-2 pb-0.5"
          aria-label="Strategy progress"
        >
          {steps.map((step, idx) => {
            const isDone = step.state === "done";
            const isWatching = step.state === "watching";
            return (
              <React.Fragment key={step.id}>
                <li className="flex shrink-0 items-center gap-2">
                  <span
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] transition-[background-color,border-color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]",
                      isDone
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : isWatching
                          ? "border-emerald-500 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                          : "border-border bg-transparent text-muted-foreground/50",
                    )}
                    aria-current={isWatching ? "step" : undefined}
                  >
                    {isDone ? (
                      <Check className="size-3" strokeWidth={2.25} />
                    ) : isWatching ? (
                      <span className="size-1.5 rounded-full bg-emerald-500 motion-safe:animate-pulse" />
                    ) : (
                      <span className="size-1 rounded-full bg-muted-foreground/35" />
                    )}
                  </span>
                  <span
                    className={cn(
                      "text-xs whitespace-nowrap",
                      isWatching
                        ? "font-semibold text-foreground"
                        : isDone
                          ? "font-medium text-muted-foreground"
                          : "text-muted-foreground/65",
                    )}
                  >
                    {formatStepLabel(step.title)}
                  </span>
                </li>

                {idx < steps.length - 1 && (
                  <div
                    className={cn(
                      "mx-2.5 h-px min-w-[18px] flex-1",
                      isDone ? "bg-emerald-500/40" : "bg-border/80",
                    )}
                    aria-hidden="true"
                  />
                )}
              </React.Fragment>
            );
          })}
        </ol>

        {/* Understated timing footer + progressive disclosure */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="size-3.5 text-muted-foreground/70" strokeWidth={1.5} />
              {hasChecked
                ? formatLastChecked(hb.last_checked_at!, now)
                : interval
                  ? "First candle pending"
                  : isPositionLive
                    ? "Position active"
                    : "Event-driven"}
            </span>
            {hb.next_check_at ? (
              <span className="text-foreground/85">
                Next check in <span className="font-medium text-foreground">{formatCountdown(hb.next_check_at, now)}</span>
              </span>
            ) : null}
          </div>

          {activeRule ? (
            <button
              type="button"
              onClick={() => setShowRule((v) => !v)}
              aria-expanded={showRule}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-muted-foreground transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-muted/60 hover:text-foreground active:scale-[0.96]"
            >
              <span>Rule</span>
              <ChevronDown
                className={cn(
                  "size-3 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  showRule && "rotate-180",
                )}
                strokeWidth={1.75}
              />
            </button>
          ) : null}
        </div>

        {/* Progressive disclosure: exact rule expression */}
        <AnimatePresence initial={false}>
          {showRule && activeRule ? (
            <motion.div
              key="rule-detail"
              initial={{ opacity: 0, translateY: -4 }}
              animate={{ opacity: 1, translateY: 0 }}
              exit={{ opacity: 0, translateY: -4 }}
              transition={{ duration: 0.18, ease: EASE_OUT }}
              className="mt-2.5 rounded-lg border border-border/60 bg-muted/35 px-3 py-2 font-mono text-[11.5px] text-foreground/85"
            >
              {activeRule}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
