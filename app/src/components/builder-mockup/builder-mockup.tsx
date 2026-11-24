import * as React from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Code2,
  GitCompare,
  OctagonX,
  Pause,
  Play,
  PlugZap,
  PowerOff,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  TrendingUp,
  UploadCloud,
} from "lucide-react";

import { cn } from "@/utils";

import { Chart } from "./chart";
import {
  MISSIONS,
  POLICY_LIMITS,
  SAVED_TESTS,
  SOURCES,
  checkStrategy,
  fidelityGapsOf,
  maxLossOfOrb,
  stopPrice,
  testStats,
  type AssetPair,
  type Mode,
  type SourceId,
} from "./data";
import { DetailsPanel, MissionChip } from "./details";
import { Flow } from "./flow";
import { BuilderOverlays, ReviewDialog } from "./overlays";
import { NavContext, useBuilder, useNav, type Nav } from "./state";
import { SourceChip, Sparkline } from "./ui";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

/** The strategy builder mockup (context/design/strategy-builder.md): fake data, no host calls. */
export function BuilderMockup({ nav }: { nav: Nav }) {
  const mode: Mode = nav.search.mode ?? "build";
  const panelOpen = nav.search.block != null || nav.search.mission != null || nav.search.source != null;
  const p = useBuilder((s) => s.params);
  const set = useBuilder((s) => s.set);

  return (
    <MotionConfig reducedMotion="user">
      <NavContext.Provider value={nav}>
        <div className="flex h-[calc(100svh-4rem)] min-h-[680px] flex-col overflow-hidden bg-background text-foreground" data-testid="builder-mockup">
          <TopBar mode={mode} />
          <RiskStrip mode={mode} />
          <StandingKillsBanner />
          {mode === "test" ? <TestRunBar /> : null}
          <div className={cn("grid min-h-0 flex-1 gap-3 px-3 pb-2.5", mode === "live" ? "grid-cols-[208px_minmax(0,1fr)_340px]" : "grid-cols-[minmax(0,1fr)_340px]")}>
            <AnimatePresence initial={false}>
              {mode === "live" ? (
                <motion.aside
                  key="missions-aside"
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  transition={{ duration: 0.16, ease: EASE_OUT }}
                  className="min-h-0 overflow-hidden rounded-2xl border bg-card"
                >
                  <MissionsList />
                </motion.aside>
              ) : null}
            </AnimatePresence>

            <main className="flex min-h-0 flex-col gap-2.5">
              <section className="relative min-h-[280px] flex-1 overflow-hidden rounded-2xl border bg-card">
                <Flow mode={mode} />
                <ModeLegend mode={mode} />
                <AnimatePresence initial={false}>
                  {mode !== "live" ? (
                    <motion.div
                      key="sources-rail"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 8 }}
                      transition={{ duration: 0.16, ease: EASE_OUT }}
                    >
                      <SourcesRail mode={mode} />
                    </motion.div>
                  ) : null}
                </AnimatePresence>
                <InsightCard />
              </section>
              <section className="shrink-0 rounded-2xl border bg-card px-3 pt-2 pb-1">
                <div className="flex items-center gap-2 px-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                  <TrendingUp className="size-3.5 shrink-0" />
                  {p.eachEnabled ? (
                    <select
                      value={p.selectedAsset}
                      onChange={(e) => set("selectedAsset", e.target.value as AssetPair)}
                      className="shrink-0 rounded border bg-background px-1.5 py-0.5 text-[11px] font-semibold text-foreground outline-none"
                    >
                      <option value="SOL/USDT">SOL/USDT</option>
                      <option value="ETH/USDT">ETH/USDT</option>
                      <option value="BTC/USDT">BTC/USDT</option>
                    </select>
                  ) : (
                    <span className="shrink-0">SOL</span>
                  )}
                  <span className="truncate">· 1h · what the strategy did, in plain words</span>
                  <span className="ml-auto shrink-0 font-normal tracking-normal whitespace-nowrap normal-case">
                    <span className="mr-3 inline-flex items-center gap-1">
                      <span className="h-0.5 w-3 bg-sky-500" /> EMA 50
                    </span>
                    drag red line to move stop
                  </span>
                </div>
                <Chart />
              </section>
            </main>

            <aside className={cn("min-h-0 overflow-hidden rounded-2xl border bg-card transition-shadow duration-150", panelOpen && "shadow-xl ring-1 ring-primary/20")}>
              <DetailsPanel mode={mode} />
            </aside>
          </div>
          <KpiTiles mode={mode} />
          <ReviewDialog />
          <BuilderOverlays />
        </div>
      </NavContext.Provider>
    </MotionConfig>
  );
}

// ── Top bar: back, name, Build | Test | Live, Ask the agent, Pause, Undeploy, Kill ──────────────

function TopBar({ mode }: { mode: Mode }) {
  const { go, search } = useNav();
  const p = useBuilder((s) => s.params);
  const templateVersion = useBuilder((s) => s.templateVersion);
  const liveVersion = useBuilder((s) => s.liveVersion);
  const deploymentStatus = useBuilder((s) => s.deploymentStatus);
  const setDeploymentStatus = useBuilder((s) => s.setDeploymentStatus);
  const setDrawer = useBuilder((s) => s.setDrawer);
  const kills = useBuilder((s) => s.kills);
  const isDraft = !p.openHoldFilled;

  return (
    <div className="flex shrink-0 items-center gap-2.5 px-4 pt-2.5 pb-2">
      <button
        type="button"
        className="grid size-8 place-items-center rounded-lg border bg-card transition-[background-color,transform] duration-150 hover:bg-muted active:scale-[0.96]"
        aria-label="back"
      >
        <ArrowLeft className="size-4" />
      </button>
      <div>
        <div className="text-[11px] text-muted-foreground">Strategies / Main sector</div>
        <h1 className="font-outfit text-lg leading-tight font-semibold">SOL pullback</h1>
      </div>

      <span
        className={cn(
          "rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums",
          isDraft ? "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300" : "text-muted-foreground",
        )}
      >
        v{templateVersion} · {isDraft ? "draft" : deploymentStatus}
      </span>

      {templateVersion > liveVersion ? (
        <button
          type="button"
          onClick={() => setDrawer("upgrade")}
          className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary transition-[background-color,transform] hover:bg-primary/15 active:scale-[0.97]"
        >
          <UploadCloud className="size-3" /> Upgrade live v{liveVersion} → v{templateVersion}
        </button>
      ) : null}

      <div className="mx-auto flex rounded-xl border bg-muted/60 p-1" role="tablist">
        {(["build", "test", "live"] as Mode[]).map((m) => {
          const disabled = m === "test" && !p.modeTestable;
          return (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              disabled={disabled}
              title={disabled ? "This mode has test: null (D5) — simulation only" : undefined}
              data-testid={`mode-${m}`}
              onClick={() => go({ mode: m, mission: undefined })}
              className={cn(
                "relative rounded-lg px-4 py-1 text-[13px] font-semibold capitalize transition-colors duration-150",
                disabled ? "cursor-not-allowed text-muted-foreground/40 line-through" : mode === m ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {mode === m ? (
                <motion.span
                  layoutId="mode-pill"
                  className="absolute inset-0 rounded-lg bg-card shadow-sm"
                  transition={{ type: "spring", visualDuration: 0.22, bounce: 0.12 }}
                />
              ) : null}
              <span className="relative flex items-center gap-1.5">
                {m === "live" ? <span className="size-1.5 rounded-full bg-emerald-500 motion-safe:animate-pulse" /> : null}
                {m}
              </span>
            </button>
          );
        })}
      </div>

      <label className="flex cursor-pointer items-center gap-2 text-[12px] text-muted-foreground" data-testid="dev-toggle">
        <Code2 className="size-3.5" /> Developer
        <button
          type="button"
          role="switch"
          aria-checked={!!search.dev}
          onClick={() => go({ dev: search.dev ? undefined : true })}
          className={cn("relative h-5 w-9 rounded-full transition-colors duration-150", search.dev ? "bg-primary" : "bg-muted-foreground/30")}
        >
          <span
            className={cn(
              "absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
              search.dev && "translate-x-4",
            )}
          />
        </button>
      </label>

      <button
        type="button"
        onClick={() => go({ block: search.block ?? "dip", tab: "chat", source: undefined, mission: undefined })}
        className="flex items-center gap-1.5 rounded-lg border border-primary/35 bg-primary/10 px-3 py-1.5 text-[13px] font-semibold text-primary transition-[background-color,transform] duration-150 hover:bg-primary/15 active:scale-[0.97]"
      >
        <Sparkles className="size-4" /> Ask the agent
      </button>

      <button
        type="button"
        onClick={() => setDeploymentStatus(deploymentStatus === "paused" ? "live" : "paused")}
        className="flex items-center gap-1.5 rounded-lg border bg-card px-3 py-1.5 text-[13px] font-semibold transition-[background-color,transform] duration-150 hover:bg-muted/80 active:scale-[0.97]"
      >
        {deploymentStatus === "paused" ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
        {deploymentStatus === "paused" ? "Resume" : "Pause"}
      </button>

      <button
        type="button"
        onClick={() => setDrawer("undeploy")}
        className="flex items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1.5 text-[12.5px] font-semibold text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-muted/80 hover:text-foreground active:scale-[0.97]"
      >
        <PowerOff className="size-3.5" /> Undeploy
      </button>

      <button
        type="button"
        onClick={() => setDrawer("kill")}
        className="flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-[13px] font-semibold text-white shadow-sm transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97]"
      >
        <OctagonX className="size-4" /> Kill{kills.length ? ` (${kills.length})` : ""}
      </button>
    </div>
  );
}

function RiskStrip({ mode }: { mode: Mode }) {
  const p = useBuilder((s) => s.params);
  const setDrawer = useBuilder((s) => s.setDrawer);
  const issues = useBuilder((s) => s.issues);
  const openIssues = issues.filter((i) => !i.resolved).length;
  const refusals = checkStrategy(p);
  const errors = refusals.filter((r) => r.severity === "error").length;
  const loss = maxLossOfOrb(p);

  return (
    <div className="mx-3 mb-2 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border bg-card px-3.5 py-1.5 text-[12px]" data-testid="risk-strip">
      <span className="flex items-center gap-1.5">
        <ShieldCheck className={cn("size-4", loss > 2 ? "text-amber-500" : "text-emerald-500")} />
        Max loss/trade <b className="tabular-nums">≈{loss.toFixed(1)}%</b> of orb
      </span>

      <button
        type="button"
        onClick={() => setDrawer("checks")}
        className={cn(
          "flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-muted active:scale-[0.98]",
          errors > 0 ? "text-red-600 dark:text-red-400" : refusals.length > 0 ? "text-amber-600 dark:text-amber-300" : "text-foreground",
        )}
      >
        {errors > 0 ? (
          <>
            <AlertTriangle className="size-3.5 text-red-500" />
            <b className="tabular-nums">{errors} check refusal{errors > 1 ? "s" : ""}</b> · inspect
          </>
        ) : refusals.length > 0 ? (
          <>
            <AlertTriangle className="size-3.5 text-amber-500" />
            <b>Draft</b> · unfilled open value
          </>
        ) : (
          <>
            <CheckCircle2 className="size-3.5 text-emerald-500" />
            <span>
              Qualifying {p.stopOrderType} resting at <b className="tabular-nums">${stopPrice(p).toFixed(2)}</b>
            </span>
          </>
        )}
      </button>

      <span className="flex items-center gap-1.5 text-muted-foreground">
        <PlugZap className="size-3.5 text-emerald-500" /> 8 connected
      </span>

      {mode === "live" ? (
        <span className="flex items-center gap-3 text-[11.5px] text-muted-foreground tabular-nums">
          <span>
            At risk <b className="text-foreground">${POLICY_LIMITS.currentAtRiskUsd}</b> / ${POLICY_LIMITS.tradespaceMaxAtRiskUsd.toLocaleString()}
          </span>
          <span>
            Reserve floor <b className="text-foreground">${POLICY_LIMITS.sectorReserveFloorUsd.toLocaleString()}</b>
          </span>
        </span>
      ) : null}

      <button
        type="button"
        onClick={() => setDrawer("issues")}
        className={cn(
          "ml-auto inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11.5px] font-semibold transition-colors hover:bg-muted active:scale-[0.97]",
          openIssues > 0 ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" : "text-muted-foreground",
        )}
      >
        <ShieldAlert className="size-3.5" />
        <span className="tabular-nums">{openIssues}</span> live issue{openIssues === 1 ? "" : "s"}
      </button>
    </div>
  );
}

function StandingKillsBanner() {
  const kills = useBuilder((s) => s.kills);
  const liftKill = useBuilder((s) => s.liftKill);
  if (kills.length === 0) return null;
  return (
    <div className="mx-3 mb-2 flex shrink-0 items-center gap-3 rounded-xl border border-red-500/50 bg-red-500/10 px-3.5 py-1.5 text-[12px] text-red-700 dark:text-red-300">
      <OctagonX className="size-4 shrink-0 text-red-500" />
      <span className="font-semibold">
        Standing kill ({kills[0]!.scope} · {kills[0]!.mode}): {kills[0]!.reason}
      </span>
      <button
        type="button"
        onClick={() => liftKill(kills[0]!.id)}
        className="ml-auto rounded-md border border-red-500/40 bg-background px-2 py-0.5 text-[11.5px] font-semibold text-foreground hover:bg-muted active:scale-[0.97]"
      >
        Lift kill
      </button>
    </div>
  );
}

function TestRunBar() {
  const p = useBuilder((s) => s.params);
  const testRun = useBuilder((s) => s.testRun);
  const setTestRun = useBuilder((s) => s.setTestRun);
  const setDrawer = useBuilder((s) => s.setDrawer);
  const gaps = fidelityGapsOf(p);

  const runTest = () => {
    setTestRun({ status: "running" });
    window.setTimeout(() => setTestRun({ status: "done" }), 900);
  };

  return (
    <div className="mx-3 mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded-xl border bg-card px-3.5 py-1.5 text-[12px]" data-testid="test-run-bar">
      <span className="font-semibold text-muted-foreground">Studio</span>
      <select
        value={testRun.activeTestId}
        onChange={(e) => setTestRun({ activeTestId: e.target.value })}
        className="rounded-md border bg-background px-2 py-0.5 text-[11.5px] font-medium tabular-nums outline-none"
      >
        {SAVED_TESTS.map((t) => (
          <option key={t.id} value={t.id}>
            {t.id} · v{t.version} ({t.range})
          </option>
        ))}
      </select>
      <span className="text-[11.5px] text-muted-foreground tabular-nums">
        {testRun.interval} · {testRun.capital} · fee_in: {testRun.feeIn}
      </span>
      {testRun.status === "running" ? (
        <button
          type="button"
          onClick={() => setTestRun({ status: "cancelled" })}
          className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11.5px] font-semibold text-red-600 active:scale-[0.97]"
        >
          <Square className="size-3" /> Cancel
        </button>
      ) : (
        <button
          type="button"
          onClick={runTest}
          className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-0.5 text-[11.5px] font-semibold text-primary-foreground hover:opacity-90 active:scale-[0.97]"
        >
          <Play className="size-3" /> Run test
        </button>
      )}
      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">{testRun.status}</span>

      <div className="ml-auto flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setDrawer("fidelity")}
          className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11.5px] font-semibold text-amber-700 transition-colors hover:bg-amber-500/15 active:scale-[0.97] dark:text-amber-300"
        >
          <AlertTriangle className="size-3" /> {gaps.length} fidelity gaps & costs
        </button>
        <button
          type="button"
          onClick={() => setDrawer("sweep")}
          className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-[11.5px] font-semibold transition-colors hover:bg-muted active:scale-[0.97]"
        >
          <SlidersHorizontal className="size-3" /> Sweep (256 max)
        </button>
        <button
          type="button"
          onClick={() => setDrawer("compare")}
          className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-[11.5px] font-semibold transition-colors hover:bg-muted active:scale-[0.97]"
        >
          <GitCompare className="size-3" /> Compare scout
        </button>
      </div>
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
        <span className="text-[11px] text-muted-foreground tabular-nums">5 this week</span>
      </div>
      <div className="flex-1 space-y-1 overflow-y-auto p-2">
        {MISSIONS.map((m) => (
          <button
            key={m.id}
            type="button"
            data-testid={`mission-${m.id}`}
            onClick={() => go({ mission: m.id, block: undefined, source: undefined })}
            className={cn(
              "w-full rounded-xl px-3 py-2.5 text-left transition-[background-color,transform] duration-150 active:scale-[0.98]",
              search.mission === m.id ? "bg-primary/10 ring-1 ring-primary/40" : "hover:bg-muted",
            )}
          >
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "size-2 rounded-full",
                  m.state === "in_trade"
                    ? "bg-emerald-500"
                    : m.state === "exploring"
                      ? "bg-sky-500 motion-safe:animate-pulse"
                      : m.state === "skipped"
                        ? "bg-amber-500"
                        : "bg-muted-foreground/40",
                )}
              />
              <span className="font-outfit text-sm font-semibold tabular-nums">#{m.id}</span>
              <MissionChip state={m.state} />
              {m.pnl != null ? (
                <span className={cn("ml-auto text-[12px] font-semibold tabular-nums", m.pnl >= 0 ? "text-emerald-500" : "text-red-500")}>
                  {m.pnl > 0 ? "+" : ""}
                  {m.pnl}%
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 pl-4 text-[11.5px] text-muted-foreground">{m.note}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

/** What the strategy reads, as a single-line rail of chips along the canvas foot (Build, Test). */
function SourcesRail({ mode }: { mode: Mode }) {
  return (
    <div
      className="absolute bottom-2.5 left-3 z-10 flex max-w-[calc(100%-3.5rem)] items-center gap-1 overflow-x-auto rounded-xl border bg-background/92 px-2 py-1 whitespace-nowrap shadow-sm backdrop-blur"
      data-testid="sources-rail"
    >
      <span className="mr-1 shrink-0 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">Reads</span>
      {(Object.keys(SOURCES) as SourceId[]).map((s) => (
        <span key={s} className="shrink-0" title={mode === "test" && s === "news_room" ? "in_test: pass (disarmed in replay — see fidelity gaps)" : SOURCES[s].now}>
          <SourceChip id={s} />
        </span>
      ))}
      <span className="ml-1 flex shrink-0 items-center gap-1 text-[10px] text-emerald-500">
        <span className="size-1.5 rounded-full bg-emerald-500" /> 8 ok
      </span>
    </div>
  );
}

// ── The insight card (terracotta --primary cohesive surface) ────────────────────────────────────

function InsightCard() {
  const insight = useBuilder((s) => s.insight);
  const setInsight = useBuilder((s) => s.setInsight);
  const setReviewing = useBuilder((s) => s.setReviewing);
  return (
    <AnimatePresence>
      {insight === "open" ? (
        <motion.div
          initial={{ opacity: 0, y: 12, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 8, scale: 0.97 }}
          transition={{ duration: 0.2, ease: EASE_OUT }}
          className="absolute top-3 right-3 z-10 w-[224px] overflow-hidden rounded-2xl border border-primary/35 bg-card text-card-foreground shadow-xl"
          data-testid="insight"
        >
          <div className="h-1 w-full bg-primary" />
          <div className="p-3.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-primary">
              <Sparkles className="size-3.5" /> Insight · from the scout
            </div>
            <div className="mt-1.5 text-[10px] text-muted-foreground">Win rate in test</div>
            <div className="flex items-center gap-2.5">
              <span className="font-outfit text-2xl font-medium text-emerald-600 tabular-nums dark:text-emerald-400">+18%</span>
              <Sparkline values={[3, 4, 3.5, 5, 4.8, 6, 7.5, 7]} className="h-5 w-18 text-primary" />
            </div>
            <div className="mt-1.5 text-[13px] font-semibold">Widen the stop to 2.5 × ATR</div>
            <p className="mt-1 text-[11.5px] leading-snug text-muted-foreground">15 of 41 test trades stopped out then hit target. Wider stop keeps 6.</p>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setInsight("later")}
                className="rounded-lg border bg-background py-1 text-[12px] font-semibold transition-[background-color,transform] duration-150 hover:bg-muted active:scale-[0.97]"
              >
                Later
              </button>
              <button
                type="button"
                data-testid="insight-review"
                onClick={() => setReviewing(true)}
                className="rounded-lg bg-primary py-1 text-[12px] font-semibold text-primary-foreground transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97]"
              >
                Review
              </button>
            </div>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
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
    { label: "Trend", n: s.trendPassed },
    { label: "Dips", n: s.dipPassed },
    { label: "Trades", n: s.trades },
    { label: "Wins", n: s.wins },
  ];
  return (
    <div className="grid shrink-0 grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.6fr)] gap-3 px-3 pb-2.5" data-testid="kpis">
      {tiles.map((t) => (
        <div key={t.label} className="rounded-2xl border bg-card px-4 py-2.5">
          <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
            {t.label}
            <span className="rounded bg-muted px-1.5 text-[10px]">{mode === "live" ? "live" : "test"}</span>
          </div>
          <div className="mt-1 flex items-end justify-between">
            <span className="font-outfit text-[24px] leading-none font-medium tracking-tight tabular-nums">{t.value}</span>
            <Sparkline values={t.trend} className={cn("h-6 w-24", t.tone)} />
          </div>
        </div>
      ))}
      <div className="rounded-2xl border bg-card px-4 py-2.5">
        <div className="text-[11.5px] text-muted-foreground">Funnel: from bars to wins</div>
        <div className="mt-1.5 flex items-end gap-1.5">
          {funnel.map((f, i) => {
            const share = Math.max(0.06, Math.log10(f.n + 1) / Math.log10(s.bars + 1));
            return (
              <div key={f.label} className="flex flex-1 flex-col items-center gap-0.5">
                <span className="text-[10.5px] font-semibold tabular-nums">{f.n.toLocaleString()}</span>
                <div className="w-full rounded-md bg-gradient-to-t from-primary/80 to-primary/40" style={{ height: 24 * share, opacity: 1 - i * 0.1 }} />
                <span className="text-[10px] text-muted-foreground">{f.label}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
