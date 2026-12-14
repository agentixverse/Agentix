import { useState } from "react";
import { Globe, Lock, OctagonX, Pause, Play, Square, Wrench } from "lucide-react";
import type { Deployment, JournalEntry, KillSwitch, PaperOrb, ThreadStatus } from "../types";
import { journalSentence, strategyTitle } from "../lib/plain";
import { EmptyState, PageTitle, Pill, clockTime, timeAgo, useNow } from "./ui";

/* ───────────────────────── Orbs ───────────────────────── */

/**
 * An orb is one account where money sits, made by one network thread for life.
 * Its money is whatever that thread's venue reports; the strategies trading on it are its lanes.
 */
export function OrbsPage({
  orbs,
  deployments,
  threads,
  onOpen,
  onPause,
  onResume,
  onStop,
}: {
  orbs: PaperOrb[];
  deployments: Deployment[];
  threads: ThreadStatus[];
  onOpen: (d: Deployment) => void;
  onPause: (d: Deployment) => void;
  onResume: (d: Deployment) => void;
  onStop: (d: Deployment) => void;
}) {
  const now = useNow(10_000);
  return (
    <div className="agx-enter space-y-6">
      <PageTitle title="Orbs" sub="Each orb is one account, run by one thread. Its money stays in its venue; strategies trade on it as lanes." />
      {orbs.length === 0 ? (
        <EmptyState title="No orbs" body="The host has no orb yet. A network thread makes one when it is installed." />
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {orbs.map((o) => {
            const lanes = deployments.filter((d) => d.orbId === o.id);
            const thread = threads.find((t) => t.name === o.thread);
            const eq = o.statement?.equityUsd;
            const start = o.startingUsdc;
            const pnl = eq !== undefined && start ? eq - start : undefined;
            const positions = o.statement?.positions?.length ?? 0;
            const orders = (o.statement?.openOrders?.length ?? 0) + (o.statement?.stops?.length ?? 0);
            const rec = o.reconciliation;
            const limits = Object.entries(o.policy ?? {});
            return (
              <section key={o.id} className="agx-tile rounded-[18px] p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate text-[17px] text-[var(--agx-ink)]">{o.name}</h2>
                    <p className="mt-0.5 text-[12.5px] text-[var(--agx-ink-2)]">
                      Run by the <b className="font-medium">{o.thread ?? "unknown"}</b> thread
                      {thread ? (!thread.hosts?.length ? " · simulated prices and fills" : thread.simulated ? " · real prices, simulated fills" : " · real orders") : ""}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-black/[0.05] px-2 py-0.5 text-[11px] font-medium text-[var(--agx-ink-2)]">{o.status}</span>
                </div>

                <dl className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
                  <Fact label="Equity" value={eq !== undefined ? `$${eq.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : "Not reported"} />
                  <Fact label="Since start" value={pnl !== undefined ? `${pnl >= 0 ? "+" : "−"}$${Math.abs(pnl).toFixed(2)}` : "—"} />
                  <Fact label="Positions" value={String(positions)} />
                  <Fact label="Resting orders" value={String(orders)} />
                </dl>
                <p className="mt-2 text-[11.5px] text-[var(--agx-ink-3)]">
                  {rec
                    ? rec.status === "matched"
                      ? `Matches its venue · checked ${timeAgo(rec.at, now)}`
                      : rec.status === "mismatch"
                        ? `Differs from its venue: ${rec.differences.join("; ")}`
                        : "Its venue could not be reached for a check"
                    : "Not checked against its venue yet"}
                </p>

                <h3 className="mt-5 text-[13px] text-[var(--agx-ink-2)]">Lanes · strategies trading here</h3>
                {lanes.length === 0 ? (
                  <p className="mt-1 text-[13px] text-[var(--agx-ink-3)]">None. Deploy a strategy and it trades here.</p>
                ) : (
                  <ul className="mt-2 divide-y divide-[var(--agx-hairline)]">
                    {lanes.map((d) => (
                      <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <button type="button" onClick={() => onOpen(d)} className="min-w-0 text-left">
                          <span className="block truncate text-[14px] text-[var(--agx-ink)] hover:underline">{strategyTitle(d.strategy ?? d)}</span>
                          <span className="text-[12px] text-[var(--agx-ink-3)]">
                            {stateWords(d.status)} · started {timeAgo(d.createdAt, now)} · {d.fillsCount ?? 0} orders
                          </span>
                        </button>
                        <div className="flex gap-1.5">
                          {["live", "running"].includes(d.status) && (
                            <Pill onClick={() => onPause(d)}>
                              <Pause className="h-3.5 w-3.5" /> Pause
                            </Pill>
                          )}
                          {d.status === "paused" && (
                            <Pill onClick={() => onResume(d)}>
                              <Play className="h-3.5 w-3.5" /> Resume
                            </Pill>
                          )}
                          <Pill danger onClick={() => onStop(d)}>
                            <Square className="h-3 w-3" /> Stop
                          </Pill>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <h3 className="mt-4 text-[13px] text-[var(--agx-ink-2)]">Its own limits</h3>
                {limits.length === 0 ? (
                  <p className="mt-1 text-[13px] text-[var(--agx-ink-3)]">None beyond the sector's.</p>
                ) : (
                  <p className="mt-1 text-[13px] text-[var(--agx-ink)]">
                    {limits.map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(" · ")}
                  </p>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function stateWords(s: string): string {
  switch (s) {
    case "live":
    case "running":
      return "Running";
    case "paused":
      return "Paused";
    case "awaiting_approval":
      return "Waiting for approval";
    case "winding_down":
      return "Stopping";
    default:
      return s.replace(/_/g, " ");
  }
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[12px] bg-black/[0.035] px-3 py-2.5">
      <dt className="text-[11.5px] text-[var(--agx-ink-3)]">{label}</dt>
      <dd className="mt-0.5 text-[15px] tabular-nums text-[var(--agx-ink)]">{value}</dd>
    </div>
  );
}

/* ───────────────────────── Threads ───────────────────────── */

export function ThreadsPage({ threads }: { threads: ThreadStatus[] }) {
  return (
    <div className="agx-enter space-y-6">
      <PageTitle title="Threads" sub="Every market and data source is a thread. Each one runs in its own sandbox and can only reach the hosts it declares." />
      {threads.length === 0 ? (
        <EmptyState title="No threads installed" body="The host reported no threads. Strategies need at least one price thread to run." />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {threads.map((t) => (
            <ThreadCard key={t.id ?? t.name} t={t} />
          ))}
        </div>
      )}
    </div>
  );
}

function ThreadCard({ t }: { t: ThreadStatus }) {
  const [showTools, setShowTools] = useState(false);
  const tools = t.tools ?? [];
  const hosts = t.hosts ?? [];
  return (
    <article className="agx-tile flex flex-col rounded-[18px] p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[17px] tracking-[-0.01em] text-[var(--agx-ink)]">{t.name}</h3>
        <span className="text-[12px] text-[var(--agx-ink-3)]">
          {t.kind === "network" ? "Market" : t.kind === "tool" ? "Tools" : t.kind ?? "Thread"}
          {t.version ? ` · v${t.version}` : ""}
        </span>
      </div>
      {t.description && <p className="mt-1 text-[13px] leading-relaxed text-[var(--agx-ink-2)]">{t.description}</p>}
      <ul className="mt-4 space-y-2 text-[12.5px] text-[var(--agx-ink)]">
        <li className="flex items-start gap-2">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--agx-ink-3)]" />
          <span>Sandboxed{t.runtime ? ` in ${t.runtime}` : ""}</span>
        </li>
        <li className="flex items-start gap-2">
          <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--agx-ink-3)]" />
          <span className="min-w-0">
            {hosts.length === 0 ? "No internet access" : <>Can reach {hosts.map((h) => h.replace(/^https?:\/\//, "")).join(", ")}</>}
          </span>
        </li>
        {t.kind === "network" && (
          <li className="flex items-start gap-2">
            <Wrench className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--agx-ink-3)]" />
            <span>{hosts.length === 0 ? "Simulated prices and fills" : t.simulated ? "Real prices, simulated fills" : "Real prices, real fills"}{t.network ? ` · ${t.network}` : ""}</span>
          </li>
        )}
      </ul>
      {tools.length > 0 && (
        <div className="mt-4">
          <button type="button" onClick={() => setShowTools((v) => !v)} className="text-[12.5px] text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]">
            {showTools ? "Hide" : "Show"} {tools.length} tools
          </button>
          {showTools && (
            <div className="mt-2 flex max-h-[140px] flex-wrap gap-1 overflow-y-auto">
              {tools.map((tool) => (
                <span key={tool} className="font-mono-code rounded-[6px] bg-black/[0.05] px-1.5 py-0.5 text-[11px] text-[var(--agx-ink-2)]">
                  {tool}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="mt-auto pt-4 text-[12px] text-[var(--agx-ink-3)]">{t.status === "installed" ? "Installed" : t.status}</div>
    </article>
  );
}

/* ───────────────────────── Guardrails ───────────────────────── */

export function GuardrailsPage({
  kills,
  sectorName,
  sectorMode,
  policy,
  running,
  journal,
  onKill,
  onLift,
}: {
  journal: JournalEntry[];
  kills: KillSwitch[];
  sectorName?: string;
  sectorMode?: string;
  policy: Record<string, unknown> | undefined;
  running: number;
  onKill: (level: "reduce" | "flatten") => void;
  onLift: (k: KillSwitch) => void;
}) {
  const now = useNow();
  const limits = Object.entries(policy ?? {});
  return (
    <div className="agx-enter space-y-6">
      <PageTitle title="Guardrails" sub="Rules that sit above every strategy. The Door checks them before any order leaves." />

      <section className="agx-tile rounded-[18px] p-5">
        <div className="flex items-start gap-3">
          <OctagonX className="mt-0.5 h-5 w-5 shrink-0 text-[var(--agx-negative)]" />
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] text-[var(--agx-ink)]">Kill switch</h2>
            {kills.length === 0 ? (
              <>
                <p className="mt-1 text-[13px] leading-relaxed text-[var(--agx-ink-2)]">
                  Off. {running > 0 ? `${running} ${running === 1 ? "strategy is" : "strategies are"} running.` : "Nothing is running right now."} Pull it to stop trading for everything in this sector.
                </p>
                <div className="mt-4 grid gap-2 sm:grid-cols-2">
                  <KillChoice title="Stop new buys" body="Running strategies keep what they hold, but cannot open anything new." onClick={() => onKill("reduce")} />
                  <KillChoice title="Sell everything" body="Every position is closed at market and all strategies stop." onClick={() => onKill("flatten")} danger />
                </div>
              </>
            ) : (
              <ul className="mt-2 space-y-2">
                {kills.map((k) => (
                  <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-[var(--agx-negative-soft)] px-3.5 py-2.5">
                    <span className="text-[13px] text-[var(--agx-negative)]">
                      {k.level === "flatten" ? "Selling everything" : "No new buys"} · {k.reason}
                      {k.createdAt ? ` · ${timeAgo(k.createdAt, now)}` : ""}
                    </span>
                    <button type="button" onClick={() => onLift(k)} className="h-8 rounded-[9px] bg-white/80 px-3 text-[12.5px] font-medium text-[var(--agx-ink)] hover:bg-white">
                      Lift
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      <section className="agx-tile rounded-[18px] p-5">
        <h2 className="text-[17px] text-[var(--agx-ink)]">Sector</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-[var(--agx-ink-2)]">
          {sectorName ?? "This sector"} is a <b className="font-medium">{sectorMode ?? "paper"}</b> sector. Its mode is fixed for life: paper never touches real money.
        </p>
        <h3 className="mt-4 text-[13px] text-[var(--agx-ink-2)]">Limits</h3>
        {limits.length === 0 ? (
          <p className="mt-1 text-[13px] text-[var(--agx-ink-3)]">No extra limits are set on this sector.</p>
        ) : (
          <dl className="mt-2 grid gap-2 sm:grid-cols-2">
            {limits.map(([k, v]) => (
              <div key={k} className="rounded-[12px] bg-black/[0.035] px-3 py-2.5">
                <dt className="text-[11.5px] text-[var(--agx-ink-3)]">{k.replace(/_/g, " ")}</dt>
                <dd className="mt-0.5 text-[14px] text-[var(--agx-ink)]">{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section className="agx-tile rounded-[18px] p-5">
        <h2 className="text-[17px] text-[var(--agx-ink)]">Journal</h2>
        <p className="mt-0.5 text-[12.5px] text-[var(--agx-ink-3)]">Everything that happened in this sector, newest first: kills, Door refusals, missions, checks.</p>
        {journal.length === 0 ? (
          <p className="mt-3 text-[13px] text-[var(--agx-ink-2)]">No entries yet.</p>
        ) : (
          <ul className="mt-2 max-h-[480px] divide-y divide-[var(--agx-hairline)] overflow-y-auto">
            {journal.slice(0, 120).map((e) => (
              <li key={e.seq} className="flex items-start justify-between gap-4 py-2.5">
                <span className="text-[13px] text-[var(--agx-ink)]">{journalSentence(e)}</span>
                <span className="shrink-0 text-[12px] tabular-nums text-[var(--agx-ink-3)]" title={clockTime(Number(new Date(e.at)))}>
                  {timeAgo(e.at, now)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function KillChoice({ title, body, onClick, danger }: { title: string; body: string; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-[14px] border border-[var(--agx-hairline-strong)] bg-white/50 p-3.5 text-left transition-colors hover:bg-white/90"
    >
      <div className="text-[14px] font-medium" style={{ color: danger ? "var(--agx-negative)" : "var(--agx-ink)" }}>
        {title}
      </div>
      <div className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--agx-ink-2)]">{body}</div>
    </button>
  );
}
