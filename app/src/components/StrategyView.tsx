import { useEffect, useRef, useState } from "react";
import { ChevronRight, Code2, PanelRight, Download, FileBarChart2, MoreHorizontal, Pause, Play, Plus, RefreshCw, Sparkles, Square } from "lucide-react";
import type { AgentixStrategyFile, BacktestFill, BacktestResponse, Deployment, TimeHorizonDays, TradeExplanation, VisualGraph } from "../types";
import { baseSymbolOf, strategyTitle } from "../lib/plain";
import { ChatPanel, type ChatMessage } from "./ChatPanel";
import { FlowCanvas } from "./FlowCanvas";
import { TreeCanvas } from "./TreeCanvas";
import { ReplaySummary, TradesList } from "./ResultsDeck";
import { Pill, Segmented, timeAgo, useNow } from "./ui";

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
    <div className="agx-enter">
      {/* One slim bar, like the agentix-full builder */}
      <div className="flex h-11 items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[13.5px]">
          <span className="text-[var(--agx-ink-3)]">Composer</span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--agx-ink-3)]" />
          <h1 className="truncate font-medium text-[var(--agx-ink)]" title={graph.directions || strategy.directions}>
            {strategyTitle(strategy)}
          </h1>
          <SaveStatus deployment={deployment} saveState={saveState} versionId={props.versionId} onSave={props.onSave} />
        </div>
        <span className="hidden text-[11.5px] text-[var(--agx-ink-3)] md:inline">
          {props.backtesting ? "Replaying…" : props.backtestAt ? `Replayed ${timeAgo(props.backtestAt, now)}` : ""}
        </span>
        <Segmented value={props.days} options={[7, 30, 90] as TimeHorizonDays[]} suffix="d" onChange={props.onChangeDays} />
        <IconButton label="Replay" onClick={props.onReplay} disabled={props.backtesting}>
          <RefreshCw className={`h-4 w-4 ${props.backtesting ? "animate-spin" : ""}`} />
        </IconButton>
        <IconButton label={aiOpen ? "Hide panel" : "Show panel"} onClick={() => setAiOpen((o) => !o)} on={aiOpen}>
          <PanelRight className="h-4 w-4" />
        </IconButton>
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
        <MoreMenu onNew={props.onNew} onReport={props.onOpenReport} onCode={props.onOpenCode} onDownload={props.onDownload} />
      </div>

      {/* Canvas + AI */}
      <div className={`mt-2 grid gap-3 ${aiOpen ? "lg:grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
        <div className="relative h-[440px] overflow-hidden rounded-[20px] bg-white/25 lg:h-[calc(100vh-120px)] lg:min-h-[460px]" style={{ boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.5)" }}>
          {canvas === "tree" ? (
            <TreeCanvas strategy={strategy} backtest={backtest} />
          ) : (
            <FlowCanvas graph={graph} backtest={backtest} days={props.days} busy={props.patching || props.backtesting} failed={Boolean(props.backtestError) && !props.backtesting} onPatch={props.onPatch} />
          )}
          <div className="absolute left-3 top-3 z-10">
            <Segmented value={canvas} options={["tree", "summary"] as ("tree" | "summary")[]} labels={{ tree: "Full tree", summary: "Summary" }} onChange={setCanvas} />
          </div>
          {props.patching && (
            <div className="pointer-events-none absolute right-3 top-3 rounded-full bg-white/90 px-2.5 py-1 text-[11.5px] text-[var(--agx-ink-2)] shadow-sm">
              Replaying with the new rules…
            </div>
          )}
          <div className="pointer-events-none absolute bottom-3 right-4 text-[11.5px] text-[var(--agx-ink-3)]">
            {canvas === "tree" ? "Every block of the strategy, in the order Composer runs it" : "Click a number on a card to change it"}
          </div>
        </div>

        {aiOpen && (
          <aside className="agx-tile flex h-[440px] flex-col rounded-[20px] p-4 lg:h-[calc(100vh-120px)] lg:min-h-[460px]">
            <div className="mb-3">
              <Segmented
                value={tab}
                options={["replay", "trades", "ai"] as ("replay" | "trades" | "ai")[]}
                labels={{ replay: "Replay", trades: `Trades${backtest ? ` ${backtest.fills.length}` : ""}`, ai: "Ask AI" }}
                onChange={setTab}
              />
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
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

function SaveStatus({ deployment, saveState, versionId, onSave }: { deployment: Deployment | null; saveState: SaveState; versionId: number | null; onSave: () => void }) {
  if (deployment && ["live", "running"].includes(deployment.status)) return <span className="shrink-0 text-[12.5px] text-[var(--agx-ink-2)]">· Running on paper</span>;
  if (deployment?.status === "paused") return <span className="shrink-0 text-[12.5px] text-[var(--agx-warning)]">· Paused</span>;
  if (saveState === "saving") return <span className="shrink-0 text-[12.5px] text-[var(--agx-ink-3)]">· Saving…</span>;
  if (saveState === "saved") return <span className="shrink-0 text-[12.5px] text-[var(--agx-ink-3)]">· Saved{versionId ? ` v${versionId}` : ""}</span>;
  return (
    <button type="button" onClick={onSave} className="shrink-0 text-[12.5px] text-[var(--agx-warning)] hover:underline" title="Save a version (⌘S)">
      · Unsaved · Save ⌘S
    </button>
  );
}

function IconButton({ label, onClick, disabled, on, children }: { label: string; onClick: () => void; disabled?: boolean; on?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[9px] ${on ? "bg-[var(--agx-ink)] text-white" : "agx-pill text-[var(--agx-ink-2)]"}`}
    >
      {children}
    </button>
  );
}

function MoreMenu({ onNew, onReport, onCode, onDownload }: { onNew: () => void; onReport: () => void; onCode: () => void; onDownload: () => void }) {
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

  const items: { label: string; Icon: typeof Plus; run: () => void }[] = [
    { label: "New strategy", Icon: Plus, run: onNew },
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
        <div className="agx-sheet absolute left-0 z-30 mt-1.5 w-[210px] rounded-[12px] p-1 agx-enter">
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
