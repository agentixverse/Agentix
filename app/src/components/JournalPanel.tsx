import { useMemo, useState } from "react";
import { BookOpen, ChevronDown, Loader2, Radio, RefreshCw } from "lucide-react";
import type { JournalEntry } from "../types";
import { formatDateTime } from "../utils/format";

interface JournalPanelProps {
  entries: JournalEntry[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  sseConnected: boolean;
  onRefresh: () => Promise<void>;
  onLoadMore: () => Promise<void>;
}

const FILTER_GROUPS = [
  { id: "all", label: "All Events" },
  { id: "fills", label: "Fills & Actions" },
  { id: "missions", label: "Missions" },
  { id: "kills", label: "Kills & Guardrails" },
  { id: "composer", label: "Composer Blocks" },
] as const;

type FilterId = (typeof FILTER_GROUPS)[number]["id"];

export function JournalPanel({
  entries,
  loading,
  loadingMore,
  hasMore,
  sseConnected,
  onRefresh,
  onLoadMore,
}: JournalPanelProps) {
  const [filter, setFilter] = useState<FilterId>("all");
  const [expandedSeq, setExpandedSeq] = useState<number | null>(null);

  const filtered = useMemo(() => {
    if (filter === "all") return entries;
    return entries.filter((e) => {
      const t = e.type;
      if (filter === "fills") return t === "fill" || t.startsWith("action.") || t.startsWith("order.");
      if (filter === "missions") return t.startsWith("mission.");
      if (filter === "kills") return t.startsWith("kill") || t === "blocked" || t === "policy.changed";
      if (filter === "composer") return t.startsWith("block.") || t === "signal" || t === "no_go";
      return true;
    });
  }, [entries, filter]);

  const badgeTone = (type: string) => {
    if (type === "fill" || type === "mission.started") {
      return { bg: "var(--agx-positive-soft)", fg: "var(--agx-positive)" };
    }
    if (type === "kill" || type === "blocked" || type.includes("refused") || type.includes("failed")) {
      return { bg: "var(--agx-negative-soft)", fg: "var(--agx-negative)" };
    }
    if (type === "kill.lifted" || type === "mission.closed") {
      return { bg: "var(--agx-warning-soft)", fg: "var(--agx-warning)" };
    }
    return { bg: "rgba(25,23,24,0.06)", fg: "var(--agx-ink-2)" };
  };

  return (
    <div className="space-y-5 agx-enter">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[22px] font-normal tracking-[-0.025em] text-[var(--agx-ink)]">
            Execution Journal &amp; Mission Timeline
          </h2>
          <p className="mt-0.5 text-[13px] text-[var(--agx-ink-2)]">
            Append-only SQLite audit record of every real paper trade, Door refusal, kill switch, and Composer state transition — strictly separate from Strategy History drafts.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="agx-pill inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[11.5px] text-[var(--agx-ink-2)]">
            <Radio
              className={`h-3 w-3 ${sseConnected ? "text-[var(--agx-positive)]" : "text-[var(--agx-ink-3)]"}`}
            />
            <span>{sseConnected ? "SSE live" : "Polling"}</span>
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={() => onRefresh()}
            className="agx-pill inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[12px] font-medium text-[var(--agx-ink)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-1.5">
        {FILTER_GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            onClick={() => setFilter(g.id)}
            className={`rounded-[8px] px-3 py-1.5 text-[12px] font-medium transition-colors ${
              filter === g.id
                ? "bg-[var(--agx-ink)] text-white"
                : "bg-white/60 text-[var(--agx-ink-2)] hover:bg-white hover:text-[var(--agx-ink)]"
            }`}
          >
            {g.label}
          </button>
        ))}
      </div>

      {/* Journal Feed */}
      <div className="agx-tile rounded-[16px] overflow-hidden">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-14 text-center">
            <BookOpen className="h-6 w-6 text-[var(--agx-ink-3)] mb-2" />
            <div className="text-[13.5px] font-medium text-[var(--agx-ink)]">No execution events match</div>
            <p className="mt-1 text-[12px] text-[var(--agx-ink-2)]">
              Submit a paper order, deploy a strategy, or toggle a kill switch to see live entries stream here.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-black/[0.06]">
            {filtered.map((entry) => {
              const tone = badgeTone(entry.type);
              const expanded = expandedSeq === entry.seq;
              const rawDetail = entry.detail ?? entry.payload ?? entry.data;
              return (
                <div key={`${entry.seq}-${entry.id ?? entry.type}`} className="bg-white/55 transition-colors hover:bg-white/80">
                  <button
                    type="button"
                    onClick={() => setExpandedSeq(expanded ? null : entry.seq)}
                    className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left"
                  >
                    <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                      <span className="font-mono-code w-11 text-[11px] text-[var(--agx-ink-3)] tabular-nums">
                        #{entry.seq}
                      </span>
                      <span
                        className="rounded-[6px] px-2 py-0.5 font-mono-code text-[11px] font-medium"
                        style={{ background: tone.bg, color: tone.fg }}
                      >
                        {entry.type}
                      </span>
                      <span className="truncate text-[13px] font-medium text-[var(--agx-ink)]">
                        {entry.summary ?? entry.type}
                      </span>
                      {entry.missionId && (
                        <span className="rounded-[5px] bg-black/[0.05] px-1.5 py-0.5 text-[10.5px] text-[var(--agx-ink-2)]">
                          Mission #{entry.missionId}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-3 text-[11.5px] text-[var(--agx-ink-3)] tabular-nums">
                      <span>by {entry.by ?? entry.by_kind ?? "host"}</span>
                      <span>{formatDateTime(entry.at)}</span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform duration-150 ${
                          expanded ? "rotate-180" : ""
                        }`}
                      />
                    </div>
                  </button>

                  {expanded && rawDetail !== undefined && (
                    <div className="border-t border-black/[0.05] bg-black/[0.025] px-4 py-3">
                      <pre className="font-mono-code overflow-x-auto text-[11px] leading-relaxed text-[var(--agx-ink-2)]">
                        {JSON.stringify(rawDetail, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {hasMore && (
          <div className="border-t border-black/[0.06] bg-white/40 p-3 text-center">
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => onLoadMore()}
              className="agx-pill inline-flex h-8 items-center gap-1.5 rounded-[8px] px-4 text-[12px] font-medium text-[var(--agx-ink)]"
            >
              {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{loadingMore ? "Loading older entries..." : "Load Older Entries"}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
