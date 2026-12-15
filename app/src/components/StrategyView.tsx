import { useEffect, useRef, useState } from "react";
import { Code2, PanelRight, Download, FileBarChart2, MoreHorizontal, Pause, Play, RefreshCw, Sparkles, Square } from "lucide-react";
import type { AgentixStrategyFile, BacktestFill, BacktestResponse, CheckStrategyResult, Deployment, JournalEntry, PaperOrb, ThreadStatus, TimeHorizonDays, TradeExplanation, VisualGraph } from "../types";
import { slugName } from "../lib/blank";
import { baseSymbolOf, plainProblem, strategyTitle } from "../lib/plain";
import { find } from "../lib/tree";
import { useSpotFrame } from "../lib/frame";
import { oneOf, useUrlState } from "../lib/urlState";
import { ChatPanel, type ChatMessage } from "./ChatPanel";
import { FlowCanvas } from "./FlowCanvas";
import { TreeCanvas } from "./TreeCanvas";
import { ReplaySummary, TradesList } from "./ResultsDeck";
import { BlockPanel, JsonPanel, KindMenu } from "./BlockPanel";
import { SetupPanel } from "./SetupPanel";
import { RunsPanel } from "./RunsPanel";
import { addInside, newNode } from "../lib/tree";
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
  /** a hand edit to the file (name, description, later blocks and connectors); checked by the host */
  onEdit: (next: AgentixStrategyFile) => void;
  /** the host's check of the file as it stands */
  check: CheckStrategyResult | null;
  /** installed threads, for the tools a step can call and the rooms it can listen to */
  threads: ThreadStatus[];
  /** this sector's orbs, to say whether a connector's market has a connected account */
  orbs: PaperOrb[];
  /** the saved strategy's id (null for a draft), for its runs */
  strategyId: number | null;
  /** the journal the app has loaded, to read a mission's entries in the Runs tab */
  journal: JournalEntry[];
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

const TABS = ["block", "setup", "replay", "runs", "ai"] as const;
type Tab = (typeof TABS)[number];

export function StrategyView(props: StrategyViewProps) {
  const { strategy, graph, backtest, deployment, saveState } = props;
  const now = useNow();
  const [aiOpen, setAiOpen] = useState(true);
  // the Replay tab shows its summary or its trades
  const [replayView, setReplayView] = useState<"summary" | "trades">("summary");
  const stepless0 = "children" in strategy.tree && strategy.tree.children.length === 0;
  // the canvas view, the panel's tab and the step being edited live in the address, so each can be linked and Back works
  const [tab, setTab] = useUrlState<Tab>("panel", stepless0 ? "block" : "replay", oneOf(TABS));
  // the block being edited; clicking one on the canvas opens the Block tab
  const [selected, setSelected] = useUrlState<string | null>("step", null, (v) => Boolean(find(strategy.tree, v)), "replace");
  const select = (id: string | null) => {
    setSelected(id);
    if (id) {
      setAiOpen(true);
      setTab("block");
    }
  };
  const [canvas, setCanvas] = useUrlState<"tree" | "summary">("view", "tree", oneOf(["tree", "summary"] as const));
  const base = baseSymbolOf(graph);
  const spotRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const titleFrame = useSpotFrame(titleRef);
  const frame = useSpotFrame(spotRef, [aiOpen]);
  const running = Boolean(deployment && ["live", "running"].includes(deployment.status));
  const paused = deployment?.status === "paused";
  const tested = Boolean(backtest);
  // a strategy with no steps yet has nothing to replay
  const stepless = "children" in strategy.tree && strategy.tree.children.length === 0;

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
          title={
            deployment ? (
              <span title={graph.directions || strategy.directions}>{strategyTitle(strategy)}</span>
            ) : (
              <InlineEdit value={strategyTitle(strategy)} label="Strategy name" onCommit={(t) => props.onEdit({ ...strategy, name: slugName(t) })} />
            )
          }
          sub={
            <span className="block">
              {!deployment && (
                <InlineEdit
                  small
                  value={strategy.directions ?? ""}
                  placeholder="Add a description"
                  label="Description"
                  onCommit={(t) => props.onEdit({ ...strategy, directions: t })}
                />
              )}
              <span className="flex flex-wrap items-center gap-x-1.5">
                <TitleStats stats={props.stats} now={now} save={!deployment ? <SaveStatus saveState={saveState} versionId={props.versionId} onSave={props.onSave} /> : null} />
                <NotReady check={props.check} strategy={strategy} />
              </span>
            </span>
          }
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
              <TreeCanvas
                strategy={strategy}
                backtest={backtest}
                frame={frame}
                selected={selected}
                onSelect={select}
                empty={
                  <div className="text-center">
                    <p className="mb-3 text-[13.5px] text-[var(--agx-ink-2)]">No steps yet.</p>
                    <KindMenu
                      label="Add a first step"
                      dark
                      onPick={(k) => {
                        const n = newNode(strategy.tree, k);
                        props.onEdit(addInside(strategy, strategy.tree.id, n));
                        select(n.id);
                      }}
                    />
                  </div>
                }
              />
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
            {canvas === "tree" ? "Click a step to change it" : "Click any number to change it"}
          </div>
        </div>

        {aiOpen && (
          <aside className="agx-tile relative z-[1] flex h-[440px] flex-col rounded-[20px] p-4 lg:h-[calc(100vh-200px)] lg:min-h-[460px]">
            <div className="mb-3">
              <Segmented
                value={tab}
                options={[...TABS]}
                labels={{ block: "Block", setup: "Setup", replay: "Replay", runs: "Runs", ai: "Agent" }}
                onChange={setTab}
              />
            </div>
            {tab === "replay" && (
              <div className="mb-3 flex items-center gap-2">
                <Segmented value={props.days} options={[7, 30, 90] as TimeHorizonDays[]} suffix="d" onChange={props.onChangeDays} />
                <IconButton label="Replay again" onClick={props.onReplay} disabled={props.backtesting || stepless}>
                  <RefreshCw className={`h-4 w-4 ${props.backtesting ? "animate-spin" : ""}`} />
                </IconButton>
                <span className="ml-auto truncate text-[11.5px] text-[var(--agx-ink-3)]">
                  {props.backtesting ? "Replaying…" : props.backtestAt ? `Replayed ${timeAgo(props.backtestAt, now)}` : ""}
                </span>
              </div>
            )}
            <div className="agx-fade-y agx-tile-scroll -mx-4 -mb-4 flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4 pt-2">
              {tab === "replay" && !stepless && backtest && (
                <div className="mb-3">
                  <Segmented
                    value={replayView}
                    options={["summary", "trades"] as ("summary" | "trades")[]}
                    labels={{ summary: "Summary", trades: `Trades ${backtest.fills.length}` }}
                    onChange={setReplayView}
                  />
                </div>
              )}
              {tab === "replay" && replayView === "trades" && !stepless && <TradesList backtest={backtest} days={props.days} base={base} onExplain={props.onExplain} />}
              {tab === "replay" && (replayView === "summary" || stepless) && (
                stepless ? (
                  <p className="text-[13px] leading-relaxed text-[var(--agx-ink-3)]">Add a first step, then replay it on past prices.</p>
                ) : (
                  <ReplaySummary backtest={backtest} loading={props.backtesting} error={props.backtestError} days={props.days} base={base} onOpenReport={props.onOpenReport} />
                )
              )}
              {tab === "block" && <BlockPanel strategy={strategy} selected={selected} check={props.check} threads={props.threads} onEdit={props.onEdit} onSelect={select} />}
              {tab === "setup" && <SetupPanel strategy={strategy} threads={props.threads} orbs={props.orbs} check={props.check} onEdit={props.onEdit} json={<JsonPanel strategy={strategy} onEdit={props.onEdit} />} />}
              {tab === "runs" && <RunsPanel strategyId={props.strategyId} journal={props.journal} />}
              {tab === "ai" && <ChatPanel messages={props.chat} busy={props.chatBusy} onSend={props.onAsk} onUndo={props.onUndo} />}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

/**
 * Text you can click to change in place: Enter or leaving the field keeps it, Escape puts it back.
 * Used for the strategy's name and description while it isn't running.
 */
function InlineEdit({ value, onCommit, label, placeholder, small }: { value: string; onCommit: (v: string) => void; label: string; placeholder?: string; small?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const text = small ? "text-[13.5px] text-[var(--agx-ink-2)]" : "";
  if (!editing)
    return (
      <button
        type="button"
        aria-label={`${label}: ${value || "empty"}. Click to change`}
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
        className={`-mx-1.5 rounded-[8px] px-1.5 text-left transition-colors hover:bg-black/[0.045] ${small ? "w-max max-w-[min(60ch,calc(100vw-48px))] whitespace-normal" : "max-w-full truncate"} ${text} ${value ? "" : "text-[var(--agx-ink-3)]"}`}
      >
        {value || placeholder}
      </button>
    );
  const done = (keep: boolean) => {
    setEditing(false);
    const v = draft.trim();
    if (keep && v && v !== value) onCommit(v);
  };
  return (
    <input
      autoFocus
      aria-label={label}
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") done(true);
        if (e.key === "Escape") done(false);
      }}
      className={`-mx-1.5 w-full min-w-0 rounded-[8px] bg-white/80 px-1.5 outline-none ring-1 ring-[var(--agx-hairline-strong)] focus:ring-[var(--agx-ink)] ${small ? text : "tracking-[-0.03em]"}`}
    />
  );
}

/** What the host's check says is still missing, in plain words: the first two, then how many more. */
function NotReady({ check, strategy }: { check: CheckStrategyResult | null; strategy: AgentixStrategyFile }) {
  if (!check || check.passed) return null;
  const words = [
    ...new Set(
      (check.refusals ?? []).map((r) => {
        if (r.pointer === "/directions") return "add a description";
        if (r.block === "root" && r.pointer === "/tree/children") return "add a first step";
        const n = r.block ? find(strategy.tree, r.block)?.node : undefined;
        const where = n ? `${n.title || n.id.replace(/[_-]+/g, " ")}: ` : "";
        return where + plainProblem(r);
      }),
    ),
  ];
  const shown = words.slice(0, 2).join("; ");
  return (
    <span className="text-[12.5px] text-[var(--agx-warning)]" title={words.join("\n")}>
      <span className="mr-1.5 text-[var(--agx-ink-3)]">·</span>To finish: {shown}
      {words.length > 2 ? `, and ${words.length - 2} more` : ""}
    </span>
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
