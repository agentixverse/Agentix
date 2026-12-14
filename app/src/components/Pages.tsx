import { useState } from "react";
import { Globe, Lock, OctagonX, Pause, Play, Square, Trash2, Wrench } from "lucide-react";
import type { Deployment, JournalEntry, KillSwitch, SavedStrategyRecord, ThreadStatus } from "../types";
import { journalSentence, strategyTitle } from "../lib/plain";
import { EmptyState, PageTitle, Pill, clockTime, timeAgo, useNow } from "./ui";

/* ───────────────────────── Versions ───────────────────────── */

export function VersionsPage({
  saved,
  currentId,
  onOpen,
  onDelete,
  onNew,
}: {
  saved: SavedStrategyRecord[];
  currentId: number | null;
  onOpen: (s: SavedStrategyRecord) => void;
  onDelete: (s: SavedStrategyRecord) => void;
  onNew: () => void;
}) {
  const now = useNow();
  const sorted = [...saved].sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));
  return (
    <div className="agx-enter space-y-6">
      <PageTitle title="Versions" sub="Every strategy you saved, newest first. Saving again adds a new version." />
      {sorted.length === 0 ? (
        <EmptyState
          title="Nothing saved yet"
          body="In the Composer, press Save version. Each save keeps the exact rules, so you can come back to them or compare later."
          action={<Pill dark onClick={onNew}>Open the Composer</Pill>}
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {sorted.map((s) => (
            <article key={s.id} className="agx-tile agx-tile-interactive group relative rounded-[18px] p-5">
              <button type="button" onClick={() => onOpen(s)} className="block w-full text-left">
                <div className="flex items-baseline justify-between gap-3 pr-7">
                  <h3 className="truncate text-[15px] text-[var(--agx-ink)]">{strategyTitle(s.strategy)}</h3>
                  <span className="shrink-0 text-[12px] tabular-nums text-[var(--agx-ink-3)]">v{s.versionId}</span>
                </div>
                <p className="mt-1 line-clamp-3 text-[12.5px] leading-relaxed text-[var(--agx-ink-2)]">{s.strategy.directions}</p>
                <p className="mt-4 text-[12px] text-[var(--agx-ink-3)]">
                  {currentId === s.id ? "Open now · " : ""}Saved {timeAgo(s.updatedAt ?? s.createdAt, now)}
                  {s.versionCount && s.versionCount > 1 ? ` · ${s.versionCount} versions` : ""}
                </p>
              </button>
              <button
                type="button"
                onClick={() => onDelete(s)}
                aria-label={`Delete ${strategyTitle(s.strategy)}`}
                className="absolute right-3 top-3 rounded-[8px] p-1.5 text-[var(--agx-ink-3)] opacity-0 transition-opacity hover:bg-black/5 hover:text-[var(--agx-negative)] focus:opacity-100 group-hover:opacity-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Runtime ───────────────────────── */

export function RuntimePage({
  deployments,
  journal,
  connected,
  onOpen,
  onPause,
  onResume,
  onStop,
  onNew,
}: {
  deployments: Deployment[];
  journal: JournalEntry[];
  connected: boolean;
  onOpen: (d: Deployment) => void;
  onPause: (d: Deployment) => void;
  onResume: (d: Deployment) => void;
  onStop: (d: Deployment) => void;
  onNew: () => void;
}) {
  const now = useNow(10_000);
  const d = deployments[0] ?? null;
  return (
    <div className="agx-enter space-y-6">
      <PageTitle
        title="Runtime"
        sub="One strategy runs at a time. Composer reads its rules on every tick; every order goes through the Door."
        right={<span className="text-[12px] text-[var(--agx-ink-3)]">{connected ? "Live updates on" : "Live updates off, reconnecting…"}</span>}
      />

      {!d ? (
        <EmptyState
          title="Nothing is running"
          body="Open a strategy in the Composer, replay it, then press Deploy to paper. It will show up here with everything it does."
          action={<Pill dark onClick={onNew}>Open the Composer</Pill>}
        />
      ) : (
        <section className="agx-tile rounded-[18px] p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <button type="button" onClick={() => onOpen(d)} className="text-left">
                <h2 className="text-[20px] tracking-[-0.02em] text-[var(--agx-ink)] hover:underline">{strategyTitle(d.strategy ?? d)}</h2>
              </button>
              <p className="mt-1 max-w-[760px] text-[13px] leading-relaxed text-[var(--agx-ink-2)]">{d.strategy?.directions}</p>
            </div>
            <div className="flex gap-2">
              {d.status === "paused" ? (
                <Pill dark onClick={() => onResume(d)}>
                  <Play className="h-3.5 w-3.5" /> Resume
                </Pill>
              ) : (
                <Pill onClick={() => onPause(d)}>
                  <Pause className="h-3.5 w-3.5" /> Pause
                </Pill>
              )}
              <Pill danger onClick={() => onStop(d)}>
                <Square className="h-3 w-3" /> Stop
              </Pill>
            </div>
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-2 md:grid-cols-4">
            <Fact label="State" value={stateWords(d.status)} />
            <Fact label="Started" value={timeAgo(d.createdAt, now)} />
            <Fact label="Last checked" value={d.lastEvalAt ? timeAgo(d.lastEvalAt, now) : "Not reported"} />
            <Fact label="Orders filled" value={String(d.fillsCount ?? 0)} />
          </dl>
          {d.error && <p className="mt-3 rounded-[10px] bg-[var(--agx-negative-soft)] px-3 py-2 text-[12.5px] text-[var(--agx-negative)]">{d.error}</p>}
          {d.valuesHash && (
            <p className="mt-3 text-[11.5px] text-[var(--agx-ink-3)]">
              You approved these exact rules · fingerprint <span className="font-mono-code">{d.valuesHash.slice(0, 12)}</span>
            </p>
          )}
        </section>
      )}

      <section className="agx-tile rounded-[18px] p-5">
        <h2 className="text-[15px] text-[var(--agx-ink)]">Journal</h2>
        <p className="mt-0.5 text-[12.5px] text-[var(--agx-ink-3)]">What happened and why, written as it happens.</p>
        {journal.length === 0 ? (
          <p className="mt-3 text-[13px] text-[var(--agx-ink-2)]">No entries yet. Orders, refusals and checks will appear here.</p>
        ) : (
          <ul className="mt-2 divide-y divide-[var(--agx-hairline)]">
            {journal.slice(0, 50).map((e) => (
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
  onKill,
  onLift,
}: {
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
                  Off. {running > 0 ? `${running} strategy is running.` : "Nothing is running right now."} Pull it to stop trading for everything in this sector.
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
