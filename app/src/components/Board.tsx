import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useSpotFrame } from "../lib/frame";
import { ArrowUp, CalendarDays, ChevronDown, Loader2, Pause, Play, RotateCcw, Square, Trash2 } from "lucide-react";
import { RangeCalendar, type DateRange } from "./RangeCalendar";
import { api } from "../api";
import type { Deployment, JournalEntry, MissionResult } from "../types";
import { journalSentence, strategyTitle } from "../lib/plain";
import { useAgentConversation } from "../lib/useAgentConversation";
import type { HomeStrategy, ReplayState } from "./BuildHome";
import { MarkdownMessage } from "./MarkdownMessage";
import { EmptyState, PageTitle, Pill, Segmented, clockTime, timeAgo, useNow } from "./ui";

type Sort = "recent" | "name" | "orders";

/** One run: a single deploy of one version, and what its missions wrote to the journal. */
export interface StrategyRun {
  deployment: Deployment;
  feed: JournalEntry[];
  orbName?: string;
}

/**
 * A strategy is a container. Its id stays; its content changes version by version;
 * each deploy is one run. `deployment` is the run going on now, if any.
 */
export interface BoardColumn extends HomeStrategy {
  runs: StrategyRun[];
}

const LIVE = ["live", "running", "starting"];
const ACTIVE = ["live", "running", "starting", "paused", "awaiting_approval", "winding_down"];

const ms = (at: string | number | undefined) => Number(new Date(at ?? 0));

/** One column per strategy, showing its latest run. Earlier runs are on the strategy's Missions page. */
export function StrategiesBoard(props: {
  columns: BoardColumn[];
  sectorId: string;
  loading: boolean;
  replays: Record<string, ReplayState>;
  onOpen: (c: BoardColumn) => void;
  onPause: (d: Deployment) => void;
  onResume: (d: Deployment) => void;
  onStop: (d: Deployment) => void;
  onDelete: (c: BoardColumn) => void;
  onNew: () => void;
}) {
  const now = useNow(10_000);
  const [sort, setSort] = useState<Sort>("recent");
  const spotRef = useRef<HTMLDivElement>(null);
  const frame = useSpotFrame(spotRef, [props.loading, props.columns.length]);

  // Use the same valued results as the inspector, including missions older
  // than the journal page and trades with more than one currency.
  const [results, setResults] = useState<MissionResult[]>([]);
  const event = Math.max(0, ...props.columns.map(c => c.runs[0]?.feed[0]?.seq ?? 0));
  const holding = results.some(m => m.state === "live" || m.state === "closing");
  useEffect(() => {
    if (props.loading || !props.sectorId) return;
    let live = true;
    let timer: number | undefined;
    const refresh = async () => {
      try {
        const r = await api.boardResults();
        if (live && r.sectorId === props.sectorId) setResults(r.missions);
      } catch {
        if (live) setResults([]);
      } finally {
        if (live && holding) timer = window.setTimeout(refresh, 30_000);
      }
    };
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [props.sectorId, props.loading, event, holding]);

  const columns = useMemo(() => {
    const last = (c: BoardColumn) =>
      Math.max(ms(c.runs[0]?.feed[0]?.at), ms(c.runs[0]?.deployment.createdAt), c.saved?.updatedAt ?? c.saved?.createdAt ?? 0);
    const orders = (c: BoardColumn) => c.runs.reduce((n, r) => n + (r.deployment.fillsCount ?? 0), 0);
    const out = [...props.columns];
    if (sort === "name") out.sort((a, b) => strategyTitle(a.strategy).localeCompare(strategyTitle(b.strategy)));
    else if (sort === "orders") out.sort((a, b) => orders(b) - orders(a));
    else out.sort((a, b) => last(b) - last(a));
    return out;
  }, [props.columns, sort]);

  return (
    <div>
      <PageTitle
        title="Strategies"
        sub="One column per strategy, with its latest run and what it did. Several can run at once."
        right={
          props.columns.length > 1 ? (
            <Segmented value={sort} options={["recent", "name", "orders"] as Sort[]} labels={{ recent: "Latest", name: "Name", orders: "Orders" }} onChange={setSort} />
          ) : undefined
        }
      />
      {props.loading ? (
        <p className="mt-6 text-[13px] text-[var(--agx-ink-3)]">Loading strategies…</p>
      ) : columns.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="No strategies yet"
            body="Press + to start one. Once you save or deploy it, it gets a column here."
            action={<Pill dark onClick={props.onNew}>New strategy</Pill>}
          />
        </div>
      ) : (
        // The scroller runs to the window's edges, so its scrollbar sits on the page's bottom edge
        // the way the page's own scrollbar sits on its right edge. Columns keep their place.
        <>
          <div ref={spotRef} className="mt-5" />
          <div className="agx-fade-x agx-board flex gap-8 overflow-x-auto" style={boardBleed(frame, spotRef.current)}>
            {columns.map((c) => (
              <Column key={c.key} {...props} results={results.filter(m => m.deploymentId === c.runs[0]?.deployment.id)} c={c} now={now} replay={props.replays[c.strategy.name]} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Stretch the scroller to the window's left, right and bottom edges, at every width. */
function boardBleed(frame: ReturnType<typeof useSpotFrame>, spot: HTMLElement | null): React.CSSProperties | undefined {
  if (!frame) return undefined;
  const main = spot?.closest("main");
  return {
    marginLeft: -frame.left,
    marginRight: -frame.right,
    paddingLeft: frame.left,
    paddingRight: frame.right,
    // down to the window's bottom; a screen too short for the columns grows the page instead (min-height in .agx-board)
    height: frame.height - (frame.top + window.scrollY),
    marginBottom: main ? -parseFloat(getComputedStyle(main).paddingBottom) : 0, // the page's bottom padding would add a scroll
  };
}

function Column({
  c,
  results,
  now,
  replay,
  onOpen,
  onPause,
  onResume,
  onStop,
  onDelete,
}: {
  c: BoardColumn;
  results: MissionResult[];
  now: number;
  replay: ReplayState | undefined;
  onOpen: (c: BoardColumn) => void;
  onPause: (d: Deployment) => void;
  onResume: (d: Deployment) => void;
  onStop: (d: Deployment) => void;
  onDelete: (c: BoardColumn) => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [busyMode, setBusyMode] = useState<"steer" | "followUp">("steer");
  const [sendError, setSendError] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  // What the feed shows: the latest mission, or the days picked on the calendar. A new run starts on its latest mission.
  const [range, setRange] = useState<DateRange | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  // the bar turns into its mini state once the details (with the action buttons) have gone under it
  // a quiet down arrow while more of the column sits below the fold (agentix-full's missions-in-sidebar cue)
  const [more, setMore] = useState(false);
  const onScroll = () => {
    const el = scrollRef.current, details = detailsRef.current;
    if (!el || !details) return;
    setStuck(el.scrollTop >= details.offsetTop + details.offsetHeight - 8);
    setMore(left(el) > 8);
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setMore(left(el) > 8));
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
  }, []);
  const scrollDown = () => {
    const el = scrollRef.current;
    if (!el) return;
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ top: Math.max(120, Math.round(el.clientHeight * 0.45)), behavior: calm ? "auto" : "smooth" });
  };

  const latest = c.runs[0];
  // the board shows each strategy's latest run; every earlier one is on the strategy's Missions page
  const run = latest;
  const versionNow = c.saved?.versionId;
  const d = run?.deployment;
  const current = d && ACTIVE.includes(d.status);
  const live = d && LIVE.includes(d.status);
  const paused = d?.status === "paused";

  const state = !d ? "Undeployed" : live ? "Running" : paused ? "Paused" : d.status === "winding_down" ? "Stopping" : d.status === "awaiting_approval" ? "Waiting for approval" : d.status === "failed" ? "Failed" : "Stopped";
  const missions = results.length || (run ? new Set(run.feed.map(e => e.missionId).filter(Boolean)).size : 0);
  const latestResult = results.find(m => m.state !== "closed") ?? results[0];
  const latestMission = latestResult?.id ?? run?.feed[0]?.missionId;
  const activeMissionId = latestMission;
  const missionAgent = useAgentConversation("mission", activeMissionId ?? null);
  const traded = results.filter(m => m.hasFills);
  const open = traded.some(m => m.state !== "closed");
  const totals = traded.map(m => m.state === "closed" ? m.realizedUsd : m.unrealizedUsd);
  const realized = totals.length && totals.every(x => x !== undefined) ? totals.reduce<number>((n, x) => n + (x ?? 0), 0) : undefined;
  const day0 = startOfDay;
  const shown = !run
    ? []
    : range?.from
      ? inRange(run.feed, range)
      : run.feed.filter((e) => e.missionId === latestMission);
  useEffect(() => {
    setRange(undefined);
    setPicking(false);
  }, [run?.deployment.id]);
  const shownMissions = new Set(shown.map((e) => e.missionId)).size;
  const activeDays = useMemo(() => [...new Set((run?.feed ?? []).map((e) => day0(ms(e.at))))].map((t) => new Date(t)), [run]);
  const shortDay = (t: Date) => t.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const viewLabel = range?.from
    ? range.to && day0(range.to) !== day0(range.from)
      ? `${shortDay(range.from)} – ${shortDay(range.to)}`
      : shortDay(range.from)
    : "Latest mission";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || !activeMissionId || sending) return;
    setSending(true);
    setSendError("");
    try {
      const mode = missionAgent.busy ? busyMode : "input";
      await missionAgent.submit(t, mode);
      setText("");
      requestAnimationFrame(() => {
        const el = scrollRef.current;
        if (el) el.scrollTop += left(el);
      });
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not send message.");
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="agx-tile relative flex min-h-[27.5rem] w-[340px] shrink-0 flex-col overflow-hidden rounded-[18px]">
      {/* The card's top scrolls away with its activity. The name stays pinned; once the details have
          gone under it, the pinned bar swaps the rules line for the essentials and the actions. */}
      {/* Pinned bar, above the scroll so it spans the card edge to edge. Scrolled, it turns two-tone like an orb card: the name and actions on the card,
          the run's state in a tinted strip under a hairline. Same height either way, so nothing jumps. */}
      <div ref={barRef} className={`agx-col-bar relative z-[2] shrink-0 ${stuck ? "agx-col-bar-stuck" : ""}`}>
        <div className="relative px-4 pt-4">
          <button type="button" onClick={() => onOpen(c)} className={`block min-w-0 max-w-full text-left transition-[padding] duration-200 ${stuck ? "pr-28" : ""}`}>
            <h2 className="truncate text-[15px] text-[var(--agx-ink)] hover:underline" title={strategyTitle(c.strategy)}>
              {strategyTitle(c.strategy)}
            </h2>
          </button>
          <div className={`agx-swap absolute right-4 top-2.5 flex items-center gap-1 ${stuck ? "" : "agx-swap-out"}`} aria-hidden={!stuck}>
            {live && d && <MiniButton label="Pause" tab={stuck} onClick={() => onPause(d)} icon={<Pause className="h-3.5 w-3.5" />} />}
            {paused && d && <MiniButton label="Resume" tab={stuck} onClick={() => onResume(d)} icon={<Play className="h-3.5 w-3.5" />} />}
            {current && d && <MiniButton label="Stop" danger tab={stuck} onClick={() => onStop(d)} icon={<Square className="h-3 w-3" />} />}
            <button type="button" tabIndex={stuck ? 0 : -1} onClick={() => onOpen(c)} className="agx-pill-dark h-7 rounded-[8px] px-2.5 text-[12px] font-medium">
              Open
            </button>
          </div>
        </div>
        <div className="agx-col-strip mt-1.5 grid border-y px-4 py-1 text-[12px]">
          <p className={`agx-swap col-start-1 row-start-1 -translate-y-[7px] truncate text-[var(--agx-ink-3)] ${stuck ? "agx-swap-out" : ""}`} aria-hidden={stuck}>
            {/* one line for where the strategy stands; scrolled, it swaps for the run's counts */}
            {d ? (
              <>
                <span className="font-medium text-[var(--agx-ink)]">{state}</span> · created {timeAgo(d.createdAt, now)}
              </>
            ) : (
              <span className="font-medium text-[var(--agx-ink)]">Undeployed</span>
            )}
            {!c.saved ? " · Not saved" : d ? "" : ` · edited ${timeAgo(c.saved.updatedAt ?? c.saved.createdAt, now)}`}
            {c.runs.length > 1 ? ` · ${c.runs.length} runs` : ""}
          </p>
          <p className={`agx-swap col-start-1 row-start-1 truncate text-[var(--agx-ink-2)] ${stuck ? "" : "agx-swap-out"}`} aria-hidden={!stuck}>
            <span className="font-medium text-[var(--agx-ink)]">{state}</span>
            {d ? ` · ${d.fillsCount ?? 0} orders · ${missions} ${missions === 1 ? "mission" : "missions"}` : ""}
          </p>
        </div>
      </div>

      <div ref={scrollRef} onScroll={onScroll} className="agx-fade-y agx-col-scroll relative min-h-0 flex-1 overflow-y-auto">
        <div ref={detailsRef} className="border-b border-[var(--agx-hairline)] px-4 pb-3 pt-1.5">
          {d && current && versionNow !== undefined && d.versionId !== undefined && d.versionId !== versionNow && (
            <p className="mb-3 text-[12px] leading-relaxed text-[var(--agx-warning)]">Rules v{c.saved?.versionCount} is newer than what runs here. Deploy again to use it.</p>
          )}

          <dl className="grid grid-cols-3 gap-1.5">
            <Stat label="Orders" value={d ? String(d.fillsCount ?? 0) : "—"} />
            <Stat
              label={open ? "P&L · incl. open" : "Realized P&L"}
              value={realized === undefined ? "—" : signedUsd(realized)}
              tone={realized}
              title={realized === undefined ? "No priced result yet" : "P&L across this deployment’s missions"}
            />
            <Stat
              label="Replay 30d"
              value={!replay ? "—" : replay.state === "loading" ? "…" : replay.state === "error" ? "Failed" : `${replay.ret >= 0 ? "+" : ""}${replay.ret.toFixed(2)}%`}
              title={replay?.state === "error" ? replay.error : replay?.state === "done" && replay.hold !== undefined ? `Just holding: ${replay.hold.toFixed(2)}%` : "The latest rules, tested on the last 30 days"}
            />
          </dl>

          <div className="mt-3 flex gap-1.5">
            <Pill dark onClick={() => onOpen(c)}>Open</Pill>
            <div className="ml-auto flex gap-0.5">
              {live && d && <IconButton label="Pause" onClick={() => onPause(d)} icon={<Pause className="h-3.5 w-3.5" />} />}
              {paused && d && <IconButton label="Resume" onClick={() => onResume(d)} icon={<Play className="h-3.5 w-3.5" />} />}
              {current && d && <IconButton label="Stop" title="Stop and sell what it holds" danger onClick={() => onStop(d)} icon={<Square className="h-3 w-3" />} />}
              {c.saved && !c.deployment && (
                <IconButton label={`Delete ${strategyTitle(c.strategy)}`} title="Delete this strategy" danger onClick={() => onDelete(c)} icon={<Trash2 className="h-3.5 w-3.5" />} />
              )}
            </div>
          </div>
        </div>

        <div className="p-3">
          {!run ? (
            <p className="px-1 py-2 text-[12.5px] leading-relaxed text-[var(--agx-ink-3)]">No runs yet.</p>
          ) : run.feed.length === 0 ? (
            <p className="px-1 py-2 text-[12.5px] leading-relaxed text-[var(--agx-ink-3)]">Nothing yet. Checks, orders and blocked orders show up here as they happen.</p>
          ) : (
            <>
              {/* one mission at a time; pick days on the calendar to read more */}
              <div className="mb-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setPicking((v) => !v)}
                  aria-expanded={picking}
                  className="relative -mx-1.5 -my-1 inline-flex items-center gap-1.5 rounded-[8px] px-1.5 py-1 text-[12px] text-[var(--agx-ink)] transition-colors hover:bg-black/[0.045] focus-visible:z-[2]"
                >
                  <CalendarDays className="-ml-[1.75px] h-3.5 w-3.5 text-[var(--agx-ink-2)]" />
                  {viewLabel}
                </button>
                {range?.from && (
                  <span className="truncate text-[11.5px] text-[var(--agx-ink-3)]">
                    {shownMissions} {shownMissions === 1 ? "mission" : "missions"}
                  </span>
                )}
              </div>
              {shown.length === 0 ? (
                <p className="px-1 py-2 text-[12.5px] leading-relaxed text-[var(--agx-ink-3)]">Nothing happened on these days.</p>
              ) : (
                <MissionFeed results={results} scroller={scrollRef} entries={shown} now={now} open={(live || paused) && latestMission ? { id: latestMission, word: paused ? "Paused" : "Running" } : undefined} />
              )}
            </>
          )}
        </div>
        {more && (
          <div className="agx-enter pointer-events-none sticky bottom-2 z-[3] flex h-0 items-end justify-center">
            <button
              type="button"
              tabIndex={-1}
              onClick={scrollDown}
              aria-label="Scroll down for more"
              className="pointer-events-auto grid h-6 w-6 place-items-center rounded-full bg-white/90 text-[var(--agx-ink-2)] shadow-[0_1px_3px_rgba(0,0,0,0.12)] ring-1 ring-black/[0.06] backdrop-blur-sm transition-[color,transform] duration-150 hover:text-[var(--agx-ink)] active:scale-[0.94]"
            >
              <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
            </button>
          </div>
        )}
      </div>

      {picking && run && (
        <RangeSheet
          range={range}
          onApply={(r) => {
            setRange(r);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
          days={activeDays}
          now={now}
          count={(r) => new Set(inRange(run.feed, r).map((e) => e.missionId)).size}
        />
      )}

      {activeMissionId && !range?.from && (
        <div className="border-t border-[var(--agx-hairline)] p-2.5">
          {(missionAgent.busy || missionAgent.partialText || missionAgent.tools.length > 0) && (
            <div className="mb-2 space-y-1 rounded-[10px] bg-black/[0.03] px-2.5 py-1.5 text-[12px] text-[var(--agx-ink)]">
              {missionAgent.tools.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {missionAgent.tools.map((slot) => (
                    <span
                      key={slot.callId || slot.taskId}
                      className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-[10.5px] text-[var(--agx-ink-2)]"
                    >
                      {(slot.status === "pending" || slot.status === "running") && (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      )}
                      {slot.toolName.replace(/_/g, " ")}
                    </span>
                  ))}
                </div>
              )}
              {missionAgent.partialText ? (
                <div className="max-h-28 overflow-hidden">
                  <MarkdownMessage content={missionAgent.partialText} compact streaming={missionAgent.busy} />
                </div>
              ) : (
                missionAgent.busy && (
                  <p className="flex items-center gap-1.5 text-[11.5px] text-[var(--agx-ink-2)]">
                    <Loader2 className="h-3 w-3 animate-spin" /> Working…
                  </p>
                )
              )}
            </div>
          )}
          {missionAgent.runFailure && !missionAgent.busy && (
            <div className="mb-1.5 flex items-center justify-between gap-2 rounded-[8px] bg-red-50/80 px-2 py-1 text-[11px] text-[var(--agx-negative)]">
              <span className="truncate">
                {missionAgent.runFailure.detail ?? `Run failed (${missionAgent.runFailure.reason}).`}
              </span>
              {missionAgent.runFailure.retryable && (
                <button
                  type="button"
                  onClick={() => void missionAgent.continueRun()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10.5px] font-medium text-[var(--agx-ink)]"
                >
                  <RotateCcw className="h-2.5 w-2.5" /> Retry
                </button>
              )}
            </div>
          )}
          {(sendError || missionAgent.error) && (
            <p role="alert" className="mb-1.5 px-1 text-[11px] text-[var(--agx-negative)]">
              {sendError || missionAgent.error}
            </p>
          )}
          <form onSubmit={submit}>
            <div className="flex items-center gap-1.5 rounded-[12px] bg-white/70 px-2.5 py-1.5">
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                disabled={sending}
                placeholder={
                  missionAgent.busy
                    ? busyMode === "steer"
                      ? "Steer active run…"
                      : "Queue follow-up…"
                    : `Ask about Mission #${activeMissionId}…`
                }
                title={`Ask the scout about Mission #${activeMissionId}`}
                aria-label={`Message Mission #${activeMissionId}`}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--agx-ink)] placeholder:text-[var(--agx-ink-3)] focus-visible:outline-none"
              />
              {missionAgent.busy && (
                <>
                  <button
                    type="button"
                    onClick={() => setBusyMode(busyMode === "steer" ? "followUp" : "steer")}
                    className="rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--agx-ink-2)]"
                    title="Toggle between Steer and Follow-up"
                  >
                    {busyMode === "steer" ? "Steer" : "Follow-up"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void missionAgent.abort()}
                    aria-label="Stop"
                    title="Stop active run"
                    className="flex h-7 items-center gap-1 rounded-[8px] border border-[var(--agx-hairline-strong)] bg-white px-1.5 text-[11px] font-medium text-[var(--agx-ink)]"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                  </button>
                </>
              )}
              <button
                type="submit"
                disabled={!text.trim() || sending}
                aria-label={`Send message to Mission #${activeMissionId}`}
                className="agx-pill-dark flex h-7 w-7 items-center justify-center rounded-[8px] disabled:opacity-40"
              >
                {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUp className="h-3.5 w-3.5" />}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

const startOfDay = (t: number | Date) => new Date(new Date(t).toDateString()).getTime();

/** Entries on the picked days, both ends included. */
function inRange(feed: JournalEntry[], r: DateRange): JournalEntry[] {
  if (!r.from) return [];
  const from = startOfDay(r.from);
  const to = startOfDay(r.to ?? r.from);
  return feed.filter((e) => {
    const t = startOfDay(ms(e.at));
    return t >= from && t <= to;
  });
}

function dayLabel(at: number, now: number): string {
  const day = (t: number) => new Date(t).toDateString();
  const time = new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (day(at) === day(now)) return `today ${time}`;
  if (day(at) === day(now - 86_400_000)) return `yesterday ${time}`;
  return `${new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

const hm = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/**
 * A run's journal, one block per mission, newest mission first. The header says which mission it is
 * and whether it is still running or done (and how long it ran); inside, what happened reads top to bottom.
 */
/** How long the soft edge between the dark (behind) and the grey (ahead) is, as the colour travels down. */
const WAVE = 18;

/** cubic-bezier(0.2, 0, 0, 1), the "emphasized" ease: gets going at once, lands softly. */
function ease(t: number): number {
  const [x1, y1, x2, y2] = [0.2, 0, 0, 1];
  const bx = (u: number) => 3 * (1 - u) ** 2 * u * x1 + 3 * (1 - u) * u * u * x2 + u ** 3;
  const by = (u: number) => 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u * u * y2 + u ** 3;
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (bx(mid) < t) lo = mid;
    else hi = mid;
  }
  return by((lo + hi) / 2);
}

/**
 * The margin line of one mission: a straight line from its name to its last entry. The one your scroll is on
 * (its name stuck to the top) turns dark, and the dark travels down it from the top, once per arrival (`pulse`).
 */
function MissionLine({ height, on, seen, pulse }: { height: number; on: boolean; seen: number; pulse: number }) {
  // where the dark has reached (Infinity: all of it) and which arrival has finished playing
  const [front, setFront] = useState(Infinity);
  const [done, setDone] = useState(0);
  const gid = useId().replace(/:/g, "");
  const seenRef = useRef(seen);
  seenRef.current = seen;
  useEffect(() => {
    if (!on) {
      setFront(Infinity); // leaving resets the line, so no half-drawn frame is left for the next arrival
      return;
    }
    if (pulse === 0 || pulse === done) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setDone(pulse);
      return;
    }
    // it travels the stretch you can see (the rest, off screen, is simply done), starting at once and easing out
    const reach = Math.min(height, Math.max(120, seenRef.current)) + WAVE * 2;
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - start) / 900);
      if (t < 1) {
        setFront(ease(t) * reach);
        frame = requestAnimationFrame(step);
      } else {
        setFront(Infinity);
        setDone(pulse);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      setFront(Infinity);
    };
    // once per arrival; height and done are read, not followed
  }, [on, pulse]);
  if (height <= 0) return null;
  const grey = "var(--agx-hairline-strong)";
  // not yours: grey. Yours and still to play: starts from grey, never from the finished line.
  const at = !on ? -Infinity : pulse !== done && !Number.isFinite(front) ? 0 : front;
  const moving = Number.isFinite(at);
  const stroke = at === -Infinity ? grey : moving ? `url(#pulse-${gid})` : "var(--agx-ink)";
  return (
    <svg aria-hidden className="pointer-events-none absolute -left-[10px] top-2.5" width="9" height={height}>
      {moving && (
        <defs>
          <linearGradient id={`pulse-${gid}`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={at - WAVE} y2={at}>
            <stop offset="0" stopColor="var(--agx-ink)" />
            <stop offset="1" stopColor={grey} />
          </linearGradient>
        </defs>
      )}
      <line x1="4.5" x2="4.5" y1="0" y2={height} stroke={stroke} strokeWidth="1" />
    </svg>
  );
}

function MissionFeed({
  entries,
  results,
  now,
  open,
  scroller,
}: {
  entries: JournalEntry[];
  results: MissionResult[];
  now: number;
  open?: { id: string; word: string };
  scroller: React.RefObject<HTMLDivElement | null>;
}) {
  const sections = useRef(new Map<string, HTMLElement>());
  // the mission your scroll is on, how much of its line you can see, each mission's height, and the empty tail
  // after the last mission that lets even the last one's name reach the top
  const [view, setView] = useState<{ on?: string; seen: number; heights: Record<string, number>; tail: number }>({ seen: 0, heights: {}, tail: 0 });
  // one pulse per arrival: bumped each time the mission you're on changes to a mission (coming back included)
  const [pulse, setPulse] = useState({ n: 0, id: undefined as string | undefined });
  // kept across renders: the column re-renders often (the clock, its bar), and none of that is an arrival
  const committedRef = useRef<string | undefined>(undefined);
  const candidateRef = useRef<string | undefined>(undefined);
  const settleRef = useRef(0);
  const missionKey = useMemo(() => [...new Set(entries.map((e) => e.missionId ?? ""))].join(","), [entries]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const box = el.getBoundingClientRect();
      const heights: Record<string, number> = {};
      let found: string | undefined;
      let seen = 0;
      let last: DOMRect | undefined;
      for (const [id, sec] of sections.current) {
        const r = sec.getBoundingClientRect();
        heights[id] = Math.max(0, r.height - 12);
        if (!last || r.top > last.top) last = r;
        // yours once its name reaches the top; it stays yours until it has come 24px back down, so the small
        // nudges of scrolling near a boundary never flip it off and on
        const holding = id === committedRef.current && r.top <= box.top + 24;
        if ((r.top <= box.top + 1 || holding) && r.bottom > box.top + 1) {
          found = id;
          seen = box.bottom - (r.top + 10);
        }
      }
      const tail = last ? Math.max(0, Math.round(box.height - last.height - 12)) : 0;
      // the mission you're on only counts once the scroll has rested on it for 80ms: flying past missions
      // (fast scrolling, flinging) starts nothing, and each real arrival plays one pulse
      if (found !== candidateRef.current) {
        candidateRef.current = found;
        clearTimeout(settleRef.current);
        settleRef.current = window.setTimeout(() => {
          const next = candidateRef.current;
          if (next === committedRef.current) return;
          committedRef.current = next;
          if (next) setPulse((p) => ({ n: p.n + 1, id: next }));
          setView((v) => ({ ...v, on: next }));
        }, 80);
      }
      setView((v) => {
        const same = Math.round(v.seen) === Math.round(seen) && v.tail === tail && JSON.stringify(v.heights) === JSON.stringify(heights);
        return same ? v : { ...v, seen, heights, tail };
      });
    };
    const ask = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener("scroll", ask, { passive: true });
    const ro = new ResizeObserver(ask);
    ro.observe(el);
    for (const sec of sections.current.values()) ro.observe(sec);
    return () => {
      el.removeEventListener("scroll", ask);
      ro.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
    // re-measured when the set of missions changes, not on every render
  }, [scroller, missionKey]);
  useEffect(() => () => clearTimeout(settleRef.current), []);

  const missions: { id: string; items: JournalEntry[] }[] = [];
  for (const e of entries) {
    const id = e.missionId ?? "";
    const m = missions.find((x) => x.id === id);
    if (m) m.items.push(e);
    else missions.push({ id, items: [e] });
  }
  return (
    <>
    <div className="space-y-10">
      {missions.map(({ id, items }) => {
        const steps = [...items].sort((x, y) => x.seq - y.seq);
        const result = results.find(m => m.id === id);
        const started = steps.find((e) => e.type === "mission.started");
        const closed = steps.find((e) => e.type === "mission.closed");
        const body = steps.filter((e) => e !== started && e !== closed);
        const start = ms((started ?? steps[0])?.at);
        const end = closed ? ms(closed.at) : undefined;
        const sameDay = end !== undefined && new Date(end).toDateString() === new Date(start).toDateString();
        const isRunning = result?.state !== "closed" && end === undefined && id === open?.id;
        const status = end === undefined && !isRunning ? "Did not finish" : "";
        return (
          // With several missions, each gets its own line in the left margin, from its name to its last entry;
          // the one your scroll is on gets the scroll-aware line (MissionLine)
          <section
            key={id}
            aria-label={`Mission ${id}`}
            ref={(node) => {
              if (node) sections.current.set(id, node);
              else sections.current.delete(id);
            }}
            className="relative"
          >
            {missions.length > 1 && <MissionLine height={view.heights[id] ?? 0} on={view.on === id} seen={view.seen} pulse={pulse.id === id ? pulse.n : 0} />}
            <header className="sticky top-0 z-[1] -mx-1 flex items-start justify-between gap-2 bg-[var(--agx-surface-solid)] px-1 pb-2 pt-1.5 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-2 after:bg-gradient-to-b after:from-[var(--agx-surface-solid)] after:to-transparent">
              <div className="min-w-0">
                <h3 className="text-[13px] font-medium text-[var(--agx-ink)]">
                  Mission #{id}
                </h3>
                <p className="mt-0.5 truncate text-[11px] tabular-nums text-[var(--agx-ink-3)]">
                  {isRunning ? open!.word : `${dayLabel(start, now)}${end !== undefined ? ` → ${sameDay ? hm(end) : dayLabel(end, now)}` : ""}`}
                </p>
              </div>
              {closed || result?.state === "closed" ? <ClosedResult value={result?.realizedUsd} /> : result?.unrealizedUsd !== undefined ? <span className={toneOf(result.unrealizedUsd)}>{signedUsd(result.unrealizedUsd)} open</span> : status && <span className="shrink-0 pt-px text-[11.5px] text-[var(--agx-ink-3)]">{status}</span>}
            </header>
            <ol className="mt-2 space-y-3">
              {body.map((e) => (
                <FeedItem key={e.seq} e={e} />
              ))}
              {closed?.by_kind === "policy" && <li className="text-[11.5px] text-[var(--agx-ink-3)]">Ended by a guardrail</li>}
            </ol>
          </section>
        );
      })}
    </div>
    {/* room after the last mission, so its name can reach the top too (the down arrow ignores it) */}
    <div data-agx-tail aria-hidden style={{ height: view.tail }} />
    </>
  );
}

/**
 * The calendar, opened as a small sheet over the bottom of the card. Picking days is a draft;
 * the dark button says what it will show and closes the sheet. Escape or a click outside cancels.
 */
function RangeSheet({
  range,
  onApply,
  onClose,
  days,
  now,
  count,
}: {
  range: DateRange | undefined;
  onApply: (r: DateRange | undefined) => void;
  onClose: () => void;
  days: Date[];
  now: number;
  count: (r: DateRange) => number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<DateRange | undefined>(range);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const down = (e: PointerEvent) => {
      const t = e.target as Element;
      if (ref.current && !ref.current.contains(t) && !t.closest?.("[aria-expanded]")) onClose();
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", down);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", down);
    };
  }, [onClose]);
  const last = days[0] ?? new Date(now);
  const n = draft?.from ? count(draft) : 0;
  return (
    <div ref={ref} role="dialog" aria-label="Pick days to show" className="agx-sheet agx-enter absolute inset-x-2 bottom-[60px] z-20 rounded-[16px] p-3" style={{ background: "rgba(250, 249, 249, 0.985)" }}>
      <div className="flex justify-center">
        <RangeCalendar selected={draft} onSelect={setDraft} marked={days} month={draft?.from ?? last} latest={new Date(now)} />
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--agx-hairline)] pt-2.5">
        <button
          type="button"
          onClick={() => onApply(undefined)}
          className="h-8 rounded-[9px] px-2.5 text-[12.5px] text-[var(--agx-ink-2)] hover:bg-black/5 hover:text-[var(--agx-ink)]"
        >
          Latest mission
        </button>
        <button
          type="button"
          disabled={!draft?.from || n === 0}
          onClick={() => onApply(draft)}
          className="agx-pill-dark h-8 rounded-[9px] px-3.5 text-[12.5px] font-medium tabular-nums disabled:opacity-40"
        >
          {!draft?.from ? "Pick a day" : n === 0 ? "Nothing on these days" : `Show ${n} ${n === 1 ? "mission" : "missions"}`}
        </button>
      </div>
    </div>
  );
}

/** The quiet icon button the column's row uses: grey until you point at it; red on hover when it ends something. */
/** How much real content is still below the fold of a column: the empty tail after the last mission doesn't count. */
function left(el: HTMLElement): number {
  const tail = el.querySelector<HTMLElement>("[data-agx-tail]")?.offsetHeight ?? 0;
  return el.scrollHeight - tail - el.scrollTop - el.clientHeight;
}

function IconButton({ label, title, icon, onClick, danger }: { label: string; title?: string; icon: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={title ?? label}
      className={`inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-[8px] p-2 text-[var(--agx-ink-3)] hover:bg-black/5 sm:min-h-0 sm:min-w-0 ${danger ? "hover:text-[var(--agx-negative)]" : "hover:text-[var(--agx-ink)]"}`}
    >
      {icon}
    </button>
  );
}

function MiniButton({ label, icon, onClick, danger, tab }: { label: string; icon: React.ReactNode; onClick: () => void; danger?: boolean; tab: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      tabIndex={tab ? 0 : -1}
      className={`agx-pill flex h-9 w-9 items-center justify-center rounded-[8px] sm:h-7 sm:w-7 ${danger ? "text-[var(--agx-negative)]" : "text-[var(--agx-ink)]"}`}
    >
      {icon}
    </button>
  );
}

const signedUsd = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const toneOf = (n: number | undefined) =>
  n === undefined || Math.abs(n) < 0.005 ? "text-[var(--agx-ink)]" : n > 0 ? "text-[var(--agx-positive)]" : "text-[var(--agx-negative)]";

/** A closed mission's result, kept on its header: what it made, or that it closed without one. */
function ClosedResult({ value: n }: { value?: number }) {
  return (
    <span className={`shrink-0 pt-px text-[11.5px] tabular-nums ${n === undefined ? "text-[var(--agx-ink-3)]" : toneOf(n)}`} title="Realized when the mission closed">
      {n === undefined ? "Closed" : signedUsd(n)}
    </span>
  );
}

function Stat({ label, value, title, tone }: { label: string; value: string; title?: string; tone?: number }) {
  return (
    <div className="rounded-[10px] bg-black/[0.035] px-2.5 py-1.5" title={title}>
      <dt className="text-[10.5px] text-[var(--agx-ink-3)]">{label}</dt>
      <dd className={`text-[14px] tabular-nums ${toneOf(tone)}`}>{value}</dd>
    </div>
  );
}

function FeedItem({ e }: { e: JournalEntry }) {
  const at = ms(e.at);
  const time = (
    <span className="shrink-0 text-[11px] tabular-nums text-[var(--agx-ink-3)]" title={clockTime(at)}>
      {hm(at)}
    </span>
  );
  const chat =
    e.type === "chat" || e.type === "scout.said"
      ? (e.detail as { text?: string } | undefined)?.text
      : undefined;
  if (chat) {
    const isAgent = !e.isDirections && e.by_kind !== "user";
    const speaker = e.isDirections
      ? "Strategy instructions"
      : e.by_kind === "user"
        ? "You"
        : !e.by || e.by === "scout"
          ? "Scout"
          : e.by;
    return (
      <li className="rounded-[12px] bg-white/80 px-3 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-medium text-[var(--agx-ink-2)]">{speaker}</span>
          {time}
        </div>
        {isAgent ? (
          <MarkdownMessage content={chat} compact className="mt-1" />
        ) : (
          <p className="mt-1 whitespace-pre-wrap text-[12.5px] leading-relaxed text-[var(--agx-ink)] [overflow-wrap:anywhere]">{chat}</p>
        )}
      </li>
    );
  }
  const strong = /fill|order|refus|kill/i.test(e.type);
  return (
    <li className="flex items-start justify-between gap-3">
      <span className={`text-[12.5px] leading-relaxed ${strong ? "text-[var(--agx-ink)]" : "text-[var(--agx-ink-2)]"}`}>{journalSentence(e)}</span>
      {time}
    </li>
  );
}
