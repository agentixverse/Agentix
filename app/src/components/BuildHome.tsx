import { useMemo, useState } from "react";
import { ArrowUp, ArrowUpRight, Check, Loader2 } from "lucide-react";
import type { AgentixStrategyFile, Deployment, JournalEntry, PaperOrb, SavedStrategyRecord, ThreadStatus, VisualGraph } from "../types";
import { strategyTitle } from "../lib/plain";
import { formatPct } from "../utils/format";
import { TendencySparkline } from "./TendencySparkline";
import { timeAgo, useNow } from "./ui";

const IDEAS = [
  "Buy BONK when RSI is oversold and sell when it recovers",
  "Buy SOL when the fast moving average crosses above the slow one",
  "Buy WIF after a 10% dip, $100 per trade",
];

export type BuildPhase = "idle" | "writing" | "testing";
export type ReplayState = { state: "loading" } | { state: "done"; ret: number; hold?: number; at: number } | { state: "error"; error: string; at: number };
export type HomeStrategy = {
  key: string;
  strategy: AgentixStrategyFile;
  graph?: VisualGraph;
  deployment?: Deployment;
  saved?: SavedStrategyRecord;
};

interface BuildHomeProps {
  days: number;
  phase: BuildPhase;
  error: string | null;
  strategies: HomeStrategy[];
  replays: Record<string, ReplayState>;
  loading: boolean;
  onReplay: (name: string) => void;
  orb: PaperOrb | null;
  threads: ThreadStatus[];
  journal: JournalEntry[];
  onBuild: (prompt: string) => void;
  onOpen: (s: HomeStrategy) => void;
  onChangeDays?: (d: 7 | 30 | 90) => void;
  onGo: (view: "board" | "orbs" | "threads" | "guards" | "journal") => void;
}

/** Ready to type when it appears, but only if nothing else holds focus: the app never steals focus. */
function focusIfFree(el: HTMLTextAreaElement | null) {
  if (el && (document.activeElement === document.body || !document.activeElement)) el.focus({ preventScroll: true });
}

export function BuildHome(props: BuildHomeProps) {
  const { phase, days } = props;
  const now = useNow();

  const running = props.strategies.filter((s) => s.deployment && ["live", "running"].includes(s.deployment.status));
  const paused = props.strategies.filter((s) => s.deployment?.status === "paused");
  const saved = props.strategies.filter((s) => s.saved);
  const orders = props.strategies.reduce((sum, s) => sum + (s.deployment?.fillsCount ?? 0), 0);
  const equity = props.orb?.statement?.equityUsd;
  const start = props.orb?.startingUsdc;
  const pnl = equity !== undefined && start !== undefined ? equity - start : undefined;
  const day = props.journal.filter((e) => now - toMs(e.at) < 86_400_000);
  const refusals = day.filter((e) => /refus/i.test(`${e.type} ${e.summary ?? ""}`));
  const hourly = useMemo(() => {
    const b = new Array(24).fill(0) as number[];
    for (const e of day) b[23 - Math.min(23, Math.floor((now - toMs(e.at)) / 3_600_000))]! += 1;
    return b;
  }, [day, now]);

  return (
    <div className="mx-auto max-w-[1080px] pb-10">
      <IdeaPrompt days={days} phase={phase} error={props.error} onBuild={props.onBuild} onChangeDays={props.onChangeDays} />

      {/* All strategies, aggregated */}
      <section className="mt-20">
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <JournalHeatmap journal={props.journal} now={now} />
          <div className="grid gap-3 sm:grid-cols-3">
            <MetricTile
              title="Strategies"
              badge="All"
              caption={props.loading ? "Loading…" : `${paused.length} paused · ${saved.length} saved`}
              value={props.loading ? "…" : `${running.length} running`}
              onClick={() => props.onGo("board")}
            />
            <MetricTile title="Orders filled" badge="Running" caption="By running strategies" value={props.loading ? "…" : String(orders)} onClick={() => props.onGo("board")} />
            <MetricTile
              title="Paper P&L"
              badge="Since start"
              caption={props.loading ? "Loading…" : pnl !== undefined && start ? `${formatPct((pnl / start) * 100)} on paper` : "No balance yet"}
              value={props.loading ? "…" : pnl !== undefined ? `${pnl >= 0 ? "+" : "−"}$${Math.abs(pnl).toFixed(2)}` : "—"}
              onClick={() => props.onGo("orbs")}
            />
            <MetricTile title="Blocked orders" badge="Last 24 h" caption="Stopped by your guardrails" value={props.loading ? "…" : String(refusals.length)} onClick={() => props.onGo("guards")} />
            <MetricTile
              title="Threads"
              badge="Sandboxed"
              caption={props.loading ? "Loading…" : props.threads.map((t) => t.name).join(" · ") || "None installed"}
              value={props.loading ? "…" : String(props.threads.length)}
              onClick={() => props.onGo("threads")}
            />
            <MetricTile
              title="Journal"
              badge="Last 24 h"
              caption="Everything written down"
              value={props.loading ? "…" : `${day.length} entries`}
              spark={day.length > 0 ? hourly : undefined}
              onClick={() => props.onGo("journal")}
            />
          </div>
        </div>

      </section>
    </div>
  );
}

const LEMON = ["var(--agx-lemon-0)", "var(--agx-lemon-1)", "var(--agx-lemon-2)", "var(--agx-lemon-3)", "var(--agx-lemon-4)"];

function JournalHeatmap({ journal, now }: { journal: JournalEntry[]; now: number }) {
  const COLS = 12;
  const CELLS = 72;
  const [hover, setHover] = useState<number | null>(null);
  const cells = useMemo(() => {
    const counts = new Array(CELLS).fill(0) as number[];
    for (const e of journal) {
      const h = Math.floor((now - toMs(e.at)) / 3_600_000);
      if (h >= 0 && h < CELLS) counts[CELLS - 1 - h]! += 1;
    }
    const max = Math.max(1, ...counts);
    return counts.map((c, i) => ({ c, at: now - (CELLS - 1 - i) * 3_600_000, level: c === 0 ? 0 : Math.min(4, Math.ceil((c / max) * 4)) }));
  }, [journal, now]);
  const total = cells.reduce((a, b) => a + b.c, 0);
  const shown = hover !== null ? cells[hover] : null;
  return (
    <div className="agx-tile rounded-[18px] p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[13px] font-medium text-[var(--agx-ink)]">Activity</h3>
        <span className="text-[11px] tabular-nums text-[var(--agx-ink-3)]">
          {shown ? `${shown.c} ${shown.c === 1 ? "entry" : "entries"} · ${new Date(shown.at).toLocaleString("en-US", { weekday: "short", hour: "numeric" })}` : `${total} entries · last 3 days`}
        </span>
      </div>
      <p className="mt-0.5 text-[11px] text-[var(--agx-ink-3)]">Journal entries by hour</p>
      <div className="mt-3 grid gap-[4px]" style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))` }} onMouseLeave={() => setHover(null)}>
        {cells.map((cell, i) => (
          <div
            key={i}
            onMouseEnter={() => setHover(i)}
            className="aspect-[1.28/1] rounded-[3px] transition-transform hover:scale-[1.08]"
            style={{ backgroundColor: LEMON[cell.level], boxShadow: hover === i ? "inset 0 0 0 1.25px rgba(25,23,24,0.45)" : undefined }}
          />
        ))}
      </div>
    </div>
  );
}

function MetricTile({ title, badge, caption, value, spark, onClick }: { title: string; badge: string; caption: string; value: string; spark?: number[]; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="agx-tile agx-tile-interactive flex min-h-[104px] flex-col justify-between rounded-[14px] p-4 text-left">
      <div className="flex items-start justify-between gap-2">
        <span className="text-[12.5px] font-medium tracking-[-0.01em] text-[var(--agx-ink)]">{title}</span>
        <span className="rounded-[6px] bg-white/70 px-1.5 py-px text-[10.5px] font-medium text-[var(--agx-ink-2)]">{badge}</span>
      </div>
      <div className="mt-2 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-[10.5px] text-[var(--agx-ink-3)]">{caption}</div>
          <div className="mt-0.5 text-[21px] font-light leading-none tracking-[-0.03em] tabular-nums text-[var(--agx-ink)]">{value}</div>
        </div>
        {spark && spark.length > 1 && <TendencySparkline values={spark} width={64} height={18} />}
      </div>
    </button>
  );
}

function Step({ done, active, text }: { done: boolean; active: boolean; text: string }) {
  return (
    <li className={`flex items-center gap-2.5 text-[13.5px] ${done || active ? "text-[var(--agx-ink)]" : "text-[var(--agx-ink-3)]"}`}>
      {done ? <Check className="h-4 w-4 text-[var(--agx-positive)]" /> : active ? <Loader2 className="h-4 w-4 animate-spin text-[var(--agx-ink-2)]" /> : <span className="mx-[5px] h-1.5 w-1.5 rounded-full bg-[var(--agx-ink-3)]" />}
      {text}
    </li>
  );
}

function toMs(at: string | number): number {
  return typeof at === "number" ? at : Date.parse(at);
}

/** The describe-an-idea box: on Home, and on a blank strategy in the Composer. */
export function IdeaPrompt(props: { days: number; phase: BuildPhase; error: string | null; onBuild: (prompt: string) => void; onChangeDays?: (d: 7 | 30 | 90) => void; title?: string; sub?: string }) {
  const { phase, days } = props;
  const [prompt, setPrompt] = useState("");
  const [sent, setSent] = useState("");
  const busy = phase !== "idle";
  const submit = (value: string) => {
    const t = value.trim();
    if (!t || busy) return;
    setSent(t);
    props.onBuild(t);
  };
  return (
      <div className="mx-auto max-w-[760px] pt-[6vh] text-center">
        <h1 className="text-[34px] font-normal leading-tight tracking-[-0.03em] text-[var(--agx-ink)] sm:text-[40px]">{props.title ?? "Describe a trade idea."}</h1>
        <p className="mx-auto mt-2 max-w-[520px] text-[13px] leading-relaxed text-[var(--agx-ink-3)]">
          {props.sub ?? "You get rules you can read, tested on real prices. It trades with paper money."}
        </p>
        {busy ? (
          <div className="mt-8 rounded-[20px] border border-black/[0.07] bg-white/90 p-4 text-left">
            <p className="rounded-[10px] bg-black/[0.04] px-3 py-2 text-[14px] text-[var(--agx-ink)]">{sent}</p>
            <ul className="mt-3 space-y-2 px-1">
              <Step done={phase === "testing"} active={phase === "writing"} text="Reading your idea and finding the market" />
              <Step done={phase === "testing"} active={phase === "writing"} text="Writing the buy and sell rules" />
              <Step done={false} active={phase === "testing"} text={`Testing it on the last ${days} days of real prices`} />
            </ul>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit(prompt);
            }}
            className="mt-8 rounded-[20px] border border-black/[0.07] bg-white/90 px-4 pb-2.5 pt-3.5 text-left shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_-12px_rgba(0,0,0,0.12)] transition-[border-color,box-shadow] focus-within:border-black/[0.14]"
          >
            <textarea
              ref={focusIfFree}
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit(prompt);
                }
              }}
              placeholder="Buy SOL when it dips 10%, sell at +20%…"
              className="block min-h-[48px] w-full resize-none bg-transparent px-0.5 text-[15px] leading-[1.5] text-[var(--agx-ink)] outline-none placeholder:text-[var(--agx-ink-3)] focus-visible:outline-none"
              style={{ outline: "none", boxShadow: "none" }}
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              {props.onChangeDays ? (
                <button
                  type="button"
                  onClick={() => props.onChangeDays!(days === 7 ? 30 : days === 30 ? 90 : 7)}
                  title="How many days of past prices to test on. Click to change."
                  className="h-7 rounded-[8px] px-2 text-[12.5px] text-[var(--agx-ink-2)] transition-colors hover:bg-black/[0.05] hover:text-[var(--agx-ink)]"
                >
                  Replay {days} days
                </button>
              ) : (
                <span />
              )}
              <button
                type="submit"
                disabled={!prompt.trim()}
                aria-label="Build"
                className={`flex h-8 w-8 items-center justify-center rounded-[9px] transition-[background-color,transform] duration-150 active:scale-[0.94] ${
                  prompt.trim() ? "bg-[var(--agx-ink)] text-white" : "bg-black/[0.16] text-white"
                }`}
              >
                <ArrowUp className="h-4 w-4" strokeWidth={2.2} />
              </button>
            </div>
          </form>
        )}
        {props.error && <p className="mt-3 text-[13px] text-[var(--agx-negative)]">{props.error}</p>}
        {!busy && (
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {IDEAS.map((idea) => (
              <button
                key={idea}
                type="button"
                onClick={() => submit(idea)}
                className="rounded-full bg-white/55 px-3 py-1.5 text-[12.5px] text-[var(--agx-ink-2)] transition-colors hover:bg-white hover:text-[var(--agx-ink)]"
              >
                {idea}
              </button>
            ))}
          </div>
        )}
      </div>

  );
}
