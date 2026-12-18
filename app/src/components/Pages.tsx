import { useState } from "react";
import type { JournalEntry, KillSwitch, ThreadStatus } from "../types";
import { EmptyState, PageTitle, timeAgo, useNow } from "./ui";
import { LimitsEditor, SECTOR_LIMITS, limitChanges } from "./Limits";
import { journalSentence, plainReason } from "../lib/plain";

/* ───────────────────────── Threads ───────────────────────── */

/**
 * One list, one thread per row, told through type: the name and what kind of thread it is on the left,
 * a plain sentence and four facts on the right. What is true of every thread is said once, in the title.
 */
export function ThreadsPage({ threads, onInstall }: { threads: ThreadStatus[]; onInstall: (t: ThreadStatus) => Promise<void> }) {
  return (
    <div className="space-y-6">
      <PageTitle
        title="Threads"
        sub="Every market and data source is a thread. Strategies can only use the threads installed here; more markets and tools arrive as new threads."
      />
      {threads.length === 0 ? (
        <EmptyState title="No threads installed" body="Strategies need at least one price thread to run." />
      ) : (
        <div className="agx-tile rounded-[20px] px-6">
          {threads.map((t, i) => (
            <ThreadRow key={t.id ?? t.name} t={t} first={i === 0} onInstall={onInstall} />
          ))}
        </div>
      )}
    </div>
  );
}

const kindWord = (k?: string) => (k === "network" ? "Market" : k === "tool" ? "Tools" : k ? k[0]!.toUpperCase() + k.slice(1) : "Thread");

function ThreadRow({ t, first, onInstall }: { t: ThreadStatus; first: boolean; onInstall: (t: ThreadStatus) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [installing, setInstalling] = useState(false);
  const tools = t.tools ?? [];
  const hosts = (t.hosts ?? []).map((h) => h.replace(/^https?:\/\//, ""));
  const market = t.kind === "network";
  // no internet means the thread makes its prices up; `simulated` means its trades are paper
  const madeUpPrices = hosts.length === 0;
  const paperTrades = madeUpPrices || t.simulated;
  return (
    <article className={`grid gap-x-10 gap-y-4 py-6 lg:grid-cols-[13rem_minmax(0,1fr)] ${first ? "" : "border-t border-[var(--agx-hairline)]"}`}>
      <header>
        <p className="text-[11px] text-[var(--agx-ink-3)]">{kindWord(t.kind)}</p>
        <h2 className="mt-1 text-[20px] tracking-[-0.015em] text-[var(--agx-ink)]">{t.name}</h2>
        <p className="mt-0.5 font-mono-code text-[11.5px] text-[var(--agx-ink-3)]">
          {t.version ? `v${t.version}` : ""}
          {t.status !== "installed" ? ` · ${t.status}` : ""}
        </p>
      </header>

      <div className="min-w-0">
        {t.description && <p className="max-w-[62ch] text-[14.5px] leading-relaxed text-[var(--agx-ink)]">{t.description}</p>}
        <dl className="mt-4 grid gap-x-8 gap-y-3 text-[13px] sm:grid-cols-2 xl:grid-cols-4">
          <Fact label="Reaches">
            {hosts.length === 0 ? (
              <span className="text-[var(--agx-ink-2)]">Nothing. No internet</span>
            ) : (
              <span className="block space-y-0.5">
                {hosts.map((h) => (
                  <span key={h} className="block truncate font-mono-code text-[12px] text-[var(--agx-ink)]" title={h}>
                    {h}
                  </span>
                ))}
              </span>
            )}
          </Fact>
          {market && <Fact label="Prices">{madeUpPrices ? "Made up" : "Real, live"}</Fact>}
          {market && (
            <Fact label="Trades">
              {paperTrades ? "Paper, no real money" : "Live"}
              {t.network && <span className="block font-mono-code text-[12px] text-[var(--agx-ink-3)]">{t.network}</span>}
            </Fact>
          )}
          <Fact label="Tools">
            {tools.length === 0 ? (
              <span className="text-[var(--agx-ink-2)]">None</span>
            ) : (
              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                className="-mx-1.5 -my-0.5 inline-flex min-h-[36px] items-center rounded-[7px] px-1.5 py-0.5 tabular-nums text-[var(--agx-ink)] transition-colors hover:bg-black/[0.045] sm:min-h-0"
              >
                {tools.length} {tools.length === 1 ? "tool" : "tools"} <span className="text-[var(--agx-ink-3)]">· {open ? "hide" : "show"}</span>
              </button>
            )}
          </Fact>
        </dl>
        {t.update && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-[14px] bg-black/[0.035] px-4 py-3">
            <p className="min-w-0 text-[13px] leading-relaxed text-[var(--agx-ink)]">
              Version {t.update.version} is waiting for you.
              <span className="text-[var(--agx-ink-2)]"> {updateWords(t.update)}</span>
            </p>
            <button
              type="button"
              disabled={installing}
              onClick={async () => {
                setInstalling(true);
                try {
                  await onInstall(t);
                } finally {
                  setInstalling(false);
                }
              }}
              className="agx-pill-dark h-8 shrink-0 rounded-[9px] px-3.5 text-[12.5px] font-medium disabled:opacity-40"
            >
              {installing ? "Installing…" : "Install update"}
            </button>
          </div>
        )}
        {open && tools.length > 0 && (
          <ul className="agx-fade-y agx-enter mt-4 flex max-h-[168px] flex-wrap gap-x-4 gap-y-1 overflow-y-auto py-1">
            {tools.map((tool) => (
              <li key={tool} className="font-mono-code text-[12px] text-[var(--agx-ink-2)]">
                {tool}
              </li>
            ))}
          </ul>
        )}
      </div>
    </article>
  );
}

/** What a waiting release newly asks for, said plainly. */
function updateWords(u: NonNullable<ThreadStatus["update"]>): string {
  const parts: string[] = [];
  if (u.hosts.length) parts.push(`reach ${u.hosts.map((h) => h.replace(/^https?:\/\//, "")).join(", ")}`);
  if (u.rooms.length) parts.push(`listen to ${u.rooms.join(", ")}`);
  if (u.permissions.length) parts.push(`use ${u.permissions.join(", ")}`);
  const asks = parts.length ? `It also asks to ${parts.join("; ")}.` : "It asks for nothing new.";
  return u.panels.length ? `${asks} It adds its own ${u.panels.join(", ")} panel${u.panels.length > 1 ? "s" : ""}.` : asks;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-[var(--agx-ink-3)]">{label}</dt>
      <dd className="mt-1 text-[var(--agx-ink)]">{children}</dd>
    </div>
  );
}

/* ───────────────────────── Guardrails ───────────────────────── */

/**
 * Laid out like an orb's page: the switch's state in the big header tile, what each action does in the
 * strip under it, then the sector's money and limits beside the switch's history.
 */
export function GuardrailsPage({
  kills,
  sectorName,
  sectorMode,
  policy,
  running,
  journal,
  onKill,
  onLift,
  onSaveLimits,
}: {
  kills: KillSwitch[];
  sectorName?: string;
  sectorMode?: string;
  policy: Record<string, unknown> | undefined;
  running: number;
  journal: JournalEntry[];
  onKill: (level: "reduce" | "flatten") => void;
  onLift: (k: KillSwitch) => void;
  onSaveLimits: (policy: Record<string, unknown>) => Promise<void>;
}) {
  const now = useNow();
  const on = kills[0];
  const sector = sectorName ?? "this sector";
  const paper = (sectorMode ?? "paper") === "paper";
  // buys refused because a dollar limit had no price to check against (issue 19): safe, but worth saying out loud
  const unpriced = journal.filter((e) => {
    const why = String((e.detail as { reason?: string } | undefined)?.reason ?? "");
    return e.type === "blocked" && /can't be valued|nothing could price/.test(why) && now - new Date(e.at).getTime() < 86_400_000;
  }).length;
  const history = journal.filter((e) => e.type === "kill" || e.type === "kill.lifted" || e.type === "blocked" || e.type === "policy.changed" || /refus/i.test(e.type)).slice(0, 12);

  return (
    <div className="space-y-5">
      <PageTitle title="Guardrails" sub={`One switch stops every strategy in ${sector} at once.`} />

      <header className="agx-tile overflow-hidden rounded-[20px]">
        <div className="px-6 py-5">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="min-w-0">
              <p className="text-[11px] text-[var(--agx-ink-3)]">Kill switch</p>
              <p className={`mt-1 text-[38px] font-light leading-none tracking-[-0.03em] ${on ? "text-[var(--agx-negative)]" : "text-[var(--agx-ink)]"}`}>
                {!on ? "Off" : on.level === "flatten" ? "Selling everything" : "No new buys"}
              </p>
              <p className="mt-2 text-[13px] text-[var(--agx-ink-2)]">
                {on
                  ? `${on.reason}${on.createdAt ? ` · pulled ${timeAgo(on.createdAt, now)}` : ""}`
                  : running > 0
                    ? `${running} ${running === 1 ? "strategy is" : "strategies are"} running.`
                    : "Nothing is running."}
              </p>
            </div>
            {on ? (
              <button type="button" onClick={() => onLift(on)} className="agx-pill-dark h-9 rounded-[10px] px-3.5 text-[12.5px] font-medium">
                Turn it off
              </button>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => onKill("reduce")} className="agx-pill h-9 rounded-[10px] px-3.5 text-[12.5px] text-[var(--agx-ink)]">
                  Stop new buys
                </button>
                <button type="button" onClick={() => onKill("flatten")} className="h-9 rounded-[10px] bg-[var(--agx-negative)] px-3.5 text-[12.5px] font-medium text-white transition-opacity hover:opacity-90">
                  Sell everything
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="grid gap-x-8 gap-y-1 border-t border-[var(--agx-hairline)] bg-black/[0.025] px-6 py-3 text-[12px] text-[var(--agx-ink-3)] sm:grid-cols-2">
          <p>
            <span className="text-[var(--agx-ink)]">Stop new buys</span> keeps what each strategy holds but opens nothing new.
          </p>
          <p>
            <span className="text-[var(--agx-negative)]">Sell everything</span> sells every position and stops every strategy.
          </p>
        </div>
      </header>

      <div className="grid gap-8 px-1 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-12">
        <div className="space-y-6">
          <section>
            <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">Money</h2>
            <p className="mt-2 text-[13.5px] text-[var(--agx-ink)]">{paper ? "Paper. Never real money." : "Live, real money."}</p>
            <p className="mt-0.5 text-[12.5px] text-[var(--agx-ink-3)]">Set when the sector was made. It can't be changed later.</p>
          </section>
          <LimitsEditor title="Sector limits" fields={SECTOR_LIMITS} policy={policy ?? {}} onSave={onSaveLimits} />
          {unpriced > 0 && (
            <p className="rounded-[10px] bg-[var(--agx-warning-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--agx-warning)]">
              A dollar limit couldn't be checked {unpriced === 1 ? "once" : `${unpriced} times`} in the last day: there was no fresh price for the trade, so the buy was refused to be safe.
            </p>
          )}
        </div>
        <section>
          <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">History · {history.length}</h2>
          {history.length === 0 ? (
            <p className="mt-2 text-[13px] text-[var(--agx-ink-3)]">Nothing yet.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {history.map((e) => (
                <li key={e.seq} className="agx-tile flex items-baseline justify-between gap-4 rounded-[12px] px-3.5 py-2.5 text-[13px]">
                  <span className="min-w-0 text-[var(--agx-ink)]">{historyLine(e, journal)}</span>
                  <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--agx-ink-3)]">{timeAgo(e.at, now)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function historyLine(e: JournalEntry, journal: JournalEntry[]): React.ReactNode {
  const d = (e.detail ?? {}) as { level?: string; why?: string; reason?: string; id?: string; scope?: { kind?: string; id?: number } };
  // a kill on one strategy (undeploying it) is not the sector's switch: say which it was
  const one = d.scope?.kind === "strategy" || d.scope?.kind === "deployment" || /^wound_down:/.test(d.id ?? "");
  if (one && e.type === "kill") return <>A strategy is stopping{d.why ? <span className="text-[var(--agx-ink-3)]"> · {d.why}</span> : null}</>;
  if (one && e.type === "kill.lifted") return <>A strategy finished stopping{d.why ? <span className="text-[var(--agx-ink-3)]"> · {d.why}</span> : null}</>;
  if (e.type === "kill") {
    return (
      <>
        <span className="text-[var(--agx-negative)]">Pulled: {d.level === "flatten" ? "sell everything" : "stop new buys"}</span>
        {d.why ? <span className="text-[var(--agx-ink-3)]"> · {d.why}</span> : null}
      </>
    );
  }
  if (e.type === "kill.lifted") return <>Turned off</>;
  if (e.type === "policy.changed") {
    // old → new: compare with the previous change to the same scope in the loaded journal
    type Scoped = { scope?: { kind?: string; id?: number }; policy?: Record<string, unknown> };
    const me = (e.detail ?? {}) as Scoped;
    const kind = me.scope?.kind === "orb" ? "orb" : "sector";
    const prev = journal
      .filter((x) => x.type === "policy.changed" && x.seq < e.seq)
      .sort((a, b) => b.seq - a.seq)
      .find((x) => {
        const s = ((x.detail ?? {}) as Scoped).scope;
        return s?.kind === me.scope?.kind && s?.id === me.scope?.id;
      });
    const changes = limitChanges(kind, ((prev?.detail ?? {}) as Scoped).policy ?? {}, me.policy ?? {});
    return (
      <>
        {journalSentence(e)}
        {changes.length > 0 && <span className="text-[var(--agx-ink-3)]"> · {changes.join(" · ")}</span>}
      </>
    );
  }
  return (
    <>
      Order refused{d.reason || d.why ? <span className="text-[var(--agx-ink-3)]"> · {plainReason(String(d.reason ?? d.why))}</span> : null}
    </>
  );
}
