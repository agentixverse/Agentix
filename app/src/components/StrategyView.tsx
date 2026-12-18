import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, FlaskConical, Loader2, PanelRight, Pause, Play, Square } from "lucide-react";
import { api } from "../api";
import type { AgentixStrategyFile, BacktestFill, BacktestResponse, CheckStrategyResult, Deployment, JournalEntry, MissionDetailData, PaperOrb, ThreadStatus, TimeHorizonDays, TradeExplanation, VisualGraph } from "../types";
import { isIncompleteDraft, slugName } from "../lib/blank";
import { baseSymbolOf, plainProblem, strategyTitle } from "../lib/plain";
import { find } from "../lib/tree";
import { useSpotFrame } from "../lib/frame";
import { useAgentConversation } from "../lib/useAgentConversation";
import { oneOf, useUrlState } from "../lib/urlState";
import { ChatPanel } from "./ChatPanel";
import { FlowCanvas } from "./FlowCanvas";
import { navigableStepIds, SETUP_ID, TreeCanvas } from "./TreeCanvas";
import { BacktestView } from "./BacktestView";
import { BlockPanel, KindMenu } from "./BlockPanel";
import { JsonEditor } from "./JsonEditor";
import { SetupItemPage, SetupSummary } from "./SetupPanel";
import { addItem, setupItems, type Section } from "../lib/setup";
import { RunsPanel } from "./RunsPanel";
import { MissionInspector } from "./MissionInspector";
import { addInside, newNode } from "../lib/tree";
import { PageTitle, Pill, Segmented, timeAgo, useNow } from "./ui";

export type SaveState = "unsaved" | "saving" | "saved";

interface StrategyViewProps {
  strategy: AgentixStrategyFile;
  graph: VisualGraph | null;
  draftConflict?: { message: string; onReload: () => void } | null;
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
  draftId: string;
  canUndo: boolean;
  onChangeDays: (d: TimeHorizonDays) => void;
  onEnsureReplay: () => void;
  onReplay: () => void;
  onPatch: (inputKey: string, value: number) => void;
  /** a hand edit to the file (name, description, blocks and uses); checked by the host */
  onEdit: (next: AgentixStrategyFile) => Promise<boolean | void> | boolean | void;
  /** the host's check of the file as it stands */
  check: CheckStrategyResult | null;
  /** installed threads, for the tools a step can call and the rooms it can listen to */
  threads: ThreadStatus[];
  /** this sector's orbs, to say whether a handle's market has a connected account */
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
  onDownload: () => void;
  onExplain: (fill: BacktestFill) => Promise<TradeExplanation | null>;
  onUndo: () => void;
}

const TABS = ["details", "ai"] as const;
/** The canvas's pages: the rules (seen as a full tree, a summary or the file's JSON), the backtest, the runs. */
const PAGES = ["rules", "backtest", "missions"] as const;
const VIEWS = ["tree", "summary", "json"] as const;
type Page = (typeof PAGES)[number];
type View = (typeof VIEWS)[number];
type Tab = (typeof TABS)[number];

export function StrategyView(props: StrategyViewProps) {
  const { strategy, graph, backtest, deployment, saveState } = props;
  const now = useNow();
  const studioAgent = useAgentConversation("studio", props.draftId);
  const [aiOpen, setAiOpen] = useState(true);
  // the canvas view, the panel's tab and the step being edited live in the address, so each can be linked and Back works
  const [tab, setTab] = useUrlState<Tab>("panel", "details", oneOf(TABS));
  // the block being edited; clicking one on the canvas opens the Block tab
  const [selected, setSelected] = useUrlState<string | null>("step", null, (v) => v.startsWith(SETUP_ID) || Boolean(find(strategy.tree, v)), "replace");
  const select = (id: string | null) => {
    setSelected(id);
    if (id) {
      setAiOpen(true);
      setTab("details");
    }
  };
  const stepNode = selected && !selected.startsWith(SETUP_ID) ? (find(strategy.tree, selected)?.node ?? null) : null;
  const [page, setPage] = useUrlState<Page>("page", "rules", oneOf(PAGES));
  const [missionId, setMissionId] = useUrlState<string | null>("mission", null, (v) => /^\d+$/.test(v));
  const [missionDetail, setMissionDetail] = useState<MissionDetailData | null>(null);
  useEffect(() => {
    setMissionDetail(null);
  }, [missionId, props.strategyId]);
  const activeMissionDetail =
    missionId !== null &&
    missionDetail !== null &&
    String(missionDetail.id) === missionId &&
    (props.strategyId === null || missionDetail.strategyId === undefined || missionDetail.strategyId === props.strategyId)
      ? missionDetail
      : null;
  const inspectMission = page === "missions" && missionId !== null;
  // how the rules are seen; the last choice sticks for the session, across strategies
  const [view, setView] = useUrlState<View>("view", "tree", oneOf(VIEWS), "push", "rules-view");
  const shown = (v: View) => page === "rules" && view === v;
  const [summarySeen, setSummarySeen] = useState(false);
  useEffect(() => {
    if (shown("summary")) setSummarySeen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, view]);
  const setupKey = selected?.startsWith(`${SETUP_ID}/`) ? selected.slice(SETUP_ID.length + 1) : null;
  const cardIds = useMemo(() => [SETUP_ID, ...navigableStepIds(strategy.tree)], [strategy.tree]);
  const setupKeys = useMemo(() => {
    const it = setupItems(strategy, props.orbs);
    return [...it.uses, ...it.inputs, ...it.rooms].map((x) => x.key);
  }, [strategy, props.orbs]);
  const addSetup = (section: Section) => {
    const added = addItem(strategy, section, props.threads, props.orbs);
    if (!added) return;
    props.onEdit(added.file);
    select(`${SETUP_ID}/${added.key}`);
  };
  const base = baseSymbolOf(graph);
  const spotRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const titleFrame = useSpotFrame(titleRef);
  const frame = useSpotFrame(spotRef, [aiOpen]);
  const running = Boolean(deployment && ["live", "running"].includes(deployment.status));
  const paused = deployment?.status === "paused";
  const tested = Boolean(backtest);
  // a strategy with no steps yet or incomplete draft has nothing to replay
  const stepless = "children" in strategy.tree && strategy.tree.children.length === 0;
  const incomplete = isIncompleteDraft(strategy) || Boolean(props.check?.incomplete);
  const rulesReady = !stepless && !incomplete && (props.check === null || props.check.passed);

  // If the current strategy has no lossless summary graph on initial open, default cleanly to Tree.
  const initGraphChecked = useRef(false);
  useEffect(() => {
    if (!initGraphChecked.current) {
      initGraphChecked.current = true;
      if (!graph && view === "summary") {
        setView("tree");
      }
    }
  }, [graph, view, setView]);

  const runBacktestStep = () => {
    setPage("backtest");
    if (!backtest && !props.backtesting) props.onEnsureReplay();
  };

  useEffect(() => {
    if (studioAgent.busy) {
      setAiOpen(true);
      setTab("ai");
    }
  }, [studioAgent.busy]);

  // Keyboard navigation across cards and within Setup items on the Full tree view.
  useEffect(() => {
    if (page !== "rules" || view !== "tree") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          target.closest('[role="menu"], [role="listbox"], [role="dialog"]'))
      ) {
        return;
      }
      if (e.key === "Escape") {
        if (!selected) return;
        e.preventDefault();
        if (setupKey) select(SETUP_ID);
        else select(null);
        return;
      }
      if (e.key === "Enter" && selected === SETUP_ID && setupKeys.length > 0) {
        const tag = target?.tagName;
        if (tag === "BUTTON" || tag === "A") return;
        e.preventDefault();
        select(`${SETUP_ID}/${setupKeys[0]}`);
        return;
      }
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      if (target?.closest(".react-flow")) target.blur();
      if (!selected) {
        select(e.key === "ArrowLeft" || e.key === "ArrowUp" ? (cardIds[cardIds.length - 1] ?? null) : (cardIds[0] ?? null));
        return;
      }
      if (selected === SETUP_ID) {
        if (e.key === "ArrowDown") {
          if (setupKeys.length > 0) select(`${SETUP_ID}/${setupKeys[0]}`);
          else if (cardIds.length > 1) select(cardIds[1]!);
        } else if (e.key === "ArrowRight" && cardIds.length > 1) {
          select(cardIds[1]!);
        }
        return;
      }
      if (setupKey) {
        const idx = setupKeys.indexOf(setupKey);
        if (idx < 0) return;
        if (e.key === "ArrowDown") {
          if (idx < setupKeys.length - 1) select(`${SETUP_ID}/${setupKeys[idx + 1]}`);
        } else if (e.key === "ArrowUp") {
          if (idx > 0) select(`${SETUP_ID}/${setupKeys[idx - 1]}`);
          else select(SETUP_ID);
        } else if (e.key === "ArrowRight") {
          if (idx < setupKeys.length - 1) select(`${SETUP_ID}/${setupKeys[idx + 1]}`);
          else if (cardIds.length > 1) select(cardIds[1]!);
        } else if (e.key === "ArrowLeft") {
          if (idx > 0) select(`${SETUP_ID}/${setupKeys[idx - 1]}`);
          else select(SETUP_ID);
        }
        return;
      }
      const idx = cardIds.indexOf(selected);
      if (idx < 0) return;
      if ((e.key === "ArrowRight" || e.key === "ArrowDown") && idx < cardIds.length - 1) {
        select(cardIds[idx + 1]!);
      } else if ((e.key === "ArrowLeft" || e.key === "ArrowUp") && idx > 0) {
        select(cardIds[idx - 1]!);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [page, view, selected, setupKey, cardIds, setupKeys]);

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
    <div className="pb-6">
      {/* The same page title as every other page; actions on the right */}
      <div ref={titleRef} className="relative z-20">
        <PageTitle
          title={
            // editable while it runs too: a change saves a new version; the running copy keeps its rules until redeployed
            <InlineEdit value={strategyTitle(strategy)} label="Strategy name" onCommit={(t) => props.onEdit({ ...strategy, name: slugName(t) })} />
          }
          sub={
            <span className="block">
              <span className="flex flex-wrap items-center gap-x-1.5">
                <TitleStats
                  stats={props.stats}
                  strategyId={props.strategyId}
                  onPickVersion={(file) => props.onEdit(file)}
                  now={now}
                  save={<SaveStatus saveState={saveState} versionId={props.versionId} onSave={props.onSave} />}
                />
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
              ) : tested ? (
                <Pill onClick={props.onStart} dark disabled={props.backtesting}>
                  <Play className="h-3.5 w-3.5" /> Deploy to paper
                </Pill>
              ) : props.backtesting ? (
                <Pill onClick={() => setPage("backtest")} dark>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Backtesting…
                </Pill>
              ) : (
                <Pill
                  onClick={runBacktestStep}
                  dark
                  disabled={!rulesReady}
                  title={rulesReady ? `Test these rules on ${props.days} days of real prices before deploying` : "Finish the rules first"}
                >
                  <FlaskConical className="h-3.5 w-3.5" /> Backtest rules
                </Pill>
              )}
              <IconButton label={aiOpen ? "Hide side panel" : "Show side panel"} onClick={() => setAiOpen((o) => !o)}>
                <PanelRight className="h-4 w-4" />
              </IconButton>
            </>
          }
        />
      </div>

      {/* Draft CAS conflict banner */}
      {props.draftConflict && (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--agx-warning-soft)] px-3.5 py-2 text-[12.5px] text-[var(--agx-warning)]"
        >
          <span>{props.draftConflict.message}</span>
          <button
            type="button"
            onClick={props.draftConflict.onReload}
            className="agx-pill-dark h-7 rounded-[8px] px-3 text-[12px] font-medium"
          >
            Reload latest
          </button>
        </div>
      )}

      {/* Canvas + agent */}
      <div className={`mt-5 grid gap-3 ${aiOpen ? "lg:grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
        <div ref={spotRef} className="relative h-[520px] lg:h-[calc(100dvh-192px)] lg:min-h-[580px]">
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
            {/* both canvases stay mounted once seen, only hidden, so each keeps where you panned and zoomed */}
            {frame && (
              <div className={`absolute inset-0 ${shown("tree") ? "" : "pointer-events-none invisible opacity-0"}`}>
              <TreeCanvas
                strategy={strategy}
                backtest={backtest}
                frame={frame}
                selected={selected}
                onSelect={select}
                orbs={props.orbs}
                onAddSetup={addSetup}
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
              </div>
            )}
            {frame && summarySeen && graph && (
              <div className={`absolute inset-0 ${shown("summary") ? "" : "pointer-events-none invisible opacity-0"}`}>
                <FlowCanvas
                  strategy={strategy}
                  graph={graph}
                  backtest={backtest}
                  days={props.days}
                  busy={props.patching || props.backtesting}
                  failed={Boolean(props.backtestError) && !props.backtesting}
                  onPatch={props.onPatch}
                  onOpenTree={() => setView("tree")}
                  frame={frame}
                />
              </div>
            )}
          </div>
          {page === "rules" && view === "summary" && !graph && (
            <div className="absolute inset-0 flex items-center justify-center pt-[104px] sm:pt-[56px]">
              <div className="agx-tile max-w-md rounded-[20px] p-6 text-center">
                <h3 className="text-[15px] font-medium text-[var(--agx-ink)]">
                  {incomplete ? "Draft is incomplete" : "Summary flow unavailable for this strategy"}
                </h3>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--agx-ink-2)]">
                  {incomplete
                    ? "Add a description and steps in Full tree or JSON to build your strategy."
                    : "This strategy uses advanced Composer structure (multiple entries, parallel branches, non-spot calls, or custom tools) that cannot be losslessly reduced to a 3-stage flow. Edit it authoritatively in Full tree or JSON."}
                </p>
                <div className="mt-4 flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setView("tree")}
                    className="agx-pill-dark h-8 rounded-[9px] px-3.5 text-[12.5px] font-medium"
                  >
                    Open Full tree
                  </button>
                  <button
                    type="button"
                    onClick={() => setView("json")}
                    className="agx-pill h-8 rounded-[9px] px-3.5 text-[12.5px] text-[var(--agx-ink)]"
                  >
                    Open JSON
                  </button>
                </div>
              </div>
            </div>
          )}
          {page === "rules" && view === "json" && (
            <div className="absolute inset-0 flex flex-col pt-[104px] sm:pt-[56px]">
              <div className="agx-tile flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px]">
                <JsonEditor
                  label="Strategy file as JSON"
                  value={strategy}
                  check={(v) => (v && typeof v === "object" && "tree" in v ? null : "a strategy file needs at least a tree")}
                  onApply={props.onEdit}
                />
              </div>
            </div>
          )}
          {page === "missions" && (
            <div className="absolute inset-0 flex flex-col pt-[56px]">
              <div className="agx-tile flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[20px]">
                <RunsPanel
                  strategyId={props.strategyId}
                  journal={props.journal}
                  missionId={missionId}
                  onSelectMission={setMissionId}
                  onDetail={setMissionDetail}
                />
              </div>
            </div>
          )}
          {page === "backtest" && (
            <BacktestView
              backtest={backtest}
              check={props.check}
              loading={props.backtesting}
              error={props.backtestError}
              at={props.backtestAt}
              days={props.days}
              base={base}
              stepless={stepless}
              onChangeDays={props.onChangeDays}
              onReplay={props.onReplay}
              onApplySweep={(row) => row.paramKey && row.paramValue !== undefined && props.onPatch(row.paramKey, Number(row.paramValue))}
              onExplain={props.onExplain}
            />
          )}
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-wrap items-center justify-between gap-2">
            <div className="pointer-events-auto">
              <Segmented value={page} options={[...PAGES]} labels={{ rules: "Rules", backtest: "Backtest", missions: "Missions" }} onChange={setPage} />
            </div>
            {page === "rules" && (
              <div className="pointer-events-auto">
                <Segmented value={view} options={[...VIEWS]} labels={{ tree: "Full tree", summary: "Summary", json: "JSON" }} onChange={setView} />
              </div>
            )}
          </div>
          <div className="absolute right-3 top-14 z-10 flex items-center gap-2">
            {props.patching && (
              <span className="pointer-events-none rounded-full bg-white/90 px-2.5 py-1 text-[11.5px] text-[var(--agx-ink-2)] shadow-sm">Replaying the new rules…</span>
            )}
          </div>
          {page === "rules" && view !== "json" && (
            <div className="pointer-events-none absolute bottom-3 right-4 text-[11.5px] text-[var(--agx-ink-3)]">
              {view === "tree" ? "Click a card or item · Arrow keys to move" : graph ? "Click any number to change it" : "Full tree and JSON are authoritative"}
            </div>
          )}
        </div>

        {aiOpen && (
          <aside className="agx-tile relative z-[1] mb-4 flex min-h-[480px] min-w-0 flex-col rounded-[20px] p-4 lg:mb-0 lg:h-[calc(100dvh-192px)] lg:min-h-[580px]">
            {inspectMission ? (
              <div className="-m-4 flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px]">
                <MissionInspector key={missionId} missionId={missionId} detail={activeMissionDetail} now={now} />
              </div>
            ) : (
              <>
                <div className="mb-3">
                  <Segmented
                    value={tab}
                    options={[...TABS]}
                    labels={{ details: "Details", ai: "Agent" }}
                    onChange={setTab}
                  />
                </div>
                <div className="agx-fade-y agx-tile-scroll -mx-4 -mb-4 flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4 pt-2">
                  {tab === "details" &&
                    (stepNode ? (
                      <BlockPanel
                        strategy={strategy}
                        selected={stepNode.id}
                        check={props.check}
                        threads={props.threads}
                        onEdit={props.onEdit}
                        onSelect={select}
                        onBack={() => select(null)}
                      />
                    ) : setupKey ? (
                      <SetupItemPage
                        strategy={strategy}
                        itemKey={setupKey}
                        threads={props.threads}
                        orbs={props.orbs}
                        check={props.check}
                        onEdit={props.onEdit}
                        onOpen={(k) => select(`${SETUP_ID}/${k}`)}
                        onBack={() => select(SETUP_ID)}
                        onStep={(id) => select(id)}
                      />
                    ) : (
                      <SetupSummary
                        strategy={strategy}
                        orbs={props.orbs}
                        check={props.check}
                        editable
                        onEdit={props.onEdit}
                        onOpen={(k) => select(`${SETUP_ID}/${k}`)}
                        onDownload={props.onDownload}
                      />
                    ))}
                  {tab === "ai" && (
                    <ChatPanel
                      messages={studioAgent.messages}
                      partialText={studioAgent.partialText}
                      tools={studioAgent.tools}
                      busy={studioAgent.busy}
                      configured={studioAgent.configured}
                      runFailure={studioAgent.runFailure}
                      error={studioAgent.error}
                      canUndo={props.canUndo}
                      onUndo={props.onUndo}
                      onAbort={studioAgent.abort}
                      onContinue={studioAgent.continueRun}
                      create={stepless}
                      suggestions={page === "backtest" ? ["Explain this backtest", "How much did fees cost?"] : page === "missions" ? ["Which version is running?", "Have any orders filled?"] : [selected ? "Explain this step" : "Explain the entry rule", "How is my position protected?"]}
                      onSend={(text, mode) =>
                        studioAgent.submit(text, mode, {
                          tab: page,
                          panel: page === "rules" ? view : undefined,
                          selectedStep: page === "rules" ? selected ?? undefined : undefined,
                        })
                      }
                    />
                  )}
                </div>
              </>
            )}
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
        title={value || placeholder}
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
        className={`agx-inline -mx-1.5 rounded-[8px] px-1.5 text-left transition-colors hover:bg-black/[0.045] ${small ? "w-max max-w-[min(60ch,calc(100vw-48px))] whitespace-normal" : "max-w-full truncate"} ${text} ${value ? "" : "text-[var(--agx-ink-3)]"}`}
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
      className={`-mx-1.5 w-full min-w-0 rounded-[8px] bg-black/[0.045] px-1.5 outline-none ${small ? text : "tracking-[-0.03em]"}`}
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

function VersionPicker({
  strategyId,
  count,
  now,
  onPick,
}: {
  strategyId: number;
  count: number;
  now: number;
  onPick: (file: AgentixStrategyFile) => void;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<{ versionId: number; versionNumber: number; createdAt: number; strategy: AgentixStrategyFile }[] | null>(null);
  const [loading, setLoading] = useState(false);
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    api
      .strategyVersions(strategyId)
      .then((r) => alive && setItems(r.versions))
      .catch(() => alive && setItems([]))
      .finally(() => alive && setLoading(false));
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => {
      alive = false;
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open, strategyId]);

  if (count <= 1) return <>Rules v{count}</>;

  return (
    <span ref={box} className="relative inline-block">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-0.5 rounded-[6px] px-1 -mx-1 hover:bg-black/[0.05] hover:text-[var(--agx-ink)]"
        title="View or load an earlier saved version"
      >
        Rules v{count}
        <ChevronDown className="h-3 w-3" />
      </button>
      {open && (
        <div role="menu" className="agx-sheet agx-enter absolute left-0 top-[calc(100%+6px)] z-30 w-[230px] rounded-[12px] p-1.5 text-left">
          <p className="px-2 pb-1 pt-0.5 text-[11px] text-[var(--agx-ink-3)]">Saved versions (loads as draft)</p>
          {loading ? (
            <p className="px-2 py-1.5 text-[12px] text-[var(--agx-ink-3)]">Loading…</p>
          ) : !items || items.length === 0 ? (
            <p className="px-2 py-1.5 text-[12px] text-[var(--agx-ink-3)]">No versions found.</p>
          ) : (
            <ul className="max-h-[220px] space-y-0.5 overflow-y-auto">
              {items.map((v, idx) => (
                <li key={v.versionId}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onPick(v.strategy);
                      setOpen(false);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-[12px] text-[var(--agx-ink)] hover:bg-black/[0.05]"
                  >
                    <span className="font-medium">
                      v{v.versionNumber}
                      {idx === 0 ? <span className="ml-1 font-normal text-[var(--agx-ink-3)]">latest</span> : null}
                    </span>
                    <span className="text-[11px] tabular-nums text-[var(--agx-ink-3)]">{timeAgo(v.createdAt, now)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </span>
  );
}

function TitleStats({
  stats,
  strategyId,
  onPickVersion,
  now,
  save,
}: {
  stats: StrategyViewProps["stats"];
  strategyId: number | null;
  onPickVersion: (file: AgentixStrategyFile) => void;
  now: number;
  save: React.ReactNode;
}) {
  const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(t).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
  const bits: { key: string; node: React.ReactNode }[] = stats
    ? [
        { key: "created", node: `Created ${day(stats.createdAt)}` },
        {
          key: "versions",
          node: strategyId !== null ? <VersionPicker strategyId={strategyId} count={stats.versions} now={now} onPick={onPickVersion} /> : `Rules v${stats.versions}`,
        },
        { key: "runs", node: `${stats.runs} ${stats.runs === 1 ? "deployment" : "deployments"}` },
        { key: "orders", node: `${stats.orders} ${stats.orders === 1 ? "order" : "orders"}` },
        ...(stats.updatedAt && stats.updatedAt !== stats.createdAt ? [{ key: "edited", node: `Edited ${timeAgo(stats.updatedAt, now)}` }] : []),
      ]
    : [];
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12.5px] tabular-nums text-[var(--agx-ink-3)]">
      {bits.map((b, i) => (
        <span key={b.key}>
          {i > 0 && <span className="mr-1.5">·</span>}
          {b.node}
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

