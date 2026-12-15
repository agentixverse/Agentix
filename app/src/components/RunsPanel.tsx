import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { api } from "../api";
import type { JournalEntry } from "../types";
import { journalSentence } from "../lib/plain";
import { formatUsd } from "../utils/format";
import { timeAgo, useNow } from "./ui";

/**
 * The Runs tab: every run of this saved strategy (each deployment of any of its versions), newest first, with its
 * missions and what each made or lost, from the books (GET /api/strategies/:id/runs). Click a mission to read its
 * journal, from the entries the app has loaded.
 */

type Usd = { amount: string } | null | undefined;
type Run = {
  deployment: { id: string; status: string; createdAt: number; versionId?: number; fillsCount?: number };
  missions: { id: number; state: string; created_at: number; realized_usd: Usd; unrealized_usd: Usd; by: string | null }[];
};

const usd = (u: Usd) => (u ? Number(u.amount) / 1e8 : undefined);
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${formatUsd(Math.abs(n))}`;
const tone = (n: number | undefined) => (n === undefined || Math.abs(n) < 0.005 ? "text-[var(--agx-ink-2)]" : n > 0 ? "text-[var(--agx-positive)]" : "text-[var(--agx-negative)]");
const STATUS: Record<string, string> = { live: "Running", running: "Running", paused: "Paused", stopped: "Stopped", winding_down: "Stopping", awaiting_approval: "Waiting for approval", failed: "Failed" };
const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const hm = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

export function RunsPanel({ strategyId, journal }: { strategyId: number | null; journal: JournalEntry[] }) {
  const now = useNow();
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    if (strategyId === null) return;
    let live = true;
    setRuns(null);
    setError(null);
    api
      .strategyRuns(strategyId)
      .then((r) => live && setRuns(r.runs as Run[]))
      .catch((e) => live && setError(e instanceof Error ? e.message : "Could not load the runs"));
    return () => {
      live = false;
    };
  }, [strategyId]);

  if (strategyId === null) return <p className="text-[13px] leading-relaxed text-[var(--agx-ink-3)]">Save and deploy this strategy; each run and its missions will show here.</p>;
  if (error) return <p className="text-[13px] text-[var(--agx-negative)]">{error}</p>;
  if (!runs) return <p className="text-[13px] text-[var(--agx-ink-3)]">Loading runs…</p>;
  if (runs.length === 0) return <p className="text-[13px] leading-relaxed text-[var(--agx-ink-3)]">Not deployed yet. Each run and its missions will show here.</p>;

  return (
    <div className="space-y-6">
      {runs.map((run) => {
        const realized = run.missions.reduce((n, m) => n + (usd(m.realized_usd) ?? 0), 0);
        const openUsd = run.missions.reduce((n, m) => n + (m.state === "closed" ? 0 : (usd(m.unrealized_usd) ?? 0)), 0);
        const traded = run.missions.filter((m) => usd(m.realized_usd) !== undefined || usd(m.unrealized_usd) !== undefined).length;
        return (
          <section key={run.deployment.id}>
            <header className="flex items-baseline justify-between gap-3">
              <h3 className="text-[13px] font-medium text-[var(--agx-ink)]">
                Run #{run.deployment.id} <span className="font-normal text-[var(--agx-ink-3)]">· {STATUS[run.deployment.status] ?? run.deployment.status}</span>
              </h3>
              <span className={`text-[13px] tabular-nums ${tone(realized)}`}>{traded ? signed(realized) : "—"}</span>
            </header>
            <p className="mt-0.5 text-[11.5px] tabular-nums text-[var(--agx-ink-3)]">
              since {day(run.deployment.createdAt)} · {run.deployment.fillsCount ?? 0} orders · {run.missions.length} missions
              {run.deployment.versionId ? ` · rules v${run.deployment.versionId}` : ""}
              {Math.abs(openUsd) >= 0.005 ? ` · ${signed(openUsd)} still open` : ""}
            </p>
            <ul className="mt-2 divide-y divide-[var(--agx-hairline)]">
              {run.missions.map((m) => {
                const r = usd(m.realized_usd);
                const u = m.state === "closed" ? undefined : usd(m.unrealized_usd);
                const result = r !== undefined ? signed(r) : u !== undefined ? `${signed(u)} open` : m.state === "closed" ? "no trades" : "watching";
                const isOpen = open === m.id;
                const entries = isOpen ? journal.filter((e) => String(e.missionId) === String(m.id)).sort((a, b) => a.seq - b.seq) : [];
                return (
                  <li key={m.id}>
                    <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : m.id)} className="flex w-full items-center gap-2 rounded-[8px] py-2 pl-0.5 pr-2 text-left hover:bg-black/[0.03]">
                      <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-[var(--agx-ink-3)] transition-transform ${isOpen ? "rotate-90" : ""}`} />
                      <span className="min-w-0 flex-1 text-[12.5px] text-[var(--agx-ink)]">
                        Mission #{m.id}
                        <span className="ml-1.5 text-[11.5px] tabular-nums text-[var(--agx-ink-3)]">
                          {day(m.created_at)} {hm(m.created_at)}
                          {m.state === "closed" ? "" : ` · ${m.state}`}
                        </span>
                      </span>
                      <span className={`shrink-0 text-[12.5px] tabular-nums ${r !== undefined ? tone(r) : u !== undefined ? tone(u) : "text-[var(--agx-ink-3)]"}`}>{result}</span>
                    </button>
                    {isOpen && (
                      <ol className="mb-2 ml-5 space-y-1.5 border-l border-[var(--agx-hairline-strong)] pl-3">
                        {entries.length === 0 ? (
                          <li className="text-[12px] text-[var(--agx-ink-3)]">Its journal is older than what's loaded; the Journal page has it.</li>
                        ) : (
                          entries.map((e) => (
                            <li key={e.seq} className="flex items-baseline justify-between gap-3 text-[12px] text-[var(--agx-ink-2)]">
                              <span className="min-w-0">{journalSentence(e)}</span>
                              <span className="shrink-0 text-[11px] tabular-nums text-[var(--agx-ink-3)]">{timeAgo(e.at, now)}</span>
                            </li>
                          ))
                        )}
                      </ol>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
