import { useMemo, useState } from "react";
import { ArrowUp, ChevronDown, Loader2, Pause, Play, Square, Trash2 } from "lucide-react";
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
    <div className="agx-enter">
      <PageTitle
        title="Strategies"
        sub="Each strategy keeps one column. Its rules change by version, each deploy is a run, and several strategies can run at once."
        right={
          props.columns.length > 1 ? (
            <Segmented value={sort} options={["recent", "name", "orders"] as Sort[]} labels={{ recent: "Latest", name: "Name", orders: "Orders" }} onChange={setSort} />
          ) : undefined
        }
      />
      {props.loading ? (
        <p className="mt-6 text-[13px] text-[var(--agx-ink-3)]">Asking the host…</p>
      ) : columns.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="No strategies yet"
            body="Press + to start a blank strategy. Once you save or deploy it, it gets its own column here."
            action={<Pill dark onClick={props.onNew}>New strategy</Pill>}
          />
        </div>
      ) : (
        <div className="-mx-4 mt-5 flex snap-x gap-3 overflow-x-auto px-4 pb-3 sm:-mx-6 sm:px-6 lg:-mx-2 lg:px-2">
          {columns.map((c) => (
            <Column key={c.key} {...props} c={c} now={now} replay={props.replays[c.strategy.name]} asking={props.asking === c.strategy.name} />
          ))}
        </div>
      )}
    </div>
  );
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

  const state = !d ? "Never deployed" : live ? "Running" : paused ? "Paused" : d.status === "winding_down" ? "Stopping" : d.status === "awaiting_approval" ? "Waiting for approval" : d.status === "failed" ? "Failed" : "Stopped";
  const missions = run ? new Set(run.feed.map((e) => e.missionId).filter(Boolean)).size : 0;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || asking) return;
    onAsk(c, t);
    setText("");
  };

  return (
    <section className="agx-tile flex h-[calc(100vh-150px)] min-h-[440px] w-[340px] shrink-0 snap-start flex-col rounded-[18px]">
      <header className="border-b border-[var(--agx-hairline)] p-4 pb-3">
        <div className="flex items-start justify-between gap-2">
          <button type="button" onClick={() => onOpen(c)} className="min-w-0 text-left">
            <h2 className="truncate text-[15px] text-[var(--agx-ink)] hover:underline">{strategyTitle(c.strategy)}</h2>
          </button>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              live && isLatest ? "bg-[var(--agx-ink)] text-white" : paused ? "bg-[var(--agx-warning-soft)] text-[var(--agx-warning)]" : "bg-black/[0.05] text-[var(--agx-ink-2)]"
            }`}
          >
            {isLatest ? state : `Run #${d?.id} · ${state.toLowerCase()}`}
          </span>
        </div>
        <p className="mt-0.5 text-[12px] text-[var(--agx-ink-3)]">
          {c.saved
            ? `Rules v${c.saved.versionCount ?? 1} · edited ${timeAgo(c.saved.updatedAt ?? c.saved.createdAt, now)}`
            : "Not saved"}
          {c.runs.length > 0 ? ` · ${c.runs.length} ${c.runs.length === 1 ? "run" : "runs"}` : ""}
        </p>

        {d && (
          <p className="mt-2 text-[12px] leading-relaxed text-[var(--agx-ink-2)]">
            {isLatest ? (current ? "This run" : "Last run") : "Earlier run"} #{d.id} on {run.orbName ?? "its orb"} · started {timeAgo(d.createdAt, now)}
            {vWords(d.versionId) ? ` · ${vWords(d.versionId)}` : ""}
            {current && versionNow !== undefined && d.versionId !== undefined && d.versionId !== versionNow ? (
              <span className="text-[var(--agx-warning)]"> · v{c.saved?.versionCount} is newer; deploy again to switch</span>
            ) : null}
          </p>
        )}

        <dl className="mt-3 grid grid-cols-3 gap-1.5">
          <Stat label="Orders" value={d ? String(d.fillsCount ?? 0) : "—"} />
          <Stat label="Missions" value={d ? String(missions) : "—"} />
          <Stat
            label="Replay 30d"
            value={!replay ? "—" : replay.state === "loading" ? "…" : replay.state === "error" ? "Failed" : `${replay.ret >= 0 ? "+" : ""}${replay.ret.toFixed(2)}%`}
            title={replay?.state === "error" ? replay.error : replay?.state === "done" && replay.hold !== undefined ? `Holding made ${replay.hold.toFixed(2)}%` : "Replay of the latest rules on the last 30 days"}
          />
        </dl>

        <div className="mt-3 flex gap-1.5">
          <Pill dark onClick={() => onOpen(c)}>Open</Pill>
          {isLatest && live && d && (
            <Pill onClick={() => onPause(d)}>
              <Pause className="h-3.5 w-3.5" /> Pause
            </Pill>
          )}
          {isLatest && paused && d && (
            <Pill onClick={() => onResume(d)}>
              <Play className="h-3.5 w-3.5" /> Resume
            </Pill>
          )}
          {isLatest && current && d && (
            <Pill danger onClick={() => onStop(d)}>
              <Square className="h-3 w-3" /> Stop
            </Pill>
          )}
          {!isLatest && <Pill onClick={() => setPicked(null)}>Back to the latest run</Pill>}
          {c.saved && !c.deployment && (
            <button
              type="button"
              onClick={() => onDelete(c)}
              aria-label={`Delete ${strategyTitle(c.strategy)}`}
              title="Delete this strategy"
              className="ml-auto rounded-[8px] p-2 text-[var(--agx-ink-3)] hover:bg-black/5 hover:text-[var(--agx-negative)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {!run ? (
          <p className="px-1 py-2 text-[12.5px] leading-relaxed text-[var(--agx-ink-3)]">Never deployed, so it has no runs yet. Open it to replay and deploy.</p>
        ) : run.feed.length === 0 ? (
          <p className="px-1 py-2 text-[12.5px] leading-relaxed text-[var(--agx-ink-3)]">This run wrote nothing yet. Its checks, orders and refusals land here as they happen.</p>
        ) : (
          <Feed entries={run.feed} now={now} />
        )}
      </div>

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
            placeholder="Ask to change its rules…"
            title="Opens it in the Composer with the change. Saving or deploying makes it the strategy's next version."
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

function dayLabel(at: number, now: number): string {
  const day = (t: number) => new Date(t).toDateString();
  const time = new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (day(at) === day(now)) return `today ${time}`;
  if (day(at) === day(now - 86_400_000)) return `yesterday ${time}`;
  return `${new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

/** A run's journal, grouped by day so you can read how it went on each one. */
function Feed({ entries, now }: { entries: JournalEntry[]; now: number }) {
  const groups: { day: string; items: JournalEntry[] }[] = [];
  for (const e of entries.slice(0, 120)) {
    const at = ms(e.at);
    const label = new Date(at).toDateString() === new Date(now).toDateString() ? "Today" : new Date(at).toDateString() === new Date(now - 86_400_000).toDateString() ? "Yesterday" : new Date(at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    const g = groups[groups.length - 1];
    if (g && g.day === label) g.items.push(e);
    else groups.push({ day: label, items: [e] });
  }
  return (
    <div className="space-y-3">
      {groups.map((g) => (
        <div key={g.day}>
          <div className="sticky top-0 z-[1] -mx-1 bg-[var(--agx-tile-bg,rgba(246,245,243,0.92))] px-1 py-1 text-[11px] font-medium text-[var(--agx-ink-3)] backdrop-blur">{g.day}</div>
          <ol className="space-y-2">
            {g.items.map((e) => (
              <FeedItem key={e.seq} e={e} now={now} />
            ))}
          </ol>
        </div>
      ))}
    </div>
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

function FeedItem({ e, now }: { e: JournalEntry; now: number }) {
  const at = ms(e.at);
  const time = (
    <span className="shrink-0 text-[11px] tabular-nums text-[var(--agx-ink-3)]" title={clockTime(at)}>
      {timeAgo(e.at, now)}
    </span>
  );
  const chat = e.type === "chat" ? (e.detail as { text?: string } | undefined)?.text : undefined;
  if (chat) {
    return (
      <li className="rounded-[12px] bg-white/80 px-3 py-2">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-medium text-[var(--agx-ink-2)]">{e.by_kind === "user" ? "Your brief for this mission" : e.by ?? "Agent"}</span>
          {time}
        </div>
        <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--agx-ink)]">{chat}</p>
      </li>
    );
  }
  const strong = /mission|fill|order|refus|kill|close/i.test(e.type);
  return (
    <li className="flex items-start justify-between gap-3 px-1 py-0.5">
      <span className={`text-[12.5px] leading-relaxed ${strong ? "text-[var(--agx-ink)]" : "text-[var(--agx-ink-2)]"}`}>{journalSentence(e)}</span>
      {time}
    </li>
  );
}
