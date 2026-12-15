import { useMemo, useState } from "react";
import { oneOf, useUrlState } from "../lib/urlState";
import { ChevronDown, Loader2 } from "lucide-react";
import type { JournalEntry } from "../types";
import { journalSentence } from "../lib/plain";
import { EmptyState, PageTitle, Segmented, clockTime, timeAgo, useNow } from "./ui";

const FILTERS = ["all", "orders", "missions", "guards", "composer"] as const;
type Filter = (typeof FILTERS)[number];
const LABELS: Record<Filter, string> = { all: "All", orders: "Orders", missions: "Missions", guards: "Guardrails", composer: "Steps" };

function kindOf(t: string): Exclude<Filter, "all"> | "other" {
  if (t === "fill" || t.startsWith("action.") || t.startsWith("order.")) return "orders";
  if (t.startsWith("mission.") || t === "chat") return "missions";
  if (t.startsWith("kill") || t === "blocked" || /refus/.test(t) || t === "policy.changed") return "guards";
  if (t.startsWith("block.") || t === "signal" || t === "no_go") return "composer";
  return "other";
}

/** Who wrote an entry, in plain words. */
function byWords(by: string | undefined): string {
  switch (by) {
    case "user":
      return "you";
    case "host":
    case undefined:
      return "Agentix";
    case "composer":
      return "the strategy";
    case "policy":
      return "guardrails";
    default:
      return by;
  }
}

const KIND_WORD: Record<string, string> = { orders: "Order", missions: "Mission", guards: "Guardrail", composer: "Step", other: "System" };

/**
 * The journal: the one append-only record of what happened and why, for every strategy, orb and kill.
 * Ported from the old Journal panel, in plain words.
 */
export function JournalPage(props: {
  entries: JournalEntry[];
  strategyOf: (e: JournalEntry) => string | undefined;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  const now = useNow(10_000);
  const [filter, setFilter] = useUrlState<Filter>("tab", "all", oneOf(FILTERS));
  const [open, setOpen] = useState<number | null>(null);

  const shown = useMemo(() => (filter === "all" ? props.entries : props.entries.filter((e) => kindOf(e.type) === filter)), [props.entries, filter]);

  // Group by day so a day reads as one block
  const groups = useMemo(() => {
    const out: { day: string; items: JournalEntry[] }[] = [];
    for (const e of shown) {
      const at = Number(new Date(e.at));
      const d = new Date(at).toDateString();
      const label = d === new Date(now).toDateString() ? "Today" : d === new Date(now - 86_400_000).toDateString() ? "Yesterday" : new Date(at).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
      const g = out[out.length - 1];
      if (g && g.day === label) g.items.push(e);
      else out.push({ day: label, items: [e] });
    }
    return out;
  }, [shown, now]);

  return (
    <div className="space-y-5">
      <PageTitle
        title="Journal"
        sub="Every order, check and guardrail event, newest first. Nothing is ever edited or removed."
        right={<Segmented value={filter} options={[...FILTERS]} labels={LABELS} onChange={setFilter} />}
      />

      {shown.length === 0 ? (
        <EmptyState
          title={filter === "all" ? "Nothing written yet" : `No ${LABELS[filter].toLowerCase()} entries`}
          body="Deploy a strategy or pull the kill switch, and events show up here as they happen."
        />
      ) : (
        groups.map((g) => (
          <section key={g.day}>
            <h2 className="mb-2 px-1 text-[12px] font-medium text-[var(--agx-ink-3)]">{g.day}</h2>
            <div className="agx-tile overflow-hidden rounded-[16px]">
              <ul className="divide-y divide-[var(--agx-hairline)]">
                {g.items.map((e) => {
                  const kind = kindOf(e.type);
                  const expanded = open === e.seq;
                  const detail = e.detail ?? e.payload ?? e.data;
                  const strategy = props.strategyOf(e);
                  const bad = kind === "guards" && e.type !== "kill.lifted";
                  return (
                    <li key={e.seq}>
                      <button
                        type="button"
                        onClick={() => setOpen(expanded ? null : e.seq)}
                        aria-expanded={expanded}
                        className="grid w-full grid-cols-[64px_minmax(0,1fr)_auto] items-baseline gap-3 px-4 py-3 text-left transition-colors hover:bg-white/60"
                      >
                        <span className="text-[12px] tabular-nums text-[var(--agx-ink-3)]" title={`${clockTime(Number(new Date(e.at)))} · ${timeAgo(e.at, now)}`}>
                          {new Date(Number(new Date(e.at))).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                        </span>
                        <span className="min-w-0">
                          <span className={`block text-[13.5px] leading-snug ${bad ? "text-[var(--agx-negative)]" : "text-[var(--agx-ink)]"}`}>{journalSentence(e)}</span>
                          <span className="mt-0.5 block text-[11.5px] text-[var(--agx-ink-3)]">
                            {KIND_WORD[kind]}
                            {strategy ? ` · ${strategy}` : ""}
                            {e.missionId ? ` · mission #${e.missionId}` : ""}
                            {` · by ${byWords(e.by ?? e.by_kind)}`}
                          </span>
                        </span>
                        <ChevronDown className={`h-3.5 w-3.5 self-center text-[var(--agx-ink-3)] transition-transform duration-150 ${expanded ? "rotate-180" : ""}`} />
                      </button>
                      {expanded && (
                        <div className="border-t border-[var(--agx-hairline)] bg-black/[0.02] px-4 py-3 pl-[92px]">
                          <p className="text-[11.5px] text-[var(--agx-ink-3)]">
                            Entry #{e.seq} · {e.type}
                          </p>
                          {detail !== undefined && (
                            <pre className="font-mono-code mt-1.5 overflow-x-auto whitespace-pre-wrap break-all text-[11.5px] leading-relaxed text-[var(--agx-ink-2)]">
                              {JSON.stringify(detail, null, 2)}
                            </pre>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>
        ))
      )}

      {props.hasMore && (
        <div className="flex justify-center">
          <button
            type="button"
            disabled={props.loadingMore}
            onClick={props.onLoadMore}
            className="agx-pill inline-flex h-9 items-center gap-1.5 rounded-[10px] px-4 text-[13px] text-[var(--agx-ink)]"
          >
            {props.loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {props.loadingMore ? "Loading older entries…" : "Load older entries"}
          </button>
        </div>
      )}
    </div>
  );
}
