import { useEffect, useState } from "react";
import { AlertTriangle, ArrowLeft, Check, GitCommitHorizontal, Loader2, Pause, Play, Plus, RefreshCw, Square, X } from "lucide-react";
import type { Deployment, KillSwitch, PaperOrb, ThreadStatus } from "../types";
import { strategyTitle } from "../lib/plain";
import { formatPrice, formatUsd, normalizeOrbBalances } from "../utils/format";
import { PageTitle, Pill, timeAgo, useNow } from "./ui";
import { LimitsEditor, ORB_LIMITS } from "./Limits";
import { OrbPerformance } from "./OrbPerformance";
import { ThreadPanel } from "./ThreadPanel";
import { oneOf, useUrlState } from "../lib/urlState";
import type { OrbMissionLike } from "../lib/orbAnalytics";
import { api } from "../api";

type Props = {
  openId: string | null;
  onOpenOrb: (id: string | null) => void;
  orbs: PaperOrb[];
  deployments: Deployment[];
  threads: ThreadStatus[];
  kills: KillSwitch[];
  onCreate: (o: { name?: string; thread: string; startingUsdc: number }) => Promise<void>;
  onReconcile: (o: PaperOrb) => Promise<void>;
  onOpen: (d: Deployment) => void;
  onPause: (d: Deployment) => void;
  onResume: (d: Deployment) => void;
  onStop: (d: Deployment) => void;
  onSaveLimits: (o: PaperOrb, policy: Record<string, unknown>) => Promise<void>;
  onRename: (o: PaperOrb, name: string) => Promise<void>;
};

const LIVE = ["live", "running", "starting"];

function compactUsd(v: number | undefined): string {
  if (v === undefined || !Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  const sign = v < 0 ? "−" : "";
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(2)}M`;
  if (a >= 100_000) return `${sign}$${(a / 1_000).toFixed(1)}K`;
  return `${sign}$${a.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function threadWords(t: ThreadStatus | undefined): string {
  if (!t) return "";
  return !t.hosts?.length ? "simulated prices and trades" : t.simulated ? "real prices, paper trades" : "live trades";
}

/**
 * Orbs: one card per account, like agentix-full's orb list. A card opens the orb's own view.
 * An orb is one account, run by one network thread for life; strategies trade on it.
 */
export function OrbsPage(props: Props) {
  const [creating, setCreating] = useState(false);
  const orb = props.orbs.find((o) => o.id === props.openId);

  if (orb) return <OrbView o={orb} index={props.orbs.indexOf(orb)} {...props} />;

  return (
    <div className="space-y-5">
      <PageTitle
        title="Orbs"
        sub="Each orb is a paper account run by one thread. Strategies trade from its balance."
        right={
          !creating ? (
            <Pill dark onClick={() => setCreating(true)}>
              <Plus className="h-3.5 w-3.5" /> Create orb
            </Pill>
          ) : undefined
        }
      />
      {creating && <NewOrbForm threads={props.threads.filter((t) => t.kind === "network")} count={props.orbs.length} onCreate={props.onCreate} onDone={() => setCreating(false)} />}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {props.orbs.map((o, i) => (
          <OrbCard key={o.id} o={o} index={i} lanes={props.deployments.filter((d) => d.orbId === o.id)} thread={props.threads.find((t) => t.name === o.thread)} halted={props.kills.some((k) => k.scope !== "orb" || k.orbId === o.id)} onOpen={() => props.onOpenOrb(o.id)} />
        ))}
      </div>
    </div>
  );
}

function OrbCard({ o, index, lanes, thread, halted, onOpen }: { o: PaperOrb; index: number; lanes: Deployment[]; thread: ThreadStatus | undefined; halted: boolean; onOpen: () => void }) {
  const eq = o.statement?.equityUsd;
  const pnl = eq !== undefined && o.startingUsdc ? eq - o.startingUsdc : undefined;
  const first = lanes[0];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="agx-tile group flex min-h-[200px] flex-col justify-between overflow-hidden rounded-[18px] text-left transition-[box-shadow,transform] duration-150 hover:shadow-[0_10px_24px_-12px_rgba(0,0,0,0.18)] active:scale-[0.99]"
    >
      <div className="flex flex-1 flex-col justify-between gap-6 p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate text-[17px] tracking-[-0.01em] text-[var(--agx-ink)]" title={o.name}>
              {o.name}
            </h3>
            <p className="mt-0.5 truncate text-[12px] text-[var(--agx-ink-3)]" title={`${o.thread}${thread ? ` · ${threadWords(thread)}` : ""}`}>
              {o.thread}
              {thread ? ` · ${threadWords(thread)}` : ""}
            </p>
          </div>
          <span className="mt-1 shrink-0 text-[12px] tabular-nums text-[var(--agx-ink-3)]">{String(index + 1).padStart(2, "0")}</span>
        </div>
        {halted ? (
          <p className="flex items-start gap-2 text-[12.5px] text-[var(--agx-negative)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> The kill switch is on. No new buys.
          </p>
        ) : (
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-4">
            <div className="min-w-0">
              <div className="truncate text-[26px] font-light tracking-[-0.02em] tabular-nums text-[var(--agx-ink)]" title={formatUsd(eq)}>
                {compactUsd(eq)}
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--agx-ink-3)]">Balance</p>
            </div>
            <div className="text-right">
              <div className="text-[15px] tabular-nums" style={{ color: pnl === undefined || Math.abs(pnl) < 0.005 ? "var(--agx-ink)" : pnl > 0 ? "var(--agx-positive)" : "var(--agx-negative)" }}>
                {pnl === undefined ? "—" : `${pnl >= 0 ? "+" : "−"}${formatUsd(Math.abs(pnl))}`}
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--agx-ink-3)]">Since start</p>
            </div>
          </div>
        )}
      </div>
      {first ? (
        <div className="flex items-center gap-2 border-t border-[var(--agx-hairline)] bg-black/[0.025] px-5 py-2.5 text-[12px]">
          <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--agx-ink-3)]" />
          <span className="truncate text-[var(--agx-ink)]" title={strategyTitle(first.strategy ?? first)}>
            {strategyTitle(first.strategy ?? first)}
          </span>
          {lanes.length > 1 && <span className="shrink-0 text-[var(--agx-ink-3)]">+{lanes.length - 1}</span>}
        </div>
      ) : (
        <div className="border-t border-[var(--agx-hairline)] bg-black/[0.025] px-5 py-2.5 text-[12px] text-[var(--agx-ink-3)]">No strategies trading here</div>
      )}
    </button>
  );
}

type Tab = "account" | "strategies" | "settings";

function OrbView({ o, index, threads, deployments, kills, onOpenOrb, onReconcile, onOpen, onPause, onResume, onStop, onSaveLimits, onRename }: Props & { o: PaperOrb; index: number }) {
  const now = useNow(10_000);
  const [tab, setTab] = useUrlState<Tab>("tab", "account", oneOf(["account", "strategies", "settings"] as const));
  const [checking, setChecking] = useState(false);
  const thread = threads.find((t) => t.name === o.thread);
  const lanes = deployments.filter((d) => d.orbId === o.id);
  const myKills = kills.filter((k) => k.scope !== "orb" || k.orbId === o.id);
  const st = o.statement;
  const eq = st?.equityUsd;
  const pnl = eq !== undefined && o.startingUsdc ? eq - o.startingUsdc : undefined;
  const balances = normalizeOrbBalances(o);
  const positions = st?.positions ?? [];
  const resting = [...(st?.stops ?? []), ...(st?.openOrders ?? [])];
  const rec = o.reconciliation;
  // the thread draws its own account screen, if it ships one (main, else orb, else card)
  const panelSlot = ["main", "orb", "card"].find((x) => thread?.ui?.includes(x));
  const [managing, setManaging] = useState(false);

  const check = async () => {
    setChecking(true);
    try {
      await onReconcile(o);
    } finally {
      setChecking(false);
    }
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: "account", label: "Account" },
    { id: "strategies", label: "Strategies" },
    { id: "settings", label: "Settings" },
  ];

  // closed missions with what each made or lost, for the performance card; refetched when the orb's statement moves
  const [missions, setMissions] = useState<OrbMissionLike[]>([]);
  useEffect(() => {
    let live = true;
    api
      .orbMissions(o.id)
      .then((r) => {
        if (!live) return;
        setMissions(
          r.missions.map((m) => ({
            id: m.id,
            mission_state: m.state,
            realized: m.realized_usd ? Number(m.realized_usd.amount) / 1e8 : null,
            created_at: m.closed_at ?? m.created_at,
            trading_pair: m.pair ?? null,
            strategy_name: m.strategy_name ?? null,
          })),
        );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [o.id, o.statement?.asOf]);

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => onOpenOrb(null)}
          className="-ml-1.5 inline-flex items-center gap-1 rounded-[8px] px-1.5 py-1 text-[12.5px] text-[var(--agx-ink-3)] transition-colors hover:bg-black/[0.045] hover:text-[var(--agx-ink)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> All orbs
        </button>
        <PageTitle
          title={<OrbTitleEdit value={o.name} onCommit={(name) => void onRename(o, name)} />}
          right={<span className="text-[12px] tabular-nums text-[var(--agx-ink-3)]">{String(index + 1).padStart(2, "0")}</span>}
        />
      </div>
      <header className="agx-tile rounded-[20px]">
        <div className="px-6 py-5">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="min-w-0 tabular-nums">
              <p className="text-[11px] text-[var(--agx-ink-3)]">Balance</p>
              <p className="mt-1 text-[38px] font-light leading-none tracking-[-0.03em] text-[var(--agx-ink)]">{formatUsd(eq)}</p>
              <p className="mt-2 text-[13px] text-[var(--agx-ink-3)]">
                <span style={{ color: pnl === undefined || Math.abs(pnl) < 0.005 ? "var(--agx-ink)" : pnl > 0 ? "var(--agx-positive)" : "var(--agx-negative)" }}>
                  {pnl === undefined ? "—" : `${pnl >= 0 ? "+" : "−"}${formatUsd(Math.abs(pnl))}`}
                </span>{" "}
                since start · started with {formatUsd(o.startingUsdc, 0)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={check} disabled={checking} className="agx-pill inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-[12.5px] text-[var(--agx-ink)]">
                <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} /> Check balances
              </button>
              {panelSlot && (
                <button
                  type="button"
                  onClick={() => setManaging((v) => !v)}
                  aria-expanded={managing}
                  className={`inline-flex h-9 items-center rounded-[10px] px-3.5 text-[12.5px] font-medium ${managing ? "agx-pill-dark" : "agx-pill text-[var(--agx-ink)]"}`}
                >
                  Manage account
                </button>
              )}
            </div>
          </div>
        </div>
        {myKills.length > 0 && (
          <div className="flex items-center gap-2 border-t border-[var(--agx-hairline)] bg-[var(--agx-negative-soft)] px-6 py-2.5 text-[12.5px] text-[var(--agx-negative)]">
            <AlertTriangle className="h-4 w-4 shrink-0" /> The kill switch is on: {myKills[0]!.reason}
          </div>
        )}
        <nav className="flex items-center gap-1 rounded-b-[20px] border-t border-[var(--agx-hairline)] bg-black/[0.025] px-4 py-2.5" aria-label="Orb sections">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? "page" : undefined}
              className={`h-8 rounded-[9px] px-3 text-[13px] transition-[background-color,color,box-shadow] duration-150 ${tab === t.id ? "bg-white text-[var(--agx-ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-black/[0.05]" : "text-[var(--agx-ink-3)] hover:bg-black/[0.035] hover:text-[var(--agx-ink)]"}`}
            >
              {t.label}
            </button>
          ))}
          <span className="ml-auto hidden items-center gap-1.5 whitespace-nowrap text-[12px] text-[var(--agx-ink-3)] sm:inline-flex">
            {rec?.status === "mismatch" ? <AlertTriangle className="h-3.5 w-3.5 text-[var(--agx-negative)]" /> : <Check className="h-3.5 w-3.5" />}
            {!rec ? "Not checked yet" : rec.status === "matched" ? `Balances match · ${timeAgo(rec.at, now)}` : rec.status === "mismatch" ? "Balances don't match" : "Couldn't reach the market"}
          </span>
        </nav>
      </header>

      {tab === "account" && (
        <div className="space-y-12 px-1">
          <OrbPerformance
            missions={missions}
            holdings={
              <section aria-label="Holdings">
                <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">Holdings</h2>
                {balances.length === 0 ? (
                  <p className="mt-2 text-[13px] text-[var(--agx-ink-3)]">No balances yet.</p>
                ) : (
                  <ul className="mt-3 space-y-2.5">
                    {balances.map((b) => (
                      <li key={b.asset} className="flex items-center gap-3">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/85 text-[11px] font-medium text-[var(--agx-ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
                          {(b.symbol ?? "?").slice(0, 3)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13.5px] text-[var(--agx-ink)]">{b.symbol}</span>
                          <span className="block text-[11.5px] tabular-nums text-[var(--agx-ink-3)]">{b.total.toLocaleString("en-US", { maximumFractionDigits: 6 })}</span>
                        </span>
                        <span className="text-[14px] tabular-nums text-[var(--agx-ink)]">{b.usdValue !== undefined ? formatUsd(b.usdValue) : "Unpriced"}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            }
          />
          <div className="grid gap-6 sm:grid-cols-2">
            <section>
              <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">Positions · {positions.length}</h2>
              {positions.length === 0 ? (
                <p className="mt-2 text-[13px] text-[var(--agx-ink-3)]">No open positions.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {positions.map((p, i) => (
                    <li key={p.id ?? i} className="agx-tile rounded-[12px] px-3.5 py-2.5 text-[13px] tabular-nums">
                      <div className="flex justify-between text-[var(--agx-ink)]">
                        <span>{p.symbol ?? "Token"}</span>
                        <span>{p.qty.toLocaleString("en-US", { maximumFractionDigits: 6 })}</span>
                      </div>
                      <div className="mt-0.5 flex justify-between text-[11.5px] text-[var(--agx-ink-3)]">
                        <span>Bought at {formatPrice(p.entryPrice)}</span>
                        <span>Mark {formatPrice(p.markPrice)}</span>
                      </div>
                      <p className="mt-1.5 flex justify-between text-[12px] text-[var(--agx-ink-3)]">
                        Open P&L
                        <span className={p.unrealizedPnlUsd == null ? "" : p.unrealizedPnlUsd < 0 ? "text-[var(--agx-negative)]" : "text-[var(--agx-positive)]"}>
                          {p.unrealizedPnlUsd == null ? "Unpriced" : formatUsd(p.unrealizedPnlUsd)}
                        </span>
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section>
              <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">Open orders · {resting.length}</h2>
              {resting.length === 0 ? (
                <p className="mt-2 text-[13px] text-[var(--agx-ink-3)]">No open stop or limit orders.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {resting.map((r) => (
                    <li key={r.id} className="agx-tile rounded-[12px] px-3.5 py-2.5 text-[13px] tabular-nums">
                      <div className="flex justify-between text-[var(--agx-ink)]">
                        <span>
                          {r.symbol || "Order"} · {r.type ?? "stop"}
                        </span>
                        <span>{formatPrice(r.triggerPrice ?? r.price)}</span>
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--agx-ink-3)]">{r.state ?? "waiting"}</div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}

      {tab === "strategies" && (
        <section className="px-1">
          {lanes.length === 0 ? (
            <p className="text-[13px] text-[var(--agx-ink-3)]">No strategies trading here yet.</p>
          ) : (
            <ul className="space-y-2">
              {lanes.map((d) => {
                const live = LIVE.includes(d.status);
                return (
                  <li key={d.id} className="agx-tile flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3">
                    <button type="button" onClick={() => onOpen(d)} className="min-w-0 text-left">
                      <span className="block truncate text-[14px] text-[var(--agx-ink)] hover:underline" title={strategyTitle(d.strategy ?? d)}>
                        {strategyTitle(d.strategy ?? d)}
                      </span>
                      <span className="text-[12px] text-[var(--agx-ink-3)]">
                        Deployment #{d.id} · {live ? "running" : d.status.replace(/_/g, " ")} · started {timeAgo(d.createdAt, now)} · {d.fillsCount ?? 0} orders
                      </span>
                    </button>
                    <div className="flex gap-1">
                      {live && (
                        <button type="button" onClick={() => onPause(d)} title="Pause" aria-label="Pause" className="rounded-[8px] p-2 text-[var(--agx-ink-2)] hover:bg-black/5">
                          <Pause className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {d.status === "paused" && (
                        <button type="button" onClick={() => onResume(d)} title="Resume" aria-label="Resume" className="rounded-[8px] p-2 text-[var(--agx-ink-2)] hover:bg-black/5">
                          <Play className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button type="button" onClick={() => onStop(d)} title="Stop and sell what it holds" aria-label="Stop" className="rounded-[8px] p-2 text-[var(--agx-negative)] hover:bg-[var(--agx-negative-soft)]">
                        <Square className="h-3 w-3" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {tab === "settings" && (
        <section className="grid gap-6 px-1 sm:grid-cols-2">
          <div>
            <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">Thread</h2>
            <p className="mt-2 text-[13.5px] text-[var(--agx-ink)]">{o.thread}</p>
            <p className="mt-0.5 text-[12.5px] text-[var(--agx-ink-3)]">
              {thread?.hosts?.length ? `Prices from ${thread.hosts.map((h) => h.replace(/^https?:\/\//, "")).join(", ")}. Trades are simulated.` : "Prices and trades are simulated."} It can't be changed later.
            </p>
          </div>
          <div>
            <LimitsEditor title="Orb limits" fields={ORB_LIMITS} policy={o.policy ?? {}} onSave={(p) => onSaveLimits(o, p)} note="The sector's limits apply here too." />
            {rec?.status === "mismatch" && rec.differences.length > 0 && (
              <ul className="mt-3 list-disc space-y-0.5 pl-5 text-[12px] text-[var(--agx-negative)]">
                {rec.differences.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
      {managing && panelSlot && (
        <AccountSheet
          title={`Run by the ${o.thread} thread`}
          onClose={() => setManaging(false)}
          panel={
            <ThreadPanel
              orbId={o.id}
              thread={o.thread ?? ""}
              slot={panelSlot ?? "orb"}
              data={{
                name: o.name,
                state: o.status,
                balance_usd: eq !== undefined ? formatUsd(eq) : undefined,
                as_of: st?.asOf ? new Date(st.asOf).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : undefined,
                holdings_count: balances.length,
              }}
            />
          }
        />
      )}
    </div>
  );
}

/** Click the orb's title to rename it in place: Enter or blur saves, Escape cancels. */
function OrbTitleEdit({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  if (!editing) {
    return (
      <button
        type="button"
        aria-label={`Orb name: ${value}. Click to rename`}
        title="Click to rename orb"
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
        className="agx-inline -mx-1.5 max-w-full truncate rounded-[8px] px-1.5 text-left transition-colors hover:bg-black/[0.045]"
      >
        {value}
      </button>
    );
  }

  const done = (keep: boolean) => {
    setEditing(false);
    const next = draft.trim();
    if (keep && next && next !== value) onCommit(next);
  };

  return (
    <input
      autoFocus
      aria-label="Orb name"
      maxLength={64}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") done(true);
        if (e.key === "Escape") done(false);
      }}
      className="-mx-1.5 w-full min-w-0 rounded-[8px] bg-black/[0.045] px-1.5 tracking-[-0.03em] outline-none"
    />
  );
}

/** A side sheet for the thread's own account screen. The app frames it; the thread draws what is inside. */
function AccountSheet({ title, panel, onClose }: { title: string; panel: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <aside aria-label="Manage account" className="agx-sheet agx-enter fixed inset-y-3 right-3 z-50 flex w-[min(400px,calc(100vw-24px))] flex-col overflow-hidden rounded-[22px]">
      <header className="flex items-center justify-between gap-3 border-b border-[var(--agx-hairline)] px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="text-[15px] text-[var(--agx-ink)]">Manage account</h2>
          <p className="truncate text-[12px] text-[var(--agx-ink-3)]">{title}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-[8px] p-2 text-[var(--agx-ink-3)] hover:bg-black/5 hover:text-[var(--agx-ink)]">
          <X className="h-4 w-4" />
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col px-5 pt-4">{panel}</div>
    </aside>
  );
}

function NewOrbForm({
  threads,
  count,
  onCreate,
  onDone,
}: {
  threads: ThreadStatus[];
  count: number;
  onCreate: (o: { name?: string; thread: string; startingUsdc: number }) => Promise<void>;
  onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [thread, setThread] = useState(threads[0]?.name ?? "");
  const [capital, setCapital] = useState("10000");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const t = threads.find((x) => x.name === thread);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onCreate({ ...(name.trim() ? { name: name.trim() } : {}), thread, startingUsdc: Math.max(100, Number(capital) || 10_000) });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the orb");
      setBusy(false);
    }
  };

  const field = "h-10 w-full rounded-[10px] border border-black/[0.08] bg-white/90 px-3 text-[13.5px] text-[var(--agx-ink)] outline-none focus:border-black/20";
  return (
    <form onSubmit={submit} className="agx-tile rounded-[18px] p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] text-[var(--agx-ink)]">New orb</h2>
          <p className="mt-0.5 text-[12.5px] text-[var(--agx-ink-2)]">A paper account with its own balance. No real money is used.</p>
        </div>
        <button type="button" onClick={onDone} className="h-8 rounded-[9px] px-2.5 text-[12.5px] text-[var(--agx-ink-2)] hover:bg-black/5">
          Cancel
        </button>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.8fr)_auto] sm:items-end">
        <label className="block">
          <span className="mb-1 block text-[11.5px] text-[var(--agx-ink-3)]">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={`Paper Orb #${count + 1}`} className={field} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[11.5px] text-[var(--agx-ink-3)]">Thread</span>
          <select value={thread} onChange={(e) => setThread(e.target.value)} className={field}>
            {threads.map((x) => (
              <option key={x.name} value={x.name}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-[11.5px] text-[var(--agx-ink-3)]">Starting USDC</span>
          <input type="number" min={100} step={500} value={capital} onChange={(e) => setCapital(e.target.value)} className={`${field} tabular-nums`} />
        </label>
        <button type="submit" disabled={busy || !thread} className="agx-pill-dark inline-flex h-10 items-center justify-center gap-1.5 rounded-[10px] px-4 text-[13px] font-medium">
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Create orb
        </button>
      </div>
      {t && <p className="mt-2 text-[12px] text-[var(--agx-ink-3)]">{t.hosts?.length ? "Real prices, paper trades." : "Simulated prices and trades."}</p>}
      {error && <p className="mt-2 text-[12.5px] text-[var(--agx-negative)]">{error}</p>}
    </form>
  );
}
