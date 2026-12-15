import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { api } from "../api";
import type { JournalEntry, MissionDetailData } from "../types";
import { MissionThread } from "./MissionThread";
import { formatUsd } from "../utils/format";
import { timeAgo, useNow } from "./ui";

/**
 * The Missions page: every deployment of this saved strategy, newest first, with its missions and what each made or
 * lost from the books (GET /api/strategies/:id/runs). Active deployments sit on top; stopped earlier deployments
 * sit in a collapsible history group so it is immediately clear which version is live and why past runs are separate.
 */

type Usd = { amount: string } | null | undefined;
type MissionRow = { id: number; hasFills: boolean; state: string; created_at: number; realized_usd: Usd; unrealized_usd: Usd; by: string | null };
type Run = {
  deployment: {
    id: string;
    status: string;
    createdAt: number;
    versionId?: number;
    versionNumber?: number;
    latestVersionNumber?: number;
    lastEvalAt?: number;
    fillsCount?: number;
  };
  missions: MissionRow[];
};

const ACTIVE_STATUSES = new Set(["live", "running", "starting", "paused", "winding_down", "awaiting_approval"]);
const LIVE_STATUSES = new Set(["live", "running"]);

const usd = (u: Usd) => (u ? Number(u.amount) / 1e8 : undefined);
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${formatUsd(Math.abs(n))}`;
const tone = (n: number | undefined) => (n === undefined || Math.abs(n) < 0.005 ? "text-[var(--agx-ink-2)]" : n > 0 ? "text-[var(--agx-positive)]" : "text-[var(--agx-negative)]");
const STATUS: Record<string, string> = {
  live: "Running",
  running: "Running",
  starting: "Starting",
  paused: "Paused",
  stopped: "Stopped",
  winding_down: "Stopping",
  awaiting_approval: "Waiting for approval",
  failed: "Failed",
};
const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const hm = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function missionResult(m: MissionRow): { label: string; title?: string; toneClass: string } {
  const r = usd(m.realized_usd);
  const u = m.state === "closed" ? undefined : usd(m.unrealized_usd);
  if (r !== undefined) return { label: signed(r), toneClass: tone(r) };
  if (u !== undefined) return { label: `${signed(u)} open`, toneClass: tone(u) };
  if (m.hasFills) return { label: "Unpriced", toneClass: tone(undefined) };
  if (m.state === "exploring") return { label: "Watching", title: "Watching market bars for the entry rule", toneClass: "text-[var(--agx-positive)]" };
  if (m.state === "live") return { label: "Holding", toneClass: "text-[var(--agx-ink)]" };
  if (m.state === "closing") return { label: "Closing", toneClass: "text-[var(--agx-warning)]" };
  if (m.by === "host") return { label: "Restarted · no trades", title: "Closed when the host restarted before any trade opened", toneClass: "text-[var(--agx-ink-3)]" };
  if (m.by === "user" || m.by === "kill") return { label: "Stopped · no trades", title: "Closed when this deployment was stopped or paused", toneClass: "text-[var(--agx-ink-3)]" };
  return { label: "Closed · no trades", toneClass: "text-[var(--agx-ink-3)]" };
}

function DeploymentSection({
  run,
  now,
  onOpenMission,
  defaultExpanded = true,
}: {
  run: Run;
  now: number;
  onOpenMission: (id: number) => void;
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const isLive = LIVE_STATUSES.has(run.deployment.status);
  const isActive = ACTIVE_STATUSES.has(run.deployment.status);
  const realized = run.missions.reduce((n, m) => n + (usd(m.realized_usd) ?? 0), 0);
  const openUsd = run.missions.reduce((n, m) => n + (m.state === "closed" ? 0 : (usd(m.unrealized_usd) ?? 0)), 0);
  const traded = run.missions.filter(m => m.hasFills);
  const total = traded.length && traded.every(m => (m.state === "closed" ? m.realized_usd : m.unrealized_usd) != null)
    ? realized + openUsd : undefined;
  const activeMissions = run.missions.filter((m) => m.state !== "closed").length;
  const vNum = run.deployment.versionNumber ?? run.deployment.versionId;
  const latestV = run.deployment.latestVersionNumber;
  const isOlderVersion = run.deployment.versionNumber !== undefined && latestV !== undefined && run.deployment.versionNumber < latestV;
  const statusLabel = STATUS[run.deployment.status] ?? run.deployment.status;
  const orders = run.deployment.fillsCount ?? 0;

  const metaHover = [
    `${isActive ? "Deployed" : "Ran from"} ${day(run.deployment.createdAt)}`,
    `${run.missions.length} ${run.missions.length === 1 ? "mission" : "missions"}`,
    run.deployment.lastEvalAt ? `last bar ${timeAgo(run.deployment.lastEvalAt, now)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section className={isActive ? "" : "rounded-[12px] bg-black/[0.025] px-3.5 py-2.5"}>
      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {!isActive && (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
                className="-ml-1 grid h-5 w-5 place-items-center rounded-[6px] text-[var(--agx-ink-3)] hover:bg-black/[0.05] hover:text-[var(--agx-ink)]"
                title={expanded ? "Hide missions" : "Show missions"}
              >
                <ChevronRight className={`h-3.5 w-3.5 transition-transform ${expanded ? "rotate-90" : ""}`} />
              </button>
            )}
            <h3 className="text-[14px] font-medium tracking-[-0.01em] text-[var(--agx-ink)]">
              Deployment #{run.deployment.id}
            </h3>
            {vNum !== undefined && (
              <span
                className={`rounded-[6px] px-1.5 py-px text-[11px] tabular-nums ${
                  isOlderVersion ? "bg-[var(--agx-warning-soft)] text-[var(--agx-warning)]" : "bg-black/[0.055] text-[var(--agx-ink-2)]"
                }`}
                title={isOlderVersion ? `Pinned to Rules v${vNum}; v${latestV} is saved` : `Pinned to Rules v${vNum}`}
              >
                v{vNum}
                {isActive && isOlderVersion ? ` · v${latestV} saved` : ""}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12px] tabular-nums text-[var(--agx-ink-3)]" title={metaHover}>
            <span className={isLive ? "font-medium text-[var(--agx-ink)]" : ""}>{statusLabel}</span>
            {" · "}
            {day(run.deployment.createdAt)}
            {" · "}
            {orders} {orders === 1 ? "order" : "orders"}
            {Math.abs(openUsd) >= 0.005 ? ` · ${signed(openUsd)} open` : ""}
          </p>
        </div>
        <span className={`shrink-0 pt-0.5 text-[13.5px] tabular-nums ${tone(total)}`} title="Net P&L for this deployment">
          {total !== undefined ? signed(total) : traded.length ? "Unpriced" : "—"}
        </span>
      </header>

      {isLive && activeMissions === 0 && (
        <p className="mt-2 rounded-[9px] bg-black/[0.03] px-2.5 py-1.5 text-[11.5px] text-[var(--agx-ink-2)]">
          No mission currently watching — waiting for the next scheduled check.
        </p>
      )}

      {expanded && (
        <ul className="mt-2 divide-y divide-[var(--agx-hairline)]">
          {run.missions.length === 0 ? (
            <li className="py-2 text-[12px] text-[var(--agx-ink-3)]">No missions started yet.</li>
          ) : (
            run.missions.map((m) => {
              const res = missionResult(m);
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => onOpenMission(m.id)}
                    className="group flex w-full cursor-pointer items-center gap-2 rounded-[8px] py-2 pl-0.5 pr-2 text-left transition-colors hover:bg-black/[0.04] focus-visible:bg-black/[0.04]"
                  >
                    <span className="min-w-0 flex-1 pl-1.5 text-[12.5px] text-[var(--agx-ink)]">
                      Mission #{m.id}
                      <span className="ml-1.5 text-[11.5px] tabular-nums text-[var(--agx-ink-3)]">
                        {day(m.created_at)} {hm(m.created_at)}
                      </span>
                    </span>
                    <span title={res.title} className={`shrink-0 text-[12px] tabular-nums ${res.toneClass}`}>
                      {res.label}
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--agx-ink-3)] transition-transform group-hover:translate-x-0.5" />
                  </button>
                </li>
              );
            })
          )}
        </ul>
      )}
    </section>
  );
}

// journal entries that change a deployment's missions or their figures
const RELEVANT = /^(mission\.|fill|order|deployment\.|blocked|kill)/;

export function RunsPanel({
  strategyId,
  journal,
  missionId,
  onSelectMission,
  onDetail,
}: {
  strategyId: number | null;
  journal: JournalEntry[];
  missionId: string | null;
  onSelectMission: (id: string | null) => void;
  onDetail: (d: MissionDetailData | null) => void;
}) {
  const now = useNow();
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showPast, setShowPast] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const listTop = useRef(0);

  useEffect(() => {
    if (strategyId === null) return;
    let live = true;
    setRuns(null);
    setError(null);
    api
      .strategyRuns(strategyId)
      .then((r) => live && setRuns(r.runs as Run[]))
      .catch((e) => live && setError(e instanceof Error ? e.message : "Could not load deployments"));
    return () => {
      live = false;
    };
  }, [strategyId]);

  // new missions, fills and closes arrive on the journal; refetch quietly (keeping what's shown) when one does
  const relevantSeq = journal.reduce((n, e) => (RELEVANT.test(e.type) ? Math.max(n, e.seq) : n), 0);
  const seenSeq = useRef(relevantSeq);
  useEffect(() => {
    if (strategyId === null || relevantSeq <= seenSeq.current) return;
    seenSeq.current = relevantSeq;
    let live = true;
    const t = setTimeout(() => {
      api
        .strategyRuns(strategyId)
        .then((r) => live && setRuns(r.runs as Run[]))
        .catch(() => undefined);
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [relevantSeq, strategyId]);

  // a selected mission must belong to this strategy's runs; anything else drops back to the list
  const known = runs ? runs.some((r) => r.missions.some((m) => String(m.id) === missionId)) : null;
  useEffect(() => {
    if (missionId !== null && known === false) onSelectMission(null);
  }, [missionId, known, onSelectMission]);
  // no mission open: nothing in the inspector
  useEffect(() => {
    if (missionId === null) onDetail(null);
  }, [missionId, onDetail]);
  // coming back to the list lands where you left it
  const showingList = missionId === null || known !== true;
  useLayoutEffect(() => {
    if (showingList && listRef.current) listRef.current.scrollTop = listTop.current;
  }, [showingList, runs !== null]);

  // the list stays mounted (hidden) while a mission is open, so its open/closed groups survive the round trip
  return (
    <>
      <div
        ref={listRef}
        hidden={!showingList}
        onScroll={(e) => {
          if (showingList) listTop.current = e.currentTarget.scrollTop;
        }}
        className="agx-tile-scroll min-h-0 flex-1 overflow-y-auto p-5"
      >
        <div className="w-full">{listBody()}</div>
      </div>
      {!showingList && missionId !== null && (
        <MissionThread key={missionId} id={missionId} journal={journal} onBack={() => onSelectMission(null)} onDetail={onDetail} />
      )}
    </>
  );

  function listBody() {
  if (strategyId === null) return <p className="text-[13px] leading-relaxed text-[var(--agx-ink-3)]">Save and deploy this strategy; each deployment and its missions will show here.</p>;
  if (error) return <p className="text-[13px] text-[var(--agx-negative)]">{error}</p>;
  if (!runs) return <p className="text-[13px] text-[var(--agx-ink-3)]">Loading deployments…</p>;
  if (runs.length === 0) return <p className="text-[13px] leading-relaxed text-[var(--agx-ink-3)]">Not deployed yet. Each deployment and its missions will show here.</p>;

  const activeRuns = runs.filter((r) => ACTIVE_STATUSES.has(r.deployment.status));
  const pastRuns = runs.filter((r) => !ACTIVE_STATUSES.has(r.deployment.status));
  const openMission = (id: number) => onSelectMission(String(id));

  return (
    <div className="space-y-5">
      {activeRuns.map((run) => (
        <DeploymentSection key={run.deployment.id} run={run} now={now} onOpenMission={openMission} defaultExpanded />
      ))}

      {pastRuns.length > 0 && (
        <div className={activeRuns.length > 0 ? "border-t border-[var(--agx-hairline)] pt-4" : ""}>
          {activeRuns.length > 0 ? (
            <>
              <button
                type="button"
                aria-expanded={showPast}
                onClick={() => setShowPast((v) => !v)}
                className="-ml-1 flex items-center gap-1.5 rounded-[8px] px-1.5 py-1 text-[12px] font-medium text-[var(--agx-ink-2)] hover:bg-black/[0.04] hover:text-[var(--agx-ink)]"
              >
                <ChevronRight className={`h-3.5 w-3.5 text-[var(--agx-ink-3)] transition-transform ${showPast ? "rotate-90" : ""}`} />
                Past deployments ({pastRuns.length})
                <span className="font-normal text-[var(--agx-ink-3)]">· stopped history</span>
              </button>
              {showPast && (
                <div className="mt-3 space-y-3">
                  {pastRuns.map((run) => (
                    <DeploymentSection key={run.deployment.id} run={run} now={now} onOpenMission={openMission} defaultExpanded={false} />
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              {pastRuns.map((run, i) => (
                <DeploymentSection key={run.deployment.id} run={run} now={now} onOpenMission={openMission} defaultExpanded={i === 0} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
  }
}
