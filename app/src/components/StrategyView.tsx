import { useEffect, useRef, useState } from "react";
import { Code2, PanelRight, Download, FileBarChart2, MoreHorizontal, Pause, Play, RefreshCw, Sparkles, Square } from "lucide-react";
import type { AgentixStrategyFile, BacktestFill, BacktestResponse, Deployment, TimeHorizonDays, TradeExplanation, VisualGraph } from "../types";
import { baseSymbolOf, strategyTitle } from "../lib/plain";
import { useSpotFrame } from "../lib/frame";
import { ChatPanel, type ChatMessage } from "./ChatPanel";
import { FlowCanvas } from "./FlowCanvas";
import { TreeCanvas } from "./TreeCanvas";
import { ReplaySummary, TradesList } from "./ResultsDeck";
import { PageTitle, Pill, Segmented, timeAgo, useNow } from "./ui";

export type SaveState = "unsaved" | "saving" | "saved";

interface StrategyViewProps {
  strategy: AgentixStrategyFile;
  graph: VisualGraph;
  backtest: BacktestResponse | null;
  backtestAt: number | null;
  backtesting: boolean;
  backtestError: string | null;
  patching: boolean;
  days: TimeHorizonDays;
  saveState: SaveState;
  versionId: number | null;
  deployment: Deployment | null;
  /** Small facts about the saved strategy, shown under the title. Null for a draft. */
  stats: { createdAt: number; updatedAt?: number; versions: number; runs: number; orders: number } | null;
  chat: ChatMessage[];
  chatBusy: boolean;
  onChangeDays: (d: TimeHorizonDays) => void;
  onReplay: () => void;
  onPatch: (inputKey: string, value: number) => void;
  onSave: () => void;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onNew: () => void;
  onOpenReport: () => void;
  onOpenCode: () => void;
  onDownload: () => void;
  onExplain: (fill: BacktestFill) => Promise<TradeExplanation | null>;
  onAsk: (text: string) => void;
  onUndo: () => void;
}

export function StrategyView(props: StrategyViewProps) {
  const { strategy, graph, backtest, deployment, saveState } = props;
  const now = useNow();
  const [aiOpen, setAiOpen] = useState(true);
  const [tab, setTab] = useState<"replay" | "trades" | "ai">("replay");
  const [canvas, setCanvas] = useState<"tree" | "summary">("tree");
  const base = baseSymbolOf(graph);
  const spotRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const titleFrame = useSpotFrame(titleRef);
  const frame = useSpotFrame(spotRef, [aiOpen]);
  const running = Boolean(deployment && ["live", "running"].includes(deployment.status));
  const paused = deployment?.status === "paused";
  const tested = Boolean(backtest);

  useEffect(() => {
    if (props.chatBusy) {
      setAiOpen(true);
      setTab("ai");
    }
  }, [props.chatBusy]);

  const { onSave } = props;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (saveState === "unsaved") onSave();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onSave, saveState]);

  return (
    <div>
      {/* The same page title as every other page; actions on the right */}
      <div ref={titleRef} className="relative z-[1]">
        <PageTitle
          title={<span title={graph.directions || strategy.directions}>{strategyTitle(strategy)}</span>}
          sub={<TitleStats stats={props.stats} now={now} save={!deployment ? <SaveStatus saveState={saveState} versionId={props.versionId} onSave={props.onSave} /> : null} />}
          right={
            <>
              {running ? (
                <>
                  <Pill onClick={props.onPause}>
                    <Pause className="h-3.5 w-3.5" /> Pause
                  </Pill>
                  <Pill onClick={props.onStop} danger>
                    <Square className="h-3 w-3" /> Stop
                  </Pill>
                </>
              ) : paused ? (
                <>
                  <Pill onClick={props.onResume} dark>
                    <Play className="h-3.5 w-3.5" /> Resume
                  </Pill>
                  <Pill onClick={props.onStop} danger>
                    <Square className="h-3 w-3" /> Stop
                  </Pill>
                </>
              ) : (
                <Pill onClick={props.onStart} dark disabled={!tested || props.backtesting} title={tested ? undefined : "Wait for the replay to finish"}>
                  <Play className="h-3.5 w-3.5" /> Deploy to paper
                </Pill>
              )}
              <IconButton label={aiOpen ? "Hide side panel" : "Show side panel"} onClick={() => setAiOpen((o) => !o)}>
                <PanelRight className="h-4 w-4" />
              </IconButton>
              <MoreMenu onReport={props.onOpenReport} onCode={props.onOpenCode} onDownload={props.onDownload} />
            </>
          }
        />
      </div>

      {/* Canvas + agent */}
      <div className={`mt-5 grid gap-3 ${aiOpen ? "lg:grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
        <div ref={spotRef} className="relative h-[440px] lg:h-[calc(100vh-200px)] lg:min-h-[460px]">
          {/* The tree's layer covers the whole window and feathers out at its edges; it fits into this spot */}
          <div
            className="agx-fade-all absolute"
            style={
              frame
                ? ({
                    left: -frame.left,
                    top: -frame.top,
                    width: frame.width,
                    height: frame.height,
                    // the top feather starts right under the title block, not at the window's top
                    "--agx-feather-top": `${titleFrame ? Math.max(0, Math.round(titleFrame.height - titleFrame.bottom) - 12) : 0}px`,
                  } as React.CSSProperties)
                : { inset: 0 }
            }
          >
            {!frame ? null : canvas === "tree" ? (
              <TreeCanvas strategy={strategy} backtest={backtest} frame={frame} />
            ) : (
              <FlowCanvas graph={graph} backtest={backtest} days={props.days} busy={props.patching || props.backtesting} failed={Boolean(props.backtestError) && !props.backtesting} onPatch={props.onPatch} frame={frame} />
            )}
          </div>
          <div className="absolute left-0 top-0 z-10">
            <Segmented value={canvas} options={["tree", "summary"] as ("tree" | "summary")[]} labels={{ tree: "Full tree", summary: "Summary" }} onChange={setCanvas} />
          </div>
          <div className="absolute right-3 top-3 z-10 flex items-center gap-2">
            {props.patching && (
              <span className="pointer-events-none rounded-full bg-white/90 px-2.5 py-1 text-[11.5px] text-[var(--agx-ink-2)] shadow-sm">Replaying the new rules…</span>
            )}
          </div>
          <div className="pointer-events-none absolute bottom-3 right-4 text-[11.5px] text-[var(--agx-ink-3)]">
            {canvas === "tree" ? "Every step, in the order it runs" : "Click any number to change it"}
          </div>
        </div>

        {aiOpen && (
          <aside className="agx-tile relative z-[1] flex h-[440px] flex-col rounded-[20px] p-4 lg:h-[calc(100vh-200px)] lg:min-h-[460px]">
            <div className="mb-3">
              <Segmented
                value={tab}
                options={["replay", "trades", "ai"] as ("replay" | "trades" | "ai")[]}
                labels={{ replay: "Replay", trades: `Trades${backtest ? ` ${backtest.fills.length}` : ""}`, ai: "Ask agent" }}
                onChange={setTab}
              />
            </div>
            {tab === "replay" && (
              <div className="mb-3 flex items-center gap-2">
                <Segmented value={props.days} options={[7, 30, 90] as TimeHorizonDays[]} suffix="d" onChange={props.onChangeDays} />
                <IconButton label="Replay again" onClick={props.onReplay} disabled={props.backtesting}>
                  <RefreshCw className={`h-4 w-4 ${props.backtesting ? "animate-spin" : ""}`} />
                </IconButton>
                <span className="ml-auto truncate text-[11.5px] text-[var(--agx-ink-3)]">
                  {props.backtesting ? "Replaying…" : props.backtestAt ? `Replayed ${timeAgo(props.backtestAt, now)}` : ""}
                </span>
              </div>
            )}
            <div className="agx-fade-y flex min-h-0 flex-1 flex-col overflow-y-auto py-2">
              {tab === "replay" && (
                <ReplaySummary backtest={backtest} loading={props.backtesting} error={props.backtestError} days={props.days} base={base} onOpenReport={props.onOpenReport} />
              )}
              {tab === "trades" && <TradesList backtest={backtest} days={props.days} base={base} onExplain={props.onExplain} />}
              {tab === "ai" && <ChatPanel messages={props.chat} busy={props.chatBusy} onSend={props.onAsk} onUndo={props.onUndo} />}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

function TitleStats({ stats, now, save }: { stats: StrategyViewProps["stats"]; now: number; save: React.ReactNode }) {
  const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(t).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
  const bits = stats
    ? [
        `Created ${day(stats.createdAt)}`,
        `Rules v${stats.versions}`,
        `${stats.runs} ${stats.runs === 1 ? "run" : "runs"}`,
        `${stats.orders} ${stats.orders === 1 ? "order" : "orders"}`,
        stats.updatedAt && stats.updatedAt !== stats.createdAt ? `Edited ${timeAgo(stats.updatedAt, now)}` : null,
      ].filter(Boolean)
    : [];
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12.5px] tabular-nums text-[var(--agx-ink-3)]">
      {bits.map((b, i) => (
        <span key={b as string}>
          {i > 0 && <span className="mr-1.5">·</span>}
          {b}
        </span>
      ))}
      {save && (
        <span>
          {bits.length > 0 && <span className="mr-1.5">·</span>}
          {save}
        </span>
      )}
    </span>
  );
}

function SaveStatus({ saveState, versionId, onSave }: { saveState: SaveState; versionId: number | null; onSave: () => void }) {
  if (saveState === "saving") return <span className="shrink-0">Saving…</span>;
  if (saveState === "saved") return <span className="shrink-0">Saved{versionId ? ` · v${versionId}` : ""}</span>;
  return (
    <button type="button" onClick={onSave} className="shrink-0 text-[var(--agx-warning)] hover:underline" title="Save a version (⌘S)">
      Not saved · Save ⌘S
    </button>
  );
}

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="agx-pill flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[9px] text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)] disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function MoreMenu({ onReport, onCode, onDownload }: { onReport: () => void; onCode: () => void; onDownload: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  const items: { label: string; Icon: typeof Code2; run: () => void }[] = [
    { label: "Full replay report", Icon: FileBarChart2, run: onReport },
    { label: "Strategy file", Icon: Code2, run: onCode },
    { label: "Download file", Icon: Download, run: onDownload },
  ];
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label="More" onClick={() => setOpen((o) => !o)} className="agx-pill flex h-[34px] w-[34px] items-center justify-center rounded-[9px] text-[var(--agx-ink)]">
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {open && (
        <div className="agx-sheet absolute right-0 z-30 mt-1.5 w-[210px] rounded-[12px] p-1 agx-enter">
          {items.map(({ label, Icon, run }) => (
            <button
              key={label}
              type="button"
              onClick={() => {
                setOpen(false);
                run();
              }}
              className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-2 text-left text-[13px] text-[var(--agx-ink)] hover:bg-black/[0.05]"
            >
              <Icon className="h-3.5 w-3.5 text-[var(--agx-ink-2)]" /> {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
