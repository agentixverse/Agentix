import * as React from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, Check, CheckCircle2, Code2, OctagonX, Pause, PlugZap, ShieldCheck, Sparkles, TrendingUp, X } from "lucide-react";

import { cn } from "@/utils";

import { Chart } from "./chart";
import { MISSIONS, SOURCES, maxLossOfOrb, stopPrice, testStats, type Mode, type SourceId } from "./data";
import { DetailsPanel, MissionChip } from "./details";
import { Flow } from "./flow";
import { NavContext, useBuilder, useNav, type Nav } from "./state";
import { SourceChip, Sparkline } from "./ui";

/** The strategy builder mockup (context/design/strategy-builder.md): fake data, no host calls. */
export function BuilderMockup({ nav }: { nav: Nav }) {
  const mode: Mode = nav.search.mode ?? "build";
  const panelOpen = nav.search.block != null || nav.search.mission != null || nav.search.source != null;
  return (
    <NavContext.Provider value={nav}>
      <div className="flex min-h-[calc(100svh-4rem)] flex-col bg-background text-foreground" data-testid="builder-mockup">
        <TopBar mode={mode} />
        <RiskStrip />
        <div className={cn("grid min-h-0 flex-1 gap-3 px-3 pb-3", mode === "live" ? "grid-cols-[208px_minmax(0,1fr)_340px]" : "grid-cols-[minmax(0,1fr)_340px]")}>
          {mode === "live" ? (
            <aside className="h-[880px] overflow-hidden rounded-2xl border bg-card">
              <MissionsList />
            </aside>
          ) : null}
          <main className="flex min-h-0 flex-col gap-3">
            <section className="relative h-[620px] overflow-hidden rounded-2xl border bg-card">
              <Flow mode={mode} />
              <ModeLegend mode={mode} />
              {mode !== "live" ? <SourcesRail mode={mode} /> : null}
              <InsightCard />
            </section>
            <section className="rounded-2xl border bg-card px-3 pt-2 pb-1">
              <div className="flex items-center gap-2 px-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                <TrendingUp className="size-3.5" /> SOL · 1h · what the strategy did, in plain words
                <span className="ml-auto font-normal tracking-normal normal-case">
                  <span className="mr-3 inline-flex items-center gap-1">
                    <span className="h-0.5 w-3 bg-sky-500" /> EMA 50
                  </span>
                  drag the red line to move the stop
                </span>
              </div>
              <Chart />
            </section>
          </main>
          <aside className={cn("sticky top-3 h-[880px] overflow-hidden rounded-2xl border bg-card transition-shadow", panelOpen && "shadow-xl ring-1 ring-primary/20")}>
            <DetailsPanel mode={mode} />
          </aside>
        </div>
        <KpiTiles mode={mode} />
        <ReviewDialog />
      </div>
    </NavContext.Provider>
  );
}

// ── Top bar: back, name, Build | Test | Live, Ask the agent, Pause, Kill ─────────────────────────

function TopBar({ mode }: { mode: Mode }) {
  const { go, search } = useNav();
  return (
    <div className="flex items-center gap-3 px-4 pt-3 pb-2">
      <button type="button" className="grid size-8 place-items-center rounded-lg border bg-card hover:bg-muted" aria-label="back">
        <ArrowLeft className="size-4" />
      </button>
      <div>
        <div className="text-[11px] text-muted-foreground">Strategies / Main sector</div>
        <h1 className="font-outfit text-xl leading-tight font-semibold">SOL pullback</h1>
      </div>
      <span className="rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground">v7 · approved</span>

      <div className="mx-auto flex rounded-xl border bg-muted/60 p-1" role="tablist">
        {(["build", "test", "live"] as Mode[]).map((m) => (
          <button
            key={m}
            type="button"
            data-testid={`mode-${m}`}
            onClick={() => go({ mode: m, mission: undefined })}
            className={cn("relative rounded-lg px-5 py-1.5 text-[13px] font-semibold capitalize transition-colors", mode === m ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
          >
            {mode === m ? <motion.span layoutId="mode-pill" className="absolute inset-0 rounded-lg bg-card shadow-sm" transition={{ type: "spring", bounce: 0.2, duration: 0.4 }} /> : null}
            <span className="relative flex items-center gap-1.5">
              {m === "live" ? <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" /> : null}
              {m}
            </span>
          </button>
        ))}
      </div>

      <label className="flex cursor-pointer items-center gap-2 text-[12px] text-muted-foreground" data-testid="dev-toggle">
        <Code2 className="size-3.5" /> Developer
        <button
          type="button"
          role="switch"
          aria-checked={!!search.dev}
          onClick={() => go({ dev: search.dev ? undefined : true })}
          className={cn("relative h-5 w-9 rounded-full transition-colors", search.dev ? "bg-primary" : "bg-muted-foreground/30")}
        >
          <span className={cn("absolute top-0.5 size-4 rounded-full bg-white shadow transition-all", search.dev ? "left-[18px]" : "left-0.5")} />
        </button>
      </label>
      <button type="button" className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-violet-500 to-fuchsia-500 px-3 py-1.5 text-[13px] font-semibold text-white shadow-sm">
        <Sparkles className="size-4" /> Ask the agent
      </button>
      <button type="button" className="flex items-center gap-1.5 rounded-lg border bg-card px-3 py-1.5 text-[13px] font-semibold">
        <Pause className="size-4" /> Pause
      </button>
      <button type="button" className="flex items-center gap-1.5 rounded-lg bg-red-500 px-3 py-1.5 text-[13px] font-semibold text-white shadow-sm">
        <OctagonX className="size-4" /> Kill
      </button>
    </div>
  );
}

function RiskStrip() {
  const p = useBuilder((s) => s.params);
  const loss = maxLossOfOrb(p);
  return (
    <div className="mx-3 mb-3 flex items-center gap-5 rounded-xl border bg-card px-4 py-2 text-[12.5px]" data-testid="risk-strip">
      <span className="flex items-center gap-1.5">
        <ShieldCheck className={cn("size-4", loss > 2 ? "text-amber-500" : "text-emerald-500")} />
        Max loss per trade <b className="tabular-nums">≈{loss.toFixed(1)}%</b> of the orb
      </span>
      <span className="flex items-center gap-1.5">
        <CheckCircle2 className="size-4 text-emerald-500" /> A stop on every trade, resting at the venue (${stopPrice(p).toFixed(2)})
      </span>
      <span className="flex items-center gap-1.5">
        <PlugZap className="size-4 text-emerald-500" /> Needs: all 8 connected
      </span>
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <Check className="size-4" /> No JSON needed. Every change waits for your approval
      </span>
    </div>
  );
}

function ModeLegend({ mode }: { mode: Mode }) {
  const text = {
    build: "Build: each card shows what its formula says right now (true, false or can't say).",
    test: "Test: replay of 6 months of 1h bars: how often each card ran, passed and filled.",
    live: "Live: each card's state, and the missions sitting on it. #42 is moving through now.",
  }[mode];
  return (
    <div className="pointer-events-none absolute top-3 left-3 rounded-lg border bg-background/90 px-2.5 py-1 text-[11.5px] text-muted-foreground shadow-sm backdrop-blur">
      {text}
    </div>
  );
}

// ── Left: missions (Live) or the sources the strategy reads (Build, Test) ───────────────────────

function MissionsList() {
  const { go, search } = useNav();
  return (
    <div className="flex h-full flex-col" data-testid="missions-list">
      <div className="flex items-center justify-between border-b px-4 py-3">
        <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Missions</span>
        <span className="text-[11px] text-muted-foreground">5 this week</span>
      </div>
      <div className="flex-1 space-y-1 overflow-y-auto p-2">
        {MISSIONS.map((m) => (
          <button
            key={m.id}
            type="button"
            data-testid={`mission-${m.id}`}
            onClick={() => go({ mission: m.id, block: undefined, source: undefined })}
            className={cn("w-full rounded-xl px-3 py-2.5 text-left transition-colors", search.mission === m.id ? "bg-primary/10 ring-1 ring-primary/40" : "hover:bg-muted")}
          >
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "size-2 rounded-full",
                  m.state === "in_trade" ? "bg-emerald-500" : m.state === "exploring" ? "animate-pulse bg-sky-500" : m.state === "skipped" ? "bg-amber-500" : "bg-muted-foreground/40",
                )}
              />
              <span className="font-outfit text-sm font-semibold">#{m.id}</span>
              <MissionChip state={m.state} />
              {m.pnl != null ? <span className={cn("ml-auto text-[12px] font-semibold tabular-nums", m.pnl >= 0 ? "text-emerald-500" : "text-red-500")}>{m.pnl > 0 ? "+" : ""}{m.pnl}%</span> : null}
            </div>
            <div className="mt-0.5 pl-4 text-[11.5px] text-muted-foreground">{m.note}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

/** What the strategy reads, as a rail of chips along the canvas foot (Build, Test). */
function SourcesRail({ mode }: { mode: Mode }) {
  return (
    <div className="absolute bottom-3 left-3 z-10 flex max-w-[calc(100%-5rem)] flex-wrap items-center gap-1.5 rounded-xl border bg-background/90 px-2.5 py-1.5 shadow-sm backdrop-blur" data-testid="sources-rail">
      <span className="mr-1 text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Reads</span>
      {(Object.keys(SOURCES) as SourceId[]).map((s) => (
        <span key={s} title={mode === "test" && s === "news_room" ? "not replayed in a test: passes" : SOURCES[s].now}>
          <SourceChip id={s} />
        </span>
      ))}
      <span className="ml-1 flex items-center gap-1 text-[10.5px] text-emerald-500">
        <span className="size-1.5 rounded-full bg-emerald-500" /> all connected
      </span>
    </div>
  );
}

// ── The insight card, and its review ────────────────────────────────────────────────────────────

function InsightCard() {
  const insight = useBuilder((s) => s.insight);
  const setInsight = useBuilder((s) => s.setInsight);
  const setReviewing = useBuilder((s) => s.setReviewing);
  return (
    <AnimatePresence>
      {insight === "open" ? (
        <motion.div
          initial={{ opacity: 0, y: 20, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 20, scale: 0.96 }}
          className="absolute top-12 right-3 z-10 w-[236px] overflow-hidden rounded-2xl bg-gradient-to-br from-orange-500 via-rose-500 to-fuchsia-600 p-4 text-white shadow-2xl"
          data-testid="insight"
        >
          <div className="flex items-center gap-1.5 text-[12px] font-medium opacity-90">
            <Sparkles className="size-3.5" /> Insight · from the scout
          </div>
          <div className="mt-2 text-[10.5px] opacity-75">Win rate in test</div>
          <div className="flex items-center gap-3">
            <span className="font-outfit text-3xl font-light">+18%</span>
            <Sparkline values={[3, 4, 3.5, 5, 4.8, 6, 7.5, 7]} className="h-6 w-20" stroke="white" />
          </div>
          <div className="mt-2 font-semibold">Widen the stop to 2.5 × ATR</div>
          <p className="mt-1 text-[12px] leading-snug opacity-85">15 of 41 test trades were stopped out and then hit the target. A wider stop keeps 6 of them.</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setInsight("later")} className="rounded-lg bg-white/20 py-1.5 text-[13px] font-semibold hover:bg-white/30">
              Later
            </button>
            <button type="button" data-testid="insight-review" onClick={() => setReviewing(true)} className="rounded-lg bg-white py-1.5 text-[13px] font-semibold text-rose-600 hover:bg-white/90">
              Review
            </button>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function ReviewDialog() {
  const reviewing = useBuilder((s) => s.reviewing);
  const setReviewing = useBuilder((s) => s.setReviewing);
  const setInsight = useBuilder((s) => s.setInsight);
  const set = useBuilder((s) => s.set);
  const p = useBuilder((s) => s.params);
  const before = { ...p, stopAtr: 2 };
  const after = { ...p, stopAtr: 2.5 };
  const sb = testStats(before);
  const sa = testStats(after);
  const rows: [string, string, string][] = [
    ["Stop", `2.0 × ATR → $${stopPrice(before).toFixed(2)}`, `2.5 × ATR → $${stopPrice(after).toFixed(2)}`],
    ["Win rate (test)", `${sb.winRate}%`, `${sa.winRate}%`],
    ["Avg P&L per trade", `+${sb.avgPnl}%`, `+${sa.avgPnl}%`],
    ["Max drawdown", `${sb.maxDd}%`, `${sa.maxDd}%`],
    ["Max loss per trade", `≈${maxLossOfOrb(before).toFixed(1)}% of orb`, `≈${maxLossOfOrb(after).toFixed(1)}% of orb`],
  ];
  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>
      {reviewing ? (
        <motion.div className="fixed inset-0 z-[2000] grid place-items-center bg-black/40 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div
            initial={{ y: 24, scale: 0.97 }}
            animate={{ y: 0, scale: 1 }}
            exit={{ y: 24, scale: 0.97 }}
            className="w-[720px] overflow-hidden rounded-2xl border bg-card shadow-2xl"
            data-testid="review-dialog"
          >
            <div className="flex items-center gap-2 border-b px-5 py-3.5">
              <Sparkles className="size-4 text-rose-500" />
              <span className="font-semibold">Review: widen the stop</span>
              <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">makes version 8 · you approve</span>
              <button type="button" onClick={() => setReviewing(false)} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
                <X className="size-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-4 p-5">
              <DiffCard label="Before" tone="before" text={<>Stop <b>2.0 ×</b> ATR under the dip's low: sell all at <b>${stopPrice(before).toFixed(2)}</b></>} />
              <DiffCard label="After" tone="after" text={<>Stop <b>2.5 ×</b> ATR under the dip's low: sell all at <b>${stopPrice(after).toFixed(2)}</b></>} />
            </div>
            <table className="mx-5 mb-4 w-[calc(100%-2.5rem)] text-[13px]">
              <tbody>
                {rows.map(([k, b, a]) => (
                  <tr key={k} className="border-t">
                    <td className="py-2 text-muted-foreground">{k}</td>
                    <td className="py-2 text-red-500/90 tabular-nums line-through decoration-red-500/40">{b}</td>
                    <td className="py-2 font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">{a}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex items-center gap-2 border-t bg-muted/40 px-5 py-3">
              <span className="text-[12px] text-muted-foreground">Same 6 months of bars. Nothing changes until you approve.</span>
              <button type="button" onClick={() => (setReviewing(false), setInsight("later"))} className="ml-auto rounded-lg border bg-card px-3 py-1.5 text-[13px] font-semibold">
                Not now
              </button>
              <button
                type="button"
                data-testid="review-apply"
                onClick={() => (set("stopAtr", 2.5), setReviewing(false), setInsight("applied"))}
                className="rounded-lg bg-primary px-3 py-1.5 text-[13px] font-semibold text-primary-foreground"
              >
                Approve as v8
              </button>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

function DiffCard({ label, tone, text }: { label: string; tone: "before" | "after"; text: React.ReactNode }) {
  return (
    <div className={cn("rounded-2xl border-2 p-4", tone === "before" ? "border-red-500/30 bg-red-500/[0.04]" : "border-emerald-500/40 bg-emerald-500/[0.05]")}>
      <div className={cn("mb-2 text-[11px] font-semibold tracking-wider uppercase", tone === "before" ? "text-red-500" : "text-emerald-600 dark:text-emerald-400")}>{label}</div>
      <div className="mb-1 text-[11px] text-muted-foreground">Stop / Order</div>
      <p className="text-[14px] leading-relaxed">{text}</p>
    </div>
  );
}

// ── KPI tiles with sparklines, and the funnel ───────────────────────────────────────────────────

function KpiTiles({ mode }: { mode: Mode }) {
  const p = useBuilder((s) => s.params);
  const s = testStats(p);
  const tiles = [
    { label: "Win rate", value: `${s.winRate}%`, trend: [48, 50, 49, 53, 52, 55, s.winRate], tone: "text-emerald-500" },
    { label: mode === "live" ? "Trades (live)" : "Trades", value: mode === "live" ? "4" : String(s.trades), trend: [3, 5, 4, 7, 6, 8, 9], tone: "text-sky-500" },
    { label: "Avg P&L / trade", value: `${s.avgPnl >= 0 ? "+" : ""}${s.avgPnl}%`, trend: [0.3, 0.5, 0.4, 0.8, 0.7, 0.9, s.avgPnl], tone: "text-emerald-500" },
    { label: "Max drawdown", value: `${s.maxDd}%`, trend: [-2, -3, -2.5, -4, -5, -4.4, s.maxDd], tone: "text-red-500" },
  ];
  const funnel = [
    { label: "Bars", n: s.bars },
    { label: "Trend passed", n: s.trendPassed },
    { label: "Dips", n: s.dipPassed },
    { label: "Trades", n: s.trades },
    { label: "Wins", n: s.wins },
  ];
  return (
    <div className="grid grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.6fr)] gap-3 px-3 pb-3" data-testid="kpis">
      {tiles.map((t) => (
        <div key={t.label} className="rounded-2xl border bg-card px-4 py-3">
          <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
            {t.label}
            <span className="rounded bg-muted px-1.5 text-[10px]">{mode === "live" ? "live" : "test"}</span>
          </div>
          <div className="mt-1 flex items-end justify-between">
            <span className="font-outfit text-[26px] leading-none font-light tabular-nums">{t.value}</span>
            <Sparkline values={t.trend} className={cn("h-7 w-24", t.tone)} />
          </div>
        </div>
      ))}
      <div className="rounded-2xl border bg-card px-4 py-3">
        <div className="text-[11.5px] text-muted-foreground">Funnel: from bars to wins</div>
        <div className="mt-2 flex items-end gap-1.5">
          {funnel.map((f, i) => {
            const share = Math.max(0.06, Math.log10(f.n + 1) / Math.log10(s.bars + 1));
            return (
              <div key={f.label} className="flex flex-1 flex-col items-center gap-1">
                <span className="text-[11px] font-semibold tabular-nums">{f.n.toLocaleString()}</span>
                <div className="w-full rounded-md bg-gradient-to-t from-primary/80 to-primary/40" style={{ height: 30 * share, opacity: 1 - i * 0.1 }} />
                <span className="text-[10px] text-muted-foreground">{f.label}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
