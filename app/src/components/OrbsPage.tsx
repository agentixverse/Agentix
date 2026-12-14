import { useState } from "react";
import { AlertTriangle, ArrowLeft, Check, GitCommitHorizontal, Loader2, Pause, Play, Plus, RefreshCw, Square } from "lucide-react";
import type { Deployment, KillSwitch, PaperOrb, ThreadStatus } from "../types";
import { strategyTitle } from "../lib/plain";
import { formatPrice, formatUsd, normalizeOrbBalances } from "../utils/format";
import { PageTitle, timeAgo, useNow } from "./ui";

type Props = {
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
  return !t.hosts?.length ? "simulated prices and fills" : t.simulated ? "real prices, simulated fills" : "real orders";
}

/**
 * Orbs: one card per account, like agentix-full's orb list. A card opens the orb's own view.
 * An orb is one account, run by one network thread for life; strategies trade on it.
 */
export function OrbsPage(props: Props) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const orb = props.orbs.find((o) => o.id === openId);

  if (orb) return <OrbView o={orb} index={props.orbs.indexOf(orb)} onBack={() => setOpenId(null)} {...props} />;

  return (
    <div className="space-y-5">
      <PageTitle title="Orbs" sub="Each orb is one paper account. Strategies trade on it; its money stays with the thread that runs it." />
      {creating && <NewOrbForm threads={props.threads.filter((t) => t.kind === "network")} count={props.orbs.length} onCreate={props.onCreate} onDone={() => setCreating(false)} />}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {props.orbs.map((o, i) => (
          <OrbCard key={o.id} o={o} index={i} lanes={props.deployments.filter((d) => d.orbId === o.id)} thread={props.threads.find((t) => t.name === o.thread)} halted={props.kills.some((k) => k.scope !== "orb" || k.orbId === o.id)} onOpen={() => setOpenId(o.id)} />
        ))}
        {!creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="flex min-h-[200px] flex-col items-center justify-center gap-2 rounded-[18px] border border-dashed border-black/15 text-[13px] text-[var(--agx-ink-2)] transition-colors hover:border-black/30 hover:bg-white/40 hover:text-[var(--agx-ink)]"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/80">
              <Plus className="h-4 w-4" />
            </span>
            New orb
          </button>
        )}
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
            <h3 className="truncate text-[17px] tracking-[-0.01em] text-[var(--agx-ink)]">{o.name}</h3>
            <p className="mt-0.5 truncate text-[12px] text-[var(--agx-ink-3)]">
              {o.thread}
              {thread ? ` · ${threadWords(thread)}` : ""}
            </p>
          </div>
          <span className="mt-1 shrink-0 text-[12px] tabular-nums text-[var(--agx-ink-3)]">{String(index + 1).padStart(2, "0")}</span>
        </div>
        {halted ? (
          <p className="flex items-start gap-2 text-[12.5px] text-[var(--agx-negative)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> The kill switch is on. Nothing new will buy here.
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
          <span className="truncate text-[var(--agx-ink)]">{strategyTitle(first.strategy ?? first)}</span>
          {lanes.length > 1 && <span className="shrink-0 text-[var(--agx-ink-3)]">+{lanes.length - 1}</span>}
        </div>
      ) : (
        <div className="border-t border-[var(--agx-hairline)] bg-black/[0.025] px-5 py-2.5 text-[12px] text-[var(--agx-ink-3)]">No strategy trading here</div>
      )}
    </button>
  );
}

type Tab = "account" | "strategies" | "settings";

function OrbView({ o, index, threads, deployments, kills, onBack, onReconcile, onOpen, onPause, onResume, onStop }: Props & { o: PaperOrb; index: number; onBack: () => void }) {
  const now = useNow(10_000);
  const [tab, setTab] = useState<Tab>("account");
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
  const limits = Object.entries(o.policy ?? {});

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
    { id: "strategies", label: `Strategies${lanes.length ? ` · ${lanes.length}` : ""}` },
    { id: "settings", label: "Settings" },
  ];

  return (
    <div className="space-y-5">
      <button type="button" onClick={onBack} className="inline-flex h-8 items-center gap-1.5 rounded-[9px] px-2 text-[13px] text-[var(--agx-ink-2)] hover:bg-white/70 hover:text-[var(--agx-ink)]">
        <ArrowLeft className="h-3.5 w-3.5" /> All orbs
      </button>

      <header className="agx-tile overflow-hidden rounded-[20px]">
        <div className="px-6 py-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="truncate text-[24px] tracking-[-0.02em] text-[var(--agx-ink)]">{o.name}</h1>
              <p className="mt-0.5 text-[12.5px] text-[var(--agx-ink-3)]">
                Run by the {o.thread} thread{thread ? ` · ${threadWords(thread)}` : ""}
              </p>
            </div>
            <span className="text-[12px] tabular-nums text-[var(--agx-ink-3)]">{String(index + 1).padStart(2, "0")}</span>
          </div>
          <div className="mt-5 flex flex-wrap items-end justify-between gap-6">
            <div className="flex flex-wrap items-end gap-x-10 gap-y-3 tabular-nums">
              <div>
                <p className="text-[11px] text-[var(--agx-ink-3)]">Balance</p>
                <p className="mt-1 text-[38px] font-light leading-none tracking-[-0.03em] text-[var(--agx-ink)]">{formatUsd(eq)}</p>
              </div>
              <div>
                <p className="text-[11px] text-[var(--agx-ink-3)]">Since start</p>
                <p className="mt-1 text-[17px]" style={{ color: pnl === undefined || Math.abs(pnl) < 0.005 ? "var(--agx-ink)" : pnl > 0 ? "var(--agx-positive)" : "var(--agx-negative)" }}>
                  {pnl === undefined ? "—" : `${pnl >= 0 ? "+" : "−"}${formatUsd(Math.abs(pnl))}`}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-[var(--agx-ink-3)]">Started with</p>
                <p className="mt-1 text-[17px] text-[var(--agx-ink-2)]">{formatUsd(o.startingUsdc, 0)}</p>
              </div>
            </div>
            <button type="button" onClick={check} disabled={checking} className="agx-pill inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-[12.5px] text-[var(--agx-ink)]">
              <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} /> Check against venue
            </button>
          </div>
        </div>
        {myKills.length > 0 && (
          <div className="flex items-center gap-2 border-t border-[var(--agx-hairline)] bg-[var(--agx-negative-soft)] px-6 py-2.5 text-[12.5px] text-[var(--agx-negative)]">
            <AlertTriangle className="h-4 w-4 shrink-0" /> The kill switch is on: {myKills[0]!.reason}
          </div>
        )}
        <nav className="flex items-center gap-6 border-t border-[var(--agx-hairline)] bg-black/[0.025] px-6" aria-label="Orb sections">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? "page" : undefined}
              className={`-mb-px h-10 border-b-2 text-[13px] transition-colors ${tab === t.id ? "border-[var(--agx-ink)] text-[var(--agx-ink)]" : "border-transparent text-[var(--agx-ink-3)] hover:text-[var(--agx-ink)]"}`}
            >
              {t.label}
            </button>
          ))}
          <span className="ml-auto inline-flex items-center gap-1.5 text-[12px] text-[var(--agx-ink-3)]">
            {rec?.status === "mismatch" ? <AlertTriangle className="h-3.5 w-3.5 text-[var(--agx-negative)]" /> : <Check className="h-3.5 w-3.5" />}
            {!rec ? "Not checked yet" : rec.status === "matched" ? `Matches the venue · ${timeAgo(rec.at, now)}` : rec.status === "mismatch" ? "Differs from the venue" : "Venue unreachable"}
          </span>
        </nav>
      </header>

      {tab === "account" && (
        <div className="grid gap-8 px-1 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-12">
          <section aria-label="Holdings">
            <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">Holdings</h2>
            {balances.length === 0 ? (
              <p className="mt-2 text-[13px] text-[var(--agx-ink-3)]">The venue reported nothing.</p>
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
          <div className="grid gap-6 sm:grid-cols-2">
            <section>
              <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">Positions · {positions.length}</h2>
              {positions.length === 0 ? (
                <p className="mt-2 text-[13px] text-[var(--agx-ink-3)]">Holding nothing right now.</p>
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
                        <span>Now {formatPrice(p.markPrice ?? p.entryPrice)}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section>
              <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">Waiting orders · {resting.length}</h2>
              {resting.length === 0 ? (
                <p className="mt-2 text-[13px] text-[var(--agx-ink-3)]">No stops or limits waiting.</p>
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
            <p className="text-[13px] text-[var(--agx-ink-3)]">No strategy trades here yet. Deploy one and it shows up here.</p>
          ) : (
            <ul className="space-y-2">
              {lanes.map((d) => {
                const live = LIVE.includes(d.status);
                return (
                  <li key={d.id} className="agx-tile flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3">
                    <button type="button" onClick={() => onOpen(d)} className="min-w-0 text-left">
                      <span className="block truncate text-[14px] text-[var(--agx-ink)] hover:underline">{strategyTitle(d.strategy ?? d)}</span>
                      <span className="text-[12px] text-[var(--agx-ink-3)]">
                        Run #{d.id} · {live ? "running" : d.status.replace(/_/g, " ")} · started {timeAgo(d.createdAt, now)} · {d.fillsCount ?? 0} orders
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
              {thread?.hosts?.length ? `Prices from ${thread.hosts.map((h) => h.replace(/^https?:\/\//, "")).join(", ")}. Fills are simulated.` : "Prices and fills are simulated."} An orb keeps its thread for life.
            </p>
          </div>
          <div>
            <h2 className="text-[12px] font-medium text-[var(--agx-ink-3)]">Its own limits</h2>
            <p className="mt-2 text-[13.5px] text-[var(--agx-ink)]">
              {limits.length === 0 ? "None. The sector's guardrails apply." : limits.map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(" · ")}
            </p>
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
    </div>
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
  const [thread, setThread] = useState(threads[0]?.name ?? "coingecko");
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
          <p className="mt-0.5 text-[12.5px] text-[var(--agx-ink-2)]">A paper account with its own money. Nothing touches real funds.</p>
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
        <button type="submit" disabled={busy} className="agx-pill-dark inline-flex h-10 items-center justify-center gap-1.5 rounded-[10px] px-4 text-[13px] font-medium">
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Open orb
        </button>
      </div>
      {t && <p className="mt-2 text-[12px] text-[var(--agx-ink-3)]">{t.hosts?.length ? "Real prices, simulated fills." : "Prices and fills are both simulated."}</p>}
      {error && <p className="mt-2 text-[12.5px] text-[var(--agx-negative)]">{error}</p>}
    </form>
  );
}
