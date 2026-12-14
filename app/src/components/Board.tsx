import { useMemo, useState } from "react";
import { ArrowUp, Loader2, Pause, Play, Square } from "lucide-react";
import type { JournalEntry } from "../types";
import { journalSentence, strategyTitle } from "../lib/plain";
import type { HomeStrategy, ReplayState } from "./BuildHome";
import { EmptyState, PageTitle, Pill, Segmented, clockTime, timeAgo, useNow } from "./ui";

type Sort = "recent" | "name" | "orders";

export interface BoardColumn extends HomeStrategy {
  /** Journal entries of this strategy's missions, newest first. */
  feed: JournalEntry[];
  orbName?: string;
}

/**
 * One column per strategy, side by side. Each column is that strategy's own lane:
 * what it is doing now, and everything its missions wrote to the journal, newest on top.
 */
export function StrategiesBoard(props: {
  columns: BoardColumn[];
  loading: boolean;
  replays: Record<string, ReplayState>;
  asking: string | null;
  onOpen: (c: BoardColumn) => void;
  onAsk: (c: BoardColumn, text: string) => void;
  onPause: (c: BoardColumn) => void;
  onResume: (c: BoardColumn) => void;
  onStop: (c: BoardColumn) => void;
  onNew: () => void;
}) {
  const now = useNow(10_000);
  const [sort, setSort] = useState<Sort>("recent");

  const columns = useMemo(() => {
    const last = (c: BoardColumn) =>
      Math.max(
        c.feed[0] ? Number(new Date(c.feed[0].at)) : 0,
        Number(new Date(c.deployment?.createdAt ?? 0)),
        c.saved?.updatedAt ?? c.saved?.createdAt ?? 0,
      );
    const out = [...props.columns];
    if (sort === "name") out.sort((a, b) => strategyTitle(a.strategy).localeCompare(strategyTitle(b.strategy)));
    else if (sort === "orders") out.sort((a, b) => (b.deployment?.fillsCount ?? -1) - (a.deployment?.fillsCount ?? -1));
    else out.sort((a, b) => last(b) - last(a));
    return out;
  }, [props.columns, sort]);

  return (
    <div className="agx-enter">
      <PageTitle
        title="Strategies"
        sub="Every strategy in its own column. Several can run at once; each one runs once at a time."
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
            body="Describe a trade idea on Home. Once you save or deploy it, it gets its own column here."
            action={<Pill dark onClick={props.onNew}>Describe an idea</Pill>}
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
}: {
  c: BoardColumn;
  now: number;
  replay: ReplayState | undefined;
  asking: boolean;
  onOpen: (c: BoardColumn) => void;
  onAsk: (c: BoardColumn, text: string) => void;
  onPause: (c: BoardColumn) => void;
  onResume: (c: BoardColumn) => void;
  onStop: (c: BoardColumn) => void;
}) {
  const [text, setText] = useState("");
  const d = c.deployment;
  const live = d && ["live", "running"].includes(d.status);
  const paused = d?.status === "paused";
  const deployed = live || paused || d?.status === "awaiting_approval" || d?.status === "winding_down";

  const state = !d ? "Not deployed" : live ? "Running" : paused ? "Paused" : d.status === "winding_down" ? "Stopping" : d.status === "awaiting_approval" ? "Waiting for approval" : "Stopped";
  const meta = [
    d ? `${c.orbName ?? "Orb"} · started ${timeAgo(d.createdAt, now)}` : c.saved ? `Saved ${timeAgo(c.saved.updatedAt ?? c.saved.createdAt, now)}` : undefined,
    c.saved ? `v${c.saved.versionId}` : d?.versionId ? `v${d.versionId}` : undefined,
  ].filter(Boolean);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || asking) return;
    onAsk(c, t);
    setText("");
  };

  return (
    <section className="agx-tile flex h-[calc(100vh-150px)] min-h-[420px] w-[330px] shrink-0 snap-start flex-col rounded-[18px]">
      <header className="border-b border-[var(--agx-hairline)] p-4 pb-3">
        <div className="flex items-start justify-between gap-2">
          <button type="button" onClick={() => onOpen(c)} className="min-w-0 text-left">
            <h2 className="truncate text-[15px] text-[var(--agx-ink)] hover:underline">{strategyTitle(c.strategy)}</h2>
          </button>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              live ? "bg-[var(--agx-ink)] text-white" : paused ? "bg-[var(--agx-warning-soft)] text-[var(--agx-warning)]" : "bg-black/[0.05] text-[var(--agx-ink-2)]"
            }`}
          >
            {state}
          </span>
        </div>
        {meta.length > 0 && <p className="mt-0.5 text-[12px] text-[var(--agx-ink-3)]">{meta.join(" · ")}</p>}

        <dl className="mt-3 grid grid-cols-3 gap-1.5">
          <Stat label="Orders" value={d ? String(d.fillsCount ?? 0) : "—"} />
          <Stat label="Missions" value={d ? String(new Set(c.feed.map((e) => e.missionId).filter(Boolean)).size) : "—"} />
          <Stat
            label="Replay 30d"
            value={
              !replay ? "—" : replay.state === "loading" ? "…" : replay.state === "error" ? "Failed" : `${replay.ret >= 0 ? "+" : ""}${replay.ret.toFixed(2)}%`
            }
            title={replay?.state === "error" ? replay.error : replay?.state === "done" && replay.hold !== undefined ? `Holding made ${replay.hold.toFixed(2)}%` : undefined}
          />
        </dl>

        <div className="mt-3 flex gap-1.5">
          <Pill dark onClick={() => onOpen(c)}>Open</Pill>
          {live && (
            <Pill onClick={() => onPause(c)}>
              <Pause className="h-3.5 w-3.5" /> Pause
            </Pill>
          )}
          {paused && (
            <Pill onClick={() => onResume(c)}>
              <Play className="h-3.5 w-3.5" /> Resume
            </Pill>
          )}
          {deployed && (
            <Pill danger onClick={() => onStop(c)}>
              <Square className="h-3 w-3" /> Stop
            </Pill>
          )}
        </div>
      </header>

      <ol className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {c.feed.length === 0 ? (
          <li className="px-1 py-2 text-[12.5px] leading-relaxed text-[var(--agx-ink-3)]">
            {d ? "Nothing written yet. Its checks, orders and refusals land here as they happen." : "Not deployed, so nothing has happened yet. Open it to replay and deploy."}
          </li>
        ) : (
          c.feed.slice(0, 80).map((e) => <FeedItem key={e.seq} e={e} now={now} />)
        )}
      </ol>

      <form onSubmit={submit} className="border-t border-[var(--agx-hairline)] p-2.5">
        <div className="flex items-center gap-1.5 rounded-[12px] bg-white/70 px-2.5 py-1.5">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Ask to change it (opens a draft)…"
            title="Opens it in the Composer as a new draft. A running copy keeps its rules until you deploy again."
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

function Stat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="rounded-[10px] bg-black/[0.035] px-2.5 py-1.5" title={title}>
      <dt className="text-[10.5px] text-[var(--agx-ink-3)]">{label}</dt>
      <dd className="text-[14px] tabular-nums text-[var(--agx-ink)]">{value}</dd>
    </div>
  );
}

function FeedItem({ e, now }: { e: JournalEntry; now: number }) {
  const at = Number(new Date(e.at));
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
