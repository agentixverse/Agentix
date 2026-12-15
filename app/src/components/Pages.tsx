import { useState } from "react";
import type { JournalEntry, KillSwitch, ThreadStatus } from "../types";
import { EmptyState, PageTitle, timeAgo, useNow } from "./ui";

/* ───────────────────────── Threads ───────────────────────── */

/**
 * One list, one thread per row, told through type: the name and what kind of thread it is on the left,
 * a plain sentence and four facts on the right. What is true of every thread is said once, in the title.
 */
export function ThreadsPage({ threads }: { threads: ThreadStatus[] }) {
  return (
    <div className="space-y-6">
      <PageTitle
        title="Threads"
        sub="Every market and data source is a thread. Each one runs in its own sandbox and can reach only the sites it lists."
      />
      {threads.length === 0 ? (
        <EmptyState title="No threads installed" body="Strategies need at least one price thread to run." />
      ) : (
        <div className="agx-tile rounded-[20px] px-6">
          {threads.map((t, i) => (
            <ThreadRow key={t.id ?? t.name} t={t} first={i === 0} />
          ))}
        </div>
      )}
    </div>
  );
}

const kindWord = (k?: string) => (k === "network" ? "Market" : k === "tool" ? "Tools" : k ? k[0]!.toUpperCase() + k.slice(1) : "Thread");

function ThreadRow({ t, first }: { t: ThreadStatus; first: boolean }) {
  const [open, setOpen] = useState(false);
  const tools = t.tools ?? [];
  const hosts = (t.hosts ?? []).map((h) => h.replace(/^https?:\/\//, ""));
  const market = t.kind === "network";
  // no internet means the thread makes its prices up; `simulated` means its trades are paper
  const madeUpPrices = hosts.length === 0;
  const paperTrades = madeUpPrices || t.simulated;
  return (
    <article className={`grid gap-x-10 gap-y-4 py-6 lg:grid-cols-[13rem_minmax(0,1fr)] ${first ? "" : "border-t border-[var(--agx-hairline)]"}`}>
      <header>
        <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--agx-ink-3)]">{kindWord(t.kind)}</p>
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
                className="-mx-1.5 -my-0.5 rounded-[7px] px-1.5 py-0.5 tabular-nums text-[var(--agx-ink)] transition-colors hover:bg-black/[0.045]"
              >
                {tools.length} {tools.length === 1 ? "tool" : "tools"} <span className="text-[var(--agx-ink-3)]">· {open ? "hide" : "show"}</span>
              </button>
            )}
          </Fact>
        </dl>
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

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11.5px] text-[var(--agx-ink-3)]">{label}</dt>
      <dd className="mt-1 text-[var(--agx-ink)]">{children}</dd>
    </div>
  );
}

/* ───────────────────────── Guardrails ───────────────────────── */

/**
 * The kill switch first, stated in one large line. Then the checks every order passes, in the order
 * the door runs them (docs/reference/laws/door.mdx), with the two you control showing where they stand.
 * Then this sector, and what the switch has done before.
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
}: {
  kills: KillSwitch[];
  sectorName?: string;
  sectorMode?: string;
  policy: Record<string, unknown> | undefined;
  running: number;
  journal: JournalEntry[];
  onKill: (level: "reduce" | "flatten") => void;
  onLift: (k: KillSwitch) => void;
}) {
  const now = useNow();
  const limits = Object.entries(policy ?? {});
  const on = kills[0];
  const sector = sectorName ?? "this sector";
  const paper = (sectorMode ?? "paper") === "paper";
  const history = journal.filter((e) => e.type === "kill" || e.type === "kill.lifted" || /refus/i.test(e.type)).slice(0, 12);

  const checks: { title: string; body: string; state?: React.ReactNode }[] = [
    { title: "It belongs here", body: "The strategy may act for this sector, and its orb and thread are this sector's own." },
    { title: "Its mission is open", body: "A buy needs a mission that is exploring or live. A finished mission takes nothing." },
    { title: "The market allows it", body: "The thread offers this kind of order for this asset, and the size fits the market's smallest step." },
    {
      title: "No kill switch is on",
      body: "While the switch is on, nothing new opens.",
      state: on ? <span className="text-[var(--agx-negative)]">On now</span> : "Off now",
    },
    {
      title: "It stays within the limits",
      body: "Every limit set on this sector and its orbs, counted in USD.",
      state: limits.length === 0 ? "None set" : `${limits.length} set`,
    },
  ];

  return (
    <div className="space-y-10">
      <PageTitle title="Guardrails" sub="What stands between a strategy and the market. Every order is checked here before it goes out." />

      {/* the switch, in one line you can read from across the room */}
      <section className="agx-tile rounded-[20px] px-6 py-6">
        <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--agx-ink-3)]">Kill switch</p>
        {!on ? (
          <div className="mt-2 flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
            <div className="min-w-0">
              <h2 className="text-[30px] font-light leading-tight tracking-[-0.025em] text-[var(--agx-ink)]">Off. Trading is open.</h2>
              <p className="mt-1.5 max-w-[56ch] text-[13.5px] leading-relaxed text-[var(--agx-ink-2)]">
                {running > 0 ? `${running} ${running === 1 ? "strategy is" : "strategies are"} running in ${sector}.` : `Nothing is running in ${sector}.`} Pulling the switch acts on all of them at once.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => onKill("reduce")} className="agx-pill h-10 rounded-[11px] px-4 text-[13px] font-medium text-[var(--agx-ink)]" title="Running strategies keep what they hold but can't open anything new.">
                Stop new buys
              </button>
              <button
                type="button"
                onClick={() => onKill("flatten")}
                className="h-10 rounded-[11px] bg-[var(--agx-negative)] px-4 text-[13px] font-medium text-white transition-opacity hover:opacity-90"
                title="Sells every open position now and stops every strategy."
              >
                Sell everything
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-2 space-y-4">
            {kills.map((k) => (
              <div key={k.id} className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
                <div className="min-w-0">
                  <h2 className="text-[30px] font-light leading-tight tracking-[-0.025em] text-[var(--agx-negative)]">
                    On. {k.level === "flatten" ? "Selling everything." : "No new buys."}
                  </h2>
                  <p className="mt-1.5 text-[13.5px] leading-relaxed text-[var(--agx-ink-2)]">
                    {k.reason}
                    {k.createdAt ? ` · pulled ${timeAgo(k.createdAt, now)}` : ""}
                    {k.level === "flatten" ? "" : " · strategies keep what they hold"}
                  </p>
                </div>
                <button type="button" onClick={() => onLift(k)} className="agx-pill-dark h-10 rounded-[11px] px-4 text-[13px] font-medium">
                  Turn it off
                </button>
              </div>
            ))}
          </div>
        )}
        <dl className="mt-6 grid gap-x-10 gap-y-3 border-t border-[var(--agx-hairline)] pt-4 text-[12.5px] sm:grid-cols-2">
          <div>
            <dt className="font-medium text-[var(--agx-ink)]">Stop new buys</dt>
            <dd className="mt-0.5 leading-relaxed text-[var(--agx-ink-2)]">Running strategies keep what they hold, but can't open anything new.</dd>
          </div>
          <div>
            <dt className="font-medium text-[var(--agx-negative)]">Sell everything</dt>
            <dd className="mt-0.5 leading-relaxed text-[var(--agx-ink-2)]">Sells every open position now and stops every strategy.</dd>
          </div>
        </dl>
      </section>

      {/* the checks, in the door's order */}
      <section className="grid gap-x-12 gap-y-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <header>
          <h2 className="text-[20px] tracking-[-0.015em] text-[var(--agx-ink)]">Every order, five checks</h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--agx-ink-2)]">
            In this order, every time. One no and the order never leaves. Limits never block a sell of what a strategy already holds, so there is always a way out.
          </p>
        </header>
        <ol className="agx-tile rounded-[20px] px-6">
          {checks.map((c, i) => (
            <li key={c.title} className={`grid grid-cols-[2rem_minmax(0,1fr)_auto] items-baseline gap-x-3 py-4 ${i === 0 ? "" : "border-t border-[var(--agx-hairline)]"}`}>
              <span className="font-mono-code text-[12px] tabular-nums text-[var(--agx-ink-3)]">{String(i + 1).padStart(2, "0")}</span>
              <div className="min-w-0">
                <h3 className="text-[14.5px] text-[var(--agx-ink)]">{c.title}</h3>
                <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--agx-ink-2)]">{c.body}</p>
              </div>
              {c.state ? <span className="text-[12.5px] text-[var(--agx-ink-2)]">{c.state}</span> : <span />}
            </li>
          ))}
        </ol>
      </section>

      {/* this sector */}
      <section className="grid gap-x-12 gap-y-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <header>
          <h2 className="text-[20px] tracking-[-0.015em] text-[var(--agx-ink)]">{sectorName ?? "This sector"}</h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--agx-ink-2)]">The limits set here apply to every strategy and orb in it.</p>
        </header>
        <dl className="agx-tile grid gap-x-10 gap-y-5 rounded-[20px] px-6 py-5 text-[13px] sm:grid-cols-2">
          <div>
            <dt className="text-[11.5px] text-[var(--agx-ink-3)]">Money</dt>
            <dd className="mt-1 text-[var(--agx-ink)]">{paper ? "Paper, made up. Never real money." : "Live, real money."}</dd>
            <dd className="mt-0.5 text-[12px] text-[var(--agx-ink-3)]">Set when the sector was made, and fixed for good.</dd>
          </div>
          <div>
            <dt className="text-[11.5px] text-[var(--agx-ink-3)]">Limits</dt>
            {limits.length === 0 ? (
              <dd className="mt-1 text-[var(--agx-ink-2)]">None beyond the five checks.</dd>
            ) : (
              limits.map(([k, v]) => (
                <dd key={k} className="mt-1 flex items-baseline justify-between gap-4">
                  <span className="text-[var(--agx-ink-2)]">{k.replace(/_/g, " ")}</span>
                  <span className="font-mono-code text-[12px] tabular-nums text-[var(--agx-ink)]">{typeof v === "object" ? JSON.stringify(v) : String(v)}</span>
                </dd>
              ))
            )}
          </div>
        </dl>
      </section>

      {/* what the switch and the checks have done */}
      <section className="grid gap-x-12 gap-y-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <header>
          <h2 className="text-[20px] tracking-[-0.015em] text-[var(--agx-ink)]">History</h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--agx-ink-2)]">Each time the switch was pulled or turned off, and each order a check refused.</p>
        </header>
        {history.length === 0 ? (
          <p className="text-[13px] text-[var(--agx-ink-3)] lg:pt-1.5">Nothing yet.</p>
        ) : (
          <ol className="agx-tile rounded-[20px] px-6">
            {history.map((e, i) => (
              <li key={e.seq} className={`flex items-baseline justify-between gap-4 py-3.5 ${i === 0 ? "" : "border-t border-[var(--agx-hairline)]"}`}>
                <span className="min-w-0 text-[13px] text-[var(--agx-ink)]">{historyLine(e)}</span>
                <span className="shrink-0 text-[12px] tabular-nums text-[var(--agx-ink-3)]">{timeAgo(e.at, now)}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function historyLine(e: JournalEntry): React.ReactNode {
  const d = (e.detail ?? {}) as { level?: string; why?: string; reason?: string };
  if (e.type === "kill") {
    return (
      <>
        <span className="text-[var(--agx-negative)]">Pulled: {d.level === "flatten" ? "sell everything" : "stop new buys"}</span>
        {d.why ? <span className="text-[var(--agx-ink-3)]"> · {d.why}</span> : null}
      </>
    );
  }
  if (e.type === "kill.lifted") return <>Turned off</>;
  return (
    <>
      Order refused{d.reason || d.why ? <span className="text-[var(--agx-ink-3)]"> · {d.reason ?? d.why}</span> : null}
    </>
  );
}
