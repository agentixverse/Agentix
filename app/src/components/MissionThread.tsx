import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUp, Loader2, RotateCcw, Square } from "lucide-react";
import { api } from "../api";
import type { JournalEntry, MissionDetailData } from "../types";
import { journalSentence } from "../lib/plain";
import { useAgentConversation } from "../lib/useAgentConversation";
import { formatUsd } from "../utils/format";
import { MarkdownMessage } from "./MarkdownMessage";

/**
 * One mission as a conversation, filling the Missions tile: a compact header (back, pair, state, net P&L), the
 * mission's journal read as people talking (your questions, the agent's answers) with what the mission did in
 * between gathered into quiet activity groups, and a composer pinned to the bottom. The full facts sit in the
 * right inspector (onDetail); this view stays readable.
 */

const STATE: Record<string, { label: string; tone: string }> = {
  exploring: { label: "Watching", tone: "text-[var(--agx-positive)]" },
  live: { label: "Holding", tone: "text-[var(--agx-ink)]" },
  closing: { label: "Closing", tone: "text-[var(--agx-warning)]" },
  closed: { label: "Closed", tone: "text-[var(--agx-ink-3)]" },
};

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${formatUsd(Math.abs(n))}`;
const hm = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const dayLabel = (t: number) => {
  const d = new Date(t);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return "Today";
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
};
const atMs = (e: JournalEntry) => (typeof e.at === "number" ? e.at : Date.parse(e.at));

/** Drops a balanced "(rule: …)" aside: the raw rule text lives in the inspector, not the conversation. */
function dropRuleAsides(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; ) {
    const at = s.indexOf("(rule:", i);
    if (at < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, at).replace(/\s+$/, "");
    let depth = 0;
    let j = at;
    for (; j < s.length; j++) {
      if (s[j] === "(") depth++;
      else if (s[j] === ")" && --depth === 0) break;
    }
    i = j + 1;
  }
  return out;
}

/** An agent reply in plain words: no raw rules, no page context, local times. */
function cleanReply(text: string): string {
  return dropRuleAsides(text)
    .replace(/\s*Page:\s[\s\S]*$/, "")
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z/g, (iso) => {
      const t = Date.parse(iso);
      return Number.isFinite(t) ? `${dayLabel(t) === "Today" ? "" : `${dayLabel(t)} `}${hm(t)}` : iso;
    })
    .trim();
}

type Item =
  | { kind: "you"; key: string; at: number; text: string; pending?: boolean }
  | { kind: "agent"; key: string; at: number; text: string; name: string }
  | { kind: "activity"; key: string; at: number; lines: { key: string; at: number; text: string }[] };

function toItems(entries: JournalEntry[]): Item[] {
  const items: Item[] = [];
  for (const e of entries) {
    const at = atMs(e);
    const d = (e.detail ?? {}) as Record<string, unknown>;
    if (e.isDirections) continue; // the strategy's own instructions: the rules, shown in the inspector
    if ((e.type === "chat" || e.type === "scout.said") && typeof d.text === "string") {
      if (e.type === "chat" && e.by_kind === "user") {
        items.push({ kind: "you", key: `s${e.seq}`, at, text: d.text });
      } else {
        items.push({ kind: "agent", key: `s${e.seq}`, at, text: cleanReply(d.text), name: !e.by || e.by === "scout" ? "Scout" : e.by });
      }
      continue;
    }
    const text = journalSentence(e);
    const last = items.at(-1);
    if (last?.kind === "activity") {
      const prev = last.lines.at(-1);
      if (prev?.text === text) continue;
      // Avoid redundant back-to-back startup noise ("The strategy is watching prices" followed immediately by "Step ... is watching prices")
      if (
        prev &&
        prev.text === "The strategy is watching prices" &&
        /^Step\s+["“].+["”]\s+is watching prices$/i.test(text) &&
        Math.abs(at - prev.at) < 60_000
      ) {
        last.lines[last.lines.length - 1] = { key: `s${e.seq}`, at, text };
        continue;
      }
      last.lines.push({ key: `s${e.seq}`, at, text });
    } else items.push({ kind: "activity", key: `a${e.seq}`, at, lines: [{ key: `s${e.seq}`, at, text }] });
  }
  return items;
}

export function MissionThread({
  id,
  journal,
  onBack,
  onDetail,
}: {
  id: string;
  journal: JournalEntry[];
  onBack: () => void;
  onDetail: (d: MissionDetailData | null) => void;
}) {
  const [detail, setDetail] = useState<MissionDetailData | null>(null);
  const [history, setHistory] = useState<JournalEntry[]>([]);
  const [loadError, setLoadError] = useState("");
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [busyMode, setBusyMode] = useState<"steer" | "followUp">("steer");
  const [sendError, setSendError] = useState("");
  const feed = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const req = useRef(0);
  const onDetailRef = useRef(onDetail);
  onDetailRef.current = onDetail;

  // latest request wins; a slower earlier answer never overwrites a newer one
  const load = useCallback(() => {
    const n = ++req.current;
    api
      .mission(id)
      .then((d) => {
        if (n !== req.current) return;
        setDetail(d);
        setLoadError("");
        setHistory((prev) => {
          const m = new Map(prev.map((e) => [e.seq, e]));
          for (const e of d.entries) m.set(e.seq, e);
          return [...m.values()];
        });
        onDetailRef.current(d);
      })
      .catch((e) => {
        if (n === req.current) setLoadError(e instanceof Error ? e.message : "Could not load this mission.");
      });
  }, [id]);

  const missionAgent = useAgentConversation("mission", id, {
    onIdle: () => load(),
  });

  useEffect(() => {
    setDetail(null);
    setHistory([]);
    setLoadError("");
    setSendError("");
    setSubmitting(false);
    setText("");
    stick.current = true;
    load();
    return () => {
      req.current++;
      onDetailRef.current(null);
    };
  }, [id, load]);

  // this mission's new entries arrive on the journal: show them now, refetch the figures quietly
  const mine = journal.filter((e) => e.missionId === id);
  const lastLive = mine.reduce((n, e) => Math.max(n, e.seq), 0);
  const seen = useRef(lastLive);
  useEffect(() => {
    if (lastLive <= seen.current) return;
    seen.current = lastLive;
    const t = setTimeout(load, 400);
    return () => clearTimeout(t);
  }, [lastLive, load]);

  // an open position's mark moves without journal entries: refresh every 30 s while it is open
  const open = detail ? detail.state !== "closed" : false;
  useEffect(() => {
    if (!open) return;
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [open, load]);

  const merged = new Map(history.map((e) => [e.seq, e]));
  for (const e of mine) merged.set(e.seq, e);
  const entries = [...merged.values()].sort((a, b) => a.seq - b.seq);
  const items = toItems(entries);

  const lastKey = `${entries.at(-1)?.seq ?? 0}:${missionAgent.partialText.length}:${missionAgent.tools.length}:${missionAgent.busy ? 1 : 0}:${sendError ? 1 : 0}`;
  useLayoutEffect(() => {
    const el = feed.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lastKey, detail === null]);

  const send = async () => {
    const question = text.trim();
    if (!question || submitting) return;
    setSubmitting(true);
    setSendError("");
    stick.current = true;
    try {
      const mode = missionAgent.busy ? busyMode : "input";
      await missionAgent.submit(question, mode);
      setText("");
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not send your message.");
    } finally {
      setSubmitting(false);
    }
  };

  const st = detail ? STATE[detail.state] ?? { label: detail.state, tone: "text-[var(--agx-ink-2)]" } : null;
  const net = detail && (detail.realizedUsd !== undefined || detail.unrealizedUsd !== undefined)
    ? (detail.realizedUsd ?? 0) + (detail.state === "closed" ? 0 : detail.unrealizedUsd ?? 0)
    : undefined;
  const netTone = net === undefined || Math.abs(net) < 0.005 ? "text-[var(--agx-ink-2)]" : net > 0 ? "text-[var(--agx-positive)]" : "text-[var(--agx-negative)]";
  const pnl = !detail ? "" : net !== undefined ? signed(net) : detail.hasFills ? "Unpriced" : "No trades";
  const closed = detail?.state === "closed";

  let lastDay = "";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-[var(--agx-hairline)] px-4 py-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to missions"
          title="Back to missions"
          className="-ml-1.5 grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-[var(--agx-ink-2)] transition-colors hover:bg-black/[0.05] hover:text-[var(--agx-ink)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <h3 className="min-w-0 flex-1 truncate text-[14px] font-medium tracking-[-0.01em] text-[var(--agx-ink)]">
          Mission #{id}
        </h3>
        {detail && (
          <div className="flex shrink-0 items-center gap-2 text-[12px] tabular-nums lg:hidden">
            {st && <span className="text-[var(--agx-ink-2)]">{st.label}</span>}
            {net !== undefined && <span className={`font-medium ${netTone}`}>{pnl}</span>}
          </div>
        )}
      </header>

      <div
        ref={feed}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        className="agx-tile-scroll min-h-0 flex-1 overflow-y-auto px-4 py-5 [overflow-wrap:anywhere] sm:px-6"
      >
        <div className="mx-auto flex max-w-[680px] flex-col gap-3">
          {!detail && !loadError && (
            <p className="flex items-center gap-2 py-6 text-[12.5px] text-[var(--agx-ink-3)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading the mission…
            </p>
          )}
          {loadError && !detail && <p className="py-6 text-[12.5px] text-[var(--agx-negative)]">{loadError}</p>}
          {detail && items.length === 0 && (
            <p className="py-6 text-center text-[12.5px] text-[var(--agx-ink-3)]">Nothing has happened yet. Ask what this mission is waiting for.</p>
          )}
          {items.map((it) => {
            const d = dayLabel(it.at);
            const sep = d !== lastDay ? ((lastDay = d), d) : null;
            return (
              <div key={it.key} className="flex flex-col gap-3">
                {sep && (
                  <div className="flex items-center gap-3 pt-1 text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--agx-ink-3)]">
                    <span className="h-px flex-1 bg-[var(--agx-hairline)]" />
                    {sep}
                    <span className="h-px flex-1 bg-[var(--agx-hairline)]" />
                  </div>
                )}
                {it.kind === "activity" && (
                  <ul className="space-y-0.5 py-0.5">
                    {it.lines.map((l) => (
                      <li key={l.key} className="flex items-baseline gap-3 py-[3px] text-[12px] leading-snug text-[var(--agx-ink-3)]">
                        <span className="min-w-0 flex-1">{l.text}</span>
                        <span className="shrink-0 text-[10.5px] tabular-nums opacity-80">{hm(l.at)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {it.kind === "you" && (
                  <div className="flex flex-col items-end gap-1 pl-10">
                    <div className={`max-w-full whitespace-pre-wrap rounded-[16px] rounded-br-[6px] bg-black/[0.06] px-3.5 py-2 text-[13px] leading-relaxed text-[var(--agx-ink)] ${it.pending ? "opacity-60" : ""}`}>
                      {it.text}
                    </div>
                    <span className="pr-1 text-[10.5px] tabular-nums text-[var(--agx-ink-3)]">{it.pending ? "Sending…" : hm(it.at)}</span>
                  </div>
                )}
                {it.kind === "agent" && (
                  <div className="flex flex-col items-start gap-1 pr-6">
                    <span className="pl-1 text-[11px] text-[var(--agx-ink-3)]">
                      {it.name} <span className="tabular-nums">· {hm(it.at)}</span>
                    </span>
                    <div className="max-w-full rounded-[16px] rounded-tl-[6px] bg-[var(--agx-surface-elevated)]/80 px-3.5 py-2.5 shadow-[0_0_0_1px_var(--agx-hairline)]">
                      <MarkdownMessage content={it.text} />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {(submitting || missionAgent.busy || missionAgent.partialText) && (
            <div className="flex flex-col items-start gap-1.5 pr-6">
              {missionAgent.tools.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pl-1">
                  {missionAgent.tools.map((t) => (
                    <span key={t.callId || t.taskId} className="inline-flex items-center gap-1 rounded-full border border-[var(--agx-hairline)] bg-white/80 px-2 py-0.5 text-[10.5px] text-[var(--agx-ink-2)]">
                      {(t.status === "pending" || t.status === "running") && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                      {t.toolName.replace(/_/g, " ")}
                    </span>
                  ))}
                </div>
              )}
              {missionAgent.partialText ? (
                <div className="max-w-full rounded-[16px] rounded-tl-[6px] bg-[var(--agx-surface-elevated)]/80 px-3.5 py-2.5 shadow-[0_0_0_1px_var(--agx-hairline)]">
                  <MarkdownMessage content={missionAgent.partialText} streaming={missionAgent.busy} />
                </div>
              ) : (
                <div className="flex items-center gap-2 pl-1 text-[11.5px] text-[var(--agx-ink-3)]">
                  <Loader2 className="h-3 w-3 animate-spin" /> Thinking…
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="shrink-0 border-t border-[var(--agx-hairline)] px-3 pb-3 pt-2.5 sm:px-4">
        <div className="mx-auto max-w-[680px]">
          {(!missionAgent.configured || missionAgent.runFailure?.reason === "no_model") && (
            <p role="status" className="mb-1.5 rounded-[8px] bg-amber-50/90 px-2.5 py-1.5 text-[11.5px] text-amber-950">
              No language model configured. Configure <code className="font-mono">AGENTIX_MODEL</code> and{" "}
              <code className="font-mono">OPENAI_API_KEY</code> to ask the mission agent.
            </p>
          )}
          {missionAgent.runFailure && missionAgent.runFailure.reason !== "no_model" && !missionAgent.busy && (
            <div role="alert" className="mb-1.5 flex items-center justify-between gap-2 rounded-[8px] bg-red-50/80 px-2.5 py-1.5 text-[11.5px] text-[var(--agx-negative)]">
              <span>{missionAgent.runFailure.detail ?? `Run failed (${missionAgent.runFailure.reason}).`}</span>
              {missionAgent.runFailure.retryable && (
                <button
                  type="button"
                  onClick={() => void missionAgent.continueRun()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-[var(--agx-ink)] shadow-[0_0_0_1px_var(--agx-hairline)]"
                >
                  <RotateCcw className="h-2.5 w-2.5" /> Retry
                </button>
              )}
            </div>
          )}
          {sendError && (
            <p role="alert" className="mb-1.5 px-1 text-[11.5px] text-[var(--agx-negative)]">
              {sendError}
            </p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
            className="flex flex-col gap-1.5 rounded-[14px] bg-[var(--agx-surface-elevated)]/75 py-1.5 pl-3.5 pr-1.5 shadow-[0_0_0_1px_var(--agx-hairline)] focus-within:shadow-[0_0_0_1px_var(--agx-hairline-strong)]"
          >
            <div className="flex items-center gap-1.5">
              <input
                aria-label={`Message Mission #${id}`}
                placeholder={
                  missionAgent.busy
                    ? busyMode === "steer"
                      ? "Steer the active run…"
                      : "Queue a follow-up…"
                    : closed
                      ? `Ask how Mission #${id} went…`
                      : `Ask about Mission #${id}…`
                }
                value={text}
                onChange={(e) => setText(e.target.value)}
                disabled={submitting}
                className="min-w-0 flex-1 bg-transparent py-1 text-[13px] text-[var(--agx-ink)] placeholder:text-[var(--agx-ink-3)] focus-visible:outline-none"
              />
              {missionAgent.busy && (
                <>
                  <button
                    type="button"
                    onClick={() => setBusyMode(busyMode === "steer" ? "followUp" : "steer")}
                    className="rounded-full bg-black/[0.06] px-2 py-0.5 text-[11px] font-medium text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
                    title="Toggle between Steer and Follow-up"
                  >
                    {busyMode === "steer" ? "Steer" : "Follow-up"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void missionAgent.abort()}
                    aria-label="Stop"
                    className="flex h-8 items-center gap-1 rounded-[9px] border border-[var(--agx-hairline-strong)] bg-white px-2 text-[11.5px] font-medium text-[var(--agx-ink)]"
                  >
                    <Square className="h-3 w-3 fill-current" /> Stop
                  </button>
                </>
              )}
              <button
                type="submit"
                disabled={submitting || !text.trim()}
                aria-label={missionAgent.busy ? (busyMode === "steer" ? "Steer" : "Queue follow-up") : "Send message"}
                className="agx-pill-dark grid size-8 shrink-0 place-items-center rounded-[10px] disabled:opacity-40"
              >
                {submitting ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowUp className="size-3.5" />}
              </button>
            </div>
          </form>
          <p className="mt-1.5 px-1 text-[10.5px] text-[var(--agx-ink-3)]">
            {closed
              ? "Closed mission · text-only answers over recorded journal history (no live tools)."
              : "Questions only. The mission's rules don't change from here."}
          </p>
        </div>
      </div>
    </div>
  );
}
