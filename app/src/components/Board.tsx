import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useSpotFrame } from "../lib/frame";
import { ArrowUp, CalendarDays, ChevronDown, Loader2, Pause, Play, Square, Trash2 } from "lucide-react";
import { RangeCalendar, type DateRange } from "./RangeCalendar";
import type { Deployment, JournalEntry } from "../types";
import { journalSentence, strategyTitle } from "../lib/plain";
import type { HomeStrategy, ReplayState } from "./BuildHome";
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

/** One column per strategy. It shows the latest run; earlier runs open from the list under it. */
export function StrategiesBoard(props: {
  columns: BoardColumn[];
  loading: boolean;
  replays: Record<string, ReplayState>;
  asking: string | null;
  onOpen: (c: BoardColumn) => void;
  onAsk: (c: BoardColumn, text: string) => void;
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
        sub="One column per strategy, with its runs and what each one did. Several can run at once."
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
              <Column key={c.key} {...props} c={c} now={now} replay={props.replays[c.strategy.name]} asking={props.asking === c.strategy.name} />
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
  now,
  replay,
  asking,
  onOpen,
  onAsk,
  onPause,
  onResume,
  onStop,
  onDelete,
}: {
  c: BoardColumn;
  now: number;
  replay: ReplayState | undefined;
  asking: boolean;
  onOpen: (c: BoardColumn) => void;
  onAsk: (c: BoardColumn, text: string) => void;
  onPause: (d: Deployment) => void;
  onResume: (d: Deployment) => void;
  onStop: (d: Deployment) => void;
  onDelete: (c: BoardColumn) => void;
}) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [showRuns, setShowRuns] = useState(false);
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
    setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 8);
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 8));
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
  const run = c.runs.find((r) => String(r.deployment.id) === picked) ?? latest;
  const isLatest = run === latest;
  const d = run?.deployment;
  const current = d && ACTIVE.includes(d.status);
  const live = d && LIVE.includes(d.status);
  const paused = d?.status === "paused";
  const earlier = c.runs.slice(1);
  const versionNow = c.saved?.versionId;
  const vWords = (id: number | undefined) =>
    id === undefined || versionNow === undefined ? "" : id === versionNow ? `rules v${c.saved?.versionCount ?? 1}` : "earlier rules";

  const state = !d ? "Undeployed" : live ? "Running" : paused ? "Paused" : d.status === "winding_down" ? "Stopping" : d.status === "awaiting_approval" ? "Waiting for approval" : d.status === "failed" ? "Failed" : "Stopped";
  const missions = run ? new Set(run.feed.map((e) => e.missionId).filter(Boolean)).size : 0;
  const latestMission = run?.feed[0]?.missionId;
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

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || asking) return;
    onAsk(c, t);
    setText("");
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
            <h2 className="truncate text-[15px] text-[var(--agx-ink)] hover:underline">{strategyTitle(c.strategy)}</h2>
          </button>
          <div className={`agx-swap absolute right-4 top-2.5 flex items-center gap-1 ${stuck ? "" : "agx-swap-out"}`} aria-hidden={!stuck}>
            {isLatest && live && d && <MiniButton label="Pause" tab={stuck} onClick={() => onPause(d)} icon={<Pause className="h-3.5 w-3.5" />} />}
            {isLatest && paused && d && <MiniButton label="Resume" tab={stuck} onClick={() => onResume(d)} icon={<Play className="h-3.5 w-3.5" />} />}
            {isLatest && current && d && <MiniButton label="Stop" danger tab={stuck} onClick={() => onStop(d)} icon={<Square className="h-3 w-3" />} />}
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
                <span className="font-medium text-[var(--agx-ink)]">{isLatest ? state : `Earlier run, ${state.toLowerCase()}`}</span> · created {timeAgo(d.createdAt, now)}
              </>
            ) : (
              <span className="font-medium text-[var(--agx-ink)]">Undeployed</span>
            )}
            {!c.saved ? " · Not saved" : d ? "" : ` · edited ${timeAgo(c.saved.updatedAt ?? c.saved.createdAt, now)}`}
            {c.runs.length > 1 ? ` · ${c.runs.length} runs` : ""}
          </p>
          <p className={`agx-swap col-start-1 row-start-1 truncate text-[var(--agx-ink-2)] ${stuck ? "" : "agx-swap-out"}`} aria-hidden={!stuck}>
            <span className="font-medium text-[var(--agx-ink)]">{isLatest ? state : `Earlier run, ${state.toLowerCase()}`}</span>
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
            <Stat label="Missions" value={d ? String(missions) : "—"} />
            <Stat
              label="Replay 30d"
              value={!replay ? "—" : replay.state === "loading" ? "…" : replay.state === "error" ? "Failed" : `${replay.ret >= 0 ? "+" : ""}${replay.ret.toFixed(2)}%`}
              title={replay?.state === "error" ? replay.error : replay?.state === "done" && replay.hold !== undefined ? `Just holding: ${replay.hold.toFixed(2)}%` : "The latest rules, tested on the last 30 days"}
            />
          </dl>

          <div className="mt-3 flex gap-1.5">
            <Pill dark onClick={() => onOpen(c)}>Open</Pill>
            {!isLatest && <Pill onClick={() => setPicked(null)}>Latest run</Pill>}
            <div className="ml-auto flex gap-0.5">
              {isLatest && live && d && <IconButton label="Pause" onClick={() => onPause(d)} icon={<Pause className="h-3.5 w-3.5" />} />}
              {isLatest && paused && d && <IconButton label="Resume" onClick={() => onResume(d)} icon={<Play className="h-3.5 w-3.5" />} />}
              {isLatest && current && d && <IconButton label="Stop" title="Stop and sell what it holds" danger onClick={() => onStop(d)} icon={<Square className="h-3 w-3" />} />}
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
                <MissionFeed scroller={scrollRef} entries={shown} now={now} open={isLatest && (live || paused) && latestMission ? { id: latestMission, word: paused ? "Paused" : "Running" } : undefined} />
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

      {earlier.length > 0 && (
        <div className="border-t border-[var(--agx-hairline)] px-3 py-2">
          <button type="button" onClick={() => setShowRuns((v) => !v)} className="flex w-full items-center justify-between px-1 text-[12px] text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]">
            <span>Earlier runs ({earlier.length})</span>
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showRuns ? "rotate-180" : ""}`} />
          </button>
          {showRuns && (
            <ul className="mt-1.5 max-h-[160px] space-y-0.5 overflow-y-auto">
              {earlier.map((r) => {
                const on = r === run;
                const end = r.feed[0]?.at;
                return (
                  <li key={r.deployment.id}>
                    <button
                      type="button"
                      onClick={() => setPicked(String(r.deployment.id))}
                      className={`flex w-full items-baseline justify-between gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12px] ${on ? "bg-[var(--agx-ink)] text-white" : "text-[var(--agx-ink)] hover:bg-black/[0.04]"}`}
                    >
                      <span>
                        Run #{r.deployment.id} · {dayLabel(ms(r.deployment.createdAt), now)}
                        {end ? ` → ${dayLabel(ms(end), now)}` : ""}
                      </span>
                      <span className={`shrink-0 tabular-nums ${on ? "text-white/70" : "text-[var(--agx-ink-3)]"}`}>
                        {r.deployment.fillsCount ?? 0} orders{vWords(r.deployment.versionId) ? ` · ${vWords(r.deployment.versionId)}` : ""}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <form onSubmit={submit} className="border-t border-[var(--agx-hairline)] p-2.5">
        <div className="flex items-center gap-1.5 rounded-[12px] bg-white/70 px-2.5 py-1.5">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Ask the agent to change its rules…"
            title="Opens in the Composer with this change as a draft. Save or deploy to keep it."
            aria-label={`Ask to change ${strategyTitle(c.strategy)}`}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--agx-ink)] placeholder:text-[var(--agx-ink-3)] focus-visible:outline-none"
          />
          <button type="submit" disabled={!text.trim() || asking} aria-label="Send" className="agx-pill-dark flex h-7 w-7 items-center justify-center rounded-[8px] disabled:opacity-40">
            {asking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUp className="h-3.5 w-3.5" />}
          </button>
        </div>
      </form>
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
/**
 * One stroke down the margin, from 0 to `to`: straight beside the stuck header (until `head`), then a fine
 * zigzag. While the pulse passes, the line bows out in a smooth sag at its front, and the zigs settle in behind it.
 */
const WAVE = 18;
function marginPath(to: number, head: number, front: number): string {
  const moving = Number.isFinite(front);
  const step = moving ? 1.5 : 3;
  const at = (y: number) => {
    const bow = moving ? 2.4 * Math.exp(-(((y - front) / 9) ** 2)) : 0; // the sag travelling through
    if (y <= head) return 4.5 + bow;
    const settle = Math.min(1, (y - head) / 12); // eases out of the straight part
    const passed = moving ? Math.max(0, Math.min(1, (front - y) / WAVE)) : 1; // 0 ahead of the pulse, 1 behind it
    const phase = ((y - head) / 3) % 2; // a triangle wave, a zig every 3px
    const tri = phase < 1 ? phase * 2 - 1 : 3 - phase * 2;
    return 4.5 + bow + 1.3 * settle * passed * tri;
  };
  let d = `M${at(0).toFixed(2)} 0`;
  if (!moving && head > 0) d += ` L4.5 ${Math.min(head, to)}`;
  for (let y = moving ? step : head + step; y < to; y += step) d += ` L${at(y).toFixed(2)} ${y.toFixed(1)}`;
  return `${d} L${at(to).toFixed(2)} ${to}`;
}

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
 * The margin line of one mission. The one your scroll is on (its name stuck to the top) turns dark, all of it:
 * straight beside its stuck header (name and when), then a fine zigzag to the mission's end. It changes as a
 * pulse: when the mission becomes the one you're on, a front travels down the plain grey line, and the zigs and
 * the dark colour grow in together just behind it.
 */
function MissionLine({ id, height, on, read, seen, pulse, played }: { id: string; height: number; on: boolean; read: number; seen: number; pulse: number; played: Map<string, number> }) {
  const [front, setFront] = useState(Infinity);
  const gid = useId().replace(/:/g, "");
  useEffect(() => {
    if (!on || height <= 0 || pulse === 0 || played.get(id) === pulse) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      played.set(id, pulse);
      setFront(Infinity);
      return;
    }
    // it travels the stretch you can see (the rest, off screen, is simply done), starting at once and easing out
    const reach = Math.min(height, Math.max(120, seen)) + WAVE * 2;
    const duration = 900;
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - start) / duration);
      setFront(t >= 1 ? Infinity : ease(t) * reach);
      if (t < 1) frame = requestAnimationFrame(step);
      else played.set(id, pulse); // marked only once it has fully played, so an interrupted run can start again
    });
    return () => cancelAnimationFrame(frame);
    // once per arrival (pulse), not on every resize, so height is read but not listed
  }, [on, pulse]);
  if (height <= 0) return null;
  const grey = "var(--agx-hairline-strong)";
  if (!on)
    return (
      <svg aria-hidden className="pointer-events-none absolute -left-[10px] top-2.5" width="9" height={height}>
        <line x1="4.5" x2="4.5" y1="0" y2={height} stroke={grey} strokeWidth="1" />
      </svg>
    );
  const head = Math.max(0, Math.min(height, read)); // the bottom of the stuck header
  // a pulse that is due but hasn't drawn its first frame yet starts from the plain line, never from the finished one
  const due = pulse > 0 && played.get(id) !== pulse && !Number.isFinite(front);
  const at = due ? 0 : front;
  const moving = Number.isFinite(at);
  return (
    <svg aria-hidden className="pointer-events-none absolute -left-[10px] top-2.5 overflow-visible" width="9" height={height}>
      {moving && (
        <defs>
          {/* dark behind the pulse, fading to the grey line over the same stretch the zigs grow in */}
          <linearGradient id={`pulse-${gid}`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={at - WAVE} y2={at}>
            <stop offset="0" stopColor="var(--agx-ink)" />
            <stop offset="1" stopColor={grey} />
          </linearGradient>
        </defs>
      )}
      <path
        d={marginPath(height, head, at)}
        fill="none"
        stroke={moving ? `url(#pulse-${gid})` : "var(--agx-ink)"}
        strokeWidth="1"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

function MissionFeed({ entries, now, open, scroller }: { entries: JournalEntry[]; now: number; open?: { id: string; word: string }; scroller: React.RefObject<HTMLDivElement | null> }) {
  // which mission your scroll is on, how far down it you can see, and each mission's height
  const sections = useRef(new Map<string, HTMLElement>());
  const [view, setView] = useState<{ on?: string; read: number; seen: number; heights: Record<string, number> }>({ read: 0, seen: 0, heights: {} });
  // the pulse plays once per arrival: `pulse` is bumped only when you land on a different mission than last time,
  // and `played` remembers which pulse each line has already shown (so a remount or a flicker never replays it)
  const [pulse, setPulse] = useState<{ id?: string; n: number }>({ n: 0 });
  const played = useRef(new Map<string, number>());
  const onRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const box = el.getBoundingClientRect();
      const heights: Record<string, number> = {};
      let on: string | undefined;
      let read = 0;
      let seen = 0;
      for (const [id, sec] of sections.current) {
        const r = sec.getBoundingClientRect();
        heights[id] = Math.max(0, r.height - 12);
        // a mission is yours once its header reaches the top; it stays yours until it has moved 24px back down
        // (the bar above shrinking while you scroll nudges the feed, and that must not flip it off and on)
        const holding = id === onRef.current && r.top <= box.top + 24;
        if ((r.top <= box.top + 1 || holding) && r.bottom > box.top + 1) {
          on = id;
          // the straight part ends level with the bottom of the mission's stuck header (its name and when)
          const head = sec.querySelector("header")?.getBoundingClientRect();
          read = (head ? head.bottom : box.top + 44) - (r.top + 10);
          seen = box.bottom - (r.top + 10); // how much of its line you can see, from its top

        }
      }
      onRef.current = on;
      if (on) setPulse((p) => (p.id === on ? p : { id: on, n: p.n + 1 }));
      setView((v) => {
        const same = v.on === on && Math.round(v.read) === Math.round(read) && Math.round(v.seen) === Math.round(seen) && JSON.stringify(v.heights) === JSON.stringify(heights);
        return same ? v : { on, read, seen, heights };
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
  }, [scroller, entries]);

  const missions: { id: string; items: JournalEntry[] }[] = [];
  for (const e of entries) {
    const id = e.missionId ?? "";
    const m = missions.find((x) => x.id === id);
    if (m) m.items.push(e);
    else missions.push({ id, items: [e] });
  }
  return (
    <div className="space-y-10">
      {missions.map(({ id, items }) => {
        const steps = [...items].sort((x, y) => x.seq - y.seq);
        const started = steps.find((e) => e.type === "mission.started");
        const closed = steps.find((e) => e.type === "mission.closed");
        const body = steps.filter((e) => e !== started && e !== closed);
        const start = ms((started ?? steps[0])?.at);
        const end = closed ? ms(closed.at) : undefined;
        const sameDay = end !== undefined && new Date(end).toDateString() === new Date(start).toDateString();
        const isRunning = end === undefined && id === open?.id;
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
            {(missions.length > 1 || view.on === id) && <MissionLine height={view.heights[id] ?? 0} on={view.on === id} read={view.read} seen={view.seen} pulse={pulse.id === id ? pulse.n : 0} played={played.current} id={id} />}
            <header className="sticky top-0 z-[1] -mx-1 flex items-start justify-between gap-2 bg-[var(--agx-surface-solid)] px-1 pb-2 pt-1.5 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-2 after:bg-gradient-to-b after:from-[var(--agx-surface-solid)] after:to-transparent">
              <div className="min-w-0">
                <h3 className="text-[13px] font-medium text-[var(--agx-ink)]">Mission #{id}</h3>
                <p className="mt-0.5 truncate text-[11px] tabular-nums text-[var(--agx-ink-3)]">
                  {isRunning ? open!.word : `${dayLabel(start, now)}${end !== undefined ? ` → ${sameDay ? hm(end) : dayLabel(end, now)}` : ""}`}
                </p>
              </div>
              {status && <span className="shrink-0 pt-px text-[11.5px] text-[var(--agx-ink-3)]">{status}</span>}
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
function IconButton({ label, title, icon, onClick, danger }: { label: string; title?: string; icon: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={title ?? label}
      className={`rounded-[8px] p-2 text-[var(--agx-ink-3)] hover:bg-black/5 ${danger ? "hover:text-[var(--agx-negative)]" : "hover:text-[var(--agx-ink)]"}`}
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
      className={`agx-pill flex h-7 w-7 items-center justify-center rounded-[8px] ${danger ? "text-[var(--agx-negative)]" : "text-[var(--agx-ink)]"}`}
    >
      {icon}
    </button>
  );
}

function Stat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="rounded-[10px] bg-black/[0.035] px-2.5 py-1.5" title={title}>
      <dt className="text-[10.5px] text-[var(--agx-ink-3)]">{label}</dt>
      <dd className="text-[14px] tabular-nums text-[var(--agx-ink)]">{value}</dd>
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
  const chat = e.type === "chat" ? (e.detail as { text?: string } | undefined)?.text : undefined;
  if (chat) {
    return (
      <li className="rounded-[12px] bg-white/80 px-3 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-medium text-[var(--agx-ink-2)]">{e.by_kind === "user" ? "Your prompt" : e.by ?? "Agent"}</span>
          {time}
        </div>
        <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--agx-ink)]">{chat}</p>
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
