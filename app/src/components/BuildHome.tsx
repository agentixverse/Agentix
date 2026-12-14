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
  onGo: (view: "board" | "orbs" | "threads" | "guards") => void;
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
    <div className="agx-enter mx-auto max-w-[1080px] pb-10">
      <IdeaPrompt days={days} phase={phase} error={props.error} onBuild={props.onBuild} />

      {/* All strategies, aggregated */}
      <section className="mt-12">
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <JournalHeatmap journal={props.journal} now={now} />
          <div className="grid gap-3 sm:grid-cols-3">
            <MetricTile
              title="Strategies"
              badge="All"
              caption={props.loading ? "Asking the host…" : `${paused.length} paused · ${saved.length} saved`}
              value={props.loading ? "…" : `${running.length} running`}
              onClick={() => props.onGo("board")}
            />
            <MetricTile title="Orders filled" badge="Running" caption="By deployed strategies" value={props.loading ? "…" : String(orders)} onClick={() => props.onGo("board")} />
            <MetricTile
              title="Paper P&L"
              badge="Since start"
              caption={props.loading ? "Asking the host…" : pnl !== undefined && start ? `${formatPct((pnl / start) * 100)} on paper` : "Not reported"}
              value={props.loading ? "…" : pnl !== undefined ? `${pnl >= 0 ? "+" : "−"}$${Math.abs(pnl).toFixed(2)}` : "—"}
              onClick={() => props.onGo("orbs")}
            />
            <MetricTile title="Door refusals" badge="Last 24 h" caption="Orders the Door stopped" value={props.loading ? "…" : String(refusals.length)} onClick={() => props.onGo("guards")} />
            <MetricTile
              title="Threads"
              badge="Sandboxed"
              caption={props.loading ? "Asking the host…" : props.threads.map((t) => t.name).join(" · ") || "None installed"}
              value={props.loading ? "…" : String(props.threads.length)}
              onClick={() => props.onGo("threads")}
            />
            <MetricTile
              title="Journal"
              badge="Last 24 h"
              caption="Everything written down"
              value={props.loading ? "…" : `${day.length} entries`}
              spark={day.length > 0 ? hourly : undefined}
              onClick={() => props.onGo("guards")}
            />
          </div>
        </div>

        <div className="agx-tile mt-3 rounded-[18px] p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] font-medium text-[var(--agx-ink)]">Your strategies</h2>
            <button type="button" onClick={() => props.onGo("board")} className="text-[12px] text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]">
              Open the board
            </button>
          </div>
          {props.loading ? (
            <p className="mt-2 text-[13px] text-[var(--agx-ink-3)]">Asking the host…</p>
          ) : props.strategies.length === 0 ? (
            <p className="mt-2 text-[13px] text-[var(--agx-ink-2)]">None yet. Describe an idea above; saved and running strategies show up here.</p>
          ) : (
            <table className="mt-2 w-full text-left text-[13px]">
              <thead>
                <tr className="text-[11px] text-[var(--agx-ink-3)]">
                  <th className="py-1.5 font-normal">Strategy</th>
                  <th className="py-1.5 font-normal">State</th>
                  <th className="py-1.5 text-right font-normal">Orders</th>
                  <th className="py-1.5 text-right font-normal">Replay 30d</th>
                  <th className="hidden py-1.5 text-right font-normal sm:table-cell">vs holding</th>
                  <th className="py-1.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--agx-hairline)]">
                {props.strategies.map((s) => {
                  const r = props.replays[s.strategy.name];
                  return (
                    <tr key={s.key} className="cursor-pointer hover:bg-black/[0.02]" onClick={() => props.onOpen(s)}>
                      <td className="py-2.5 pr-3 text-[var(--agx-ink)]">{strategyTitle(s.strategy)}</td>
                      <td className="py-2.5 text-[var(--agx-ink-2)]">{stateWords(s, now)}</td>
                      <td className="py-2.5 text-right tabular-nums text-[var(--agx-ink-2)]">{s.deployment ? s.deployment.fillsCount ?? 0 : "—"}</td>
                      <td className="py-2.5 text-right tabular-nums">
                        {!r ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onReplay(s.strategy.name);
                            }}
                            className="text-[12px] text-[var(--agx-ink-2)] underline decoration-[var(--agx-hairline-strong)] underline-offset-2 hover:text-[var(--agx-ink)]"
                          >
                            Replay
                          </button>
                        ) : r.state === "loading" ? (
                          <span className="text-[var(--agx-ink-3)]">Replaying…</span>
                        ) : r.state === "error" ? (
                          <span className="text-[var(--agx-negative)]" title={r.error}>
                            Can't replay
                          </span>
                        ) : (
                          <span style={{ color: r.ret > 0.005 ? "var(--agx-positive)" : r.ret < -0.005 ? "var(--agx-negative)" : "var(--agx-ink)" }}>{formatPct(r.ret)}</span>
                        )}
                      </td>
                      <td className="hidden py-2.5 text-right tabular-nums text-[var(--agx-ink-2)] sm:table-cell">
                        {r?.state === "done" && r.hold !== undefined ? formatPct(r.ret - r.hold, true, 1) : "—"}
                      </td>
                      <td className="py-2.5 pl-2 text-right">
                        <ArrowUpRight className="ml-auto h-3.5 w-3.5 text-[var(--agx-ink-3)]" />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}

function stateWords(s: HomeStrategy, now: number): string {
  const d = s.deployment;
  if (d) {
    if (d.status === "live" || d.status === "running") return `Running · ${timeAgo(d.createdAt, now).replace(" ago", "")}`;
    if (d.status === "paused") return "Paused";
    if (d.status === "awaiting_approval") return "Waiting for approval";
    if (d.status === "winding_down") return "Stopping";
  }
  return s.saved ? `Saved v${s.saved.versionId}` : "Draft";
}

const LEMON = ["var(--agx-lemon-0)", "var(--agx-lemon-1)", "var(--agx-lemon-2)", "var(--agx-lemon-3)", "var(--agx-lemon-4)"];

/** Journal entries across all strategies, one cell per hour for the last 3 days. */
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
      <p className="mt-0.5 text-[11px] text-[var(--agx-ink-3)]">Every journal entry across all strategies, by hour</p>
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
export function IdeaPrompt(props: { days: number; phase: BuildPhase; error: string | null; onBuild: (prompt: string) => void; title?: string; sub?: string }) {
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
        <p className="mx-auto mt-2 max-w-[640px] text-[14.5px] leading-relaxed text-[var(--agx-ink-2)]">
          {props.sub ?? "Composer turns it into rules you can read, replays them on real prices from sandboxed threads, and runs them on paper behind the Door."}
        </p>
        {busy ? (
          <div className="mt-6 rounded-[16px] bg-white/80 p-4 text-left shadow-[var(--agx-shadow-soft)]">
            <p className="rounded-[10px] bg-black/[0.04] px-3 py-2 text-[14px] text-[var(--agx-ink)]">{sent}</p>
            <ul className="mt-3 space-y-2 px-1">
              <Step done={phase === "testing"} active={phase === "writing"} text="Composer reads your idea and finds the market" />
              <Step done={phase === "testing"} active={phase === "writing"} text="Composer writes the buy and sell rules" />
              <Step done={false} active={phase === "testing"} text={`Replaying the last ${days} days of real prices`} />
            </ul>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit(prompt);
            }}
            className="mt-6 flex items-end gap-2 rounded-[16px] bg-white/85 p-2 pl-4 text-left shadow-[var(--agx-shadow-soft)] ring-[var(--agx-ink)]/15 focus-within:ring-1"
          >
            <textarea
              autoFocus
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit(prompt);
                }
              }}
              placeholder="e.g. Buy SOL when it dips 10%, sell at +20%"
              className="min-h-[52px] flex-1 resize-none bg-transparent py-2 text-[15px] text-[var(--agx-ink)] outline-none placeholder:text-[var(--agx-ink-3)] focus-visible:outline-none"
            />
            <button type="submit" disabled={!prompt.trim()} aria-label="Build" className="agx-pill-dark flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px]">
              <ArrowUp className="h-[18px] w-[18px]" />
            </button>
          </form>
        )}
        {props.error && <p className="mt-3 text-[13px] text-[var(--agx-negative)]">{props.error}</p>}
        {!busy && (
          <div className="mt-3 flex flex-wrap justify-center gap-1.5">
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
