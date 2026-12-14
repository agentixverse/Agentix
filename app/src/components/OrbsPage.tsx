import { useState } from "react";
import { AlertTriangle, Check, Loader2, Orbit, Pause, Play, Plus, RefreshCw, Square, X } from "lucide-react";
import type { Deployment, PaperOrb, ThreadStatus } from "../types";
import { strategyTitle } from "../lib/plain";
import { formatPrice, formatUsd, normalizeOrbBalances } from "../utils/format";
import { EmptyState, PageTitle, Pill, timeAgo, useNow } from "./ui";

/**
 * An orb is one account where money sits, made by one network thread for life.
 * Its money is what that thread's venue reports; the strategies trading on it are its lanes.
 * Card ported from the old Paper Wallet panel, without the manual trade form.
 */
export function OrbsPage(props: {
  orbs: PaperOrb[];
  deployments: Deployment[];
  threads: ThreadStatus[];
  onCreate: (o: { name?: string; thread: string; startingUsdc: number }) => Promise<void>;
  onReconcile: (o: PaperOrb) => Promise<void>;
  onOpen: (d: Deployment) => void;
  onPause: (d: Deployment) => void;
  onResume: (d: Deployment) => void;
  onStop: (d: Deployment) => void;
}) {
  const [creating, setCreating] = useState(false);
  const networkThreads = props.threads.filter((t) => t.kind === "network");
  return (
    <div className="agx-enter space-y-5">
      <PageTitle
        title="Orbs"
        sub="Each orb is one account, run by one network thread. Its money stays in its venue; strategies trade on it as lanes."
        right={
          <Pill dark onClick={() => setCreating((v) => !v)}>
            {creating ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />} {creating ? "Close" : "New orb"}
          </Pill>
        }
      />
      {creating && <NewOrbForm threads={networkThreads} count={props.orbs.length} onCreate={props.onCreate} onDone={() => setCreating(false)} />}
      {props.orbs.length === 0 ? (
        <EmptyState title="No orbs yet" body="Press New orb. A network thread opens the account, and strategies can then trade on it." />
      ) : (
        props.orbs.map((o) => <OrbCard key={o.id} o={o} {...props} />)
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
    <form onSubmit={submit} className="agx-tile agx-enter rounded-[18px] p-5">
      <h2 className="text-[15px] text-[var(--agx-ink)]">Open a new orb</h2>
      <p className="mt-0.5 text-[12.5px] text-[var(--agx-ink-2)]">A paper account with its own money. Its thread keeps the books; nothing touches real funds.</p>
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
      {t && (
        <p className="mt-2 text-[12px] text-[var(--agx-ink-3)]">
          {t.hosts?.length ? `Prices from ${t.hosts.map((h) => h.replace(/^https?:\/\//, "")).join(", ")}; fills are simulated.` : "Prices and fills are both simulated."}
        </p>
      )}
      {error && <p className="mt-2 text-[12.5px] text-[var(--agx-negative)]">{error}</p>}
    </form>
  );
}

function OrbCard({
  o,
  deployments,
  threads,
  onReconcile,
  onOpen,
  onPause,
  onResume,
  onStop,
}: {
  o: PaperOrb;
  deployments: Deployment[];
  threads: ThreadStatus[];
  onReconcile: (o: PaperOrb) => Promise<void>;
  onOpen: (d: Deployment) => void;
  onPause: (d: Deployment) => void;
  onResume: (d: Deployment) => void;
  onStop: (d: Deployment) => void;
}) {
  const now = useNow(10_000);
  const [checking, setChecking] = useState(false);
  const lanes = deployments.filter((d) => d.orbId === o.id);
  const thread = threads.find((t) => t.name === o.thread);
  const st = o.statement;
  const eq = st?.equityUsd;
  const start = o.startingUsdc;
  const pnl = eq !== undefined && start ? eq - start : undefined;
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

  return (
    <section className="agx-tile rounded-[20px] p-6">
      {/* Head */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-white/80 text-[var(--agx-ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
            <Orbit className="h-[18px] w-[18px]" strokeWidth={1.6} />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-[17px] text-[var(--agx-ink)]">{o.name}</h2>
            <p className="text-[12.5px] text-[var(--agx-ink-2)]">
              Run by the {o.thread ?? "unknown"} thread
              {thread ? (!thread.hosts?.length ? " · simulated prices and fills" : thread.simulated ? " · real prices, simulated fills" : " · real orders") : ""}
              {o.status !== "connected" ? ` · ${o.status}` : ""}
            </p>
          </div>
        </div>
        <button type="button" onClick={check} disabled={checking} className="agx-pill inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-[12.5px] text-[var(--agx-ink)]">
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} />
          Check against venue
        </button>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        {/* Money */}
        <div>
          <div className="flex flex-wrap items-end gap-x-8 gap-y-3 tabular-nums">
            <div>
              <div className="text-[11.5px] text-[var(--agx-ink-3)]">Equity</div>
              <div className="text-[34px] font-light leading-none tracking-[-0.03em] text-[var(--agx-ink)]">{formatUsd(eq)}</div>
            </div>
            <div>
              <div className="text-[11.5px] text-[var(--agx-ink-3)]">Since start</div>
              <div className="text-[17px]" style={{ color: pnl === undefined || Math.abs(pnl) < 0.005 ? "var(--agx-ink)" : pnl > 0 ? "var(--agx-positive)" : "var(--agx-negative)" }}>
                {pnl === undefined ? "—" : `${pnl >= 0 ? "+" : "−"}${formatUsd(Math.abs(pnl))}`}
              </div>
            </div>
            <div>
              <div className="text-[11.5px] text-[var(--agx-ink-3)]">Started with</div>
              <div className="text-[17px] text-[var(--agx-ink-2)]">{formatUsd(start, 0)}</div>
            </div>
          </div>

          <div
            className="mt-4 inline-flex items-center gap-1.5 rounded-[9px] px-2.5 py-1 text-[12px]"
            style={{
              background: rec?.status === "mismatch" ? "var(--agx-negative-soft)" : "rgba(255,255,255,0.7)",
              color: rec?.status === "mismatch" ? "var(--agx-negative)" : "var(--agx-ink-2)",
            }}
          >
            {rec?.status === "mismatch" ? <AlertTriangle className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
            {!rec
              ? "Not checked against its venue yet"
              : rec.status === "matched"
                ? `Books match the venue · ${timeAgo(rec.at, now)}`
                : rec.status === "mismatch"
                  ? "Books differ from the venue"
                  : "Venue unreachable on the last check"}
          </div>
          {rec?.status === "mismatch" && rec.differences.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[12px] text-[var(--agx-negative)]">
              {rec.differences.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          )}

          <h3 className="mt-6 text-[12.5px] font-medium text-[var(--agx-ink-2)]">Balances</h3>
          {balances.length === 0 ? (
            <p className="mt-1 text-[13px] text-[var(--agx-ink-3)]">The venue reported no balances.</p>
          ) : (
            <table className="mt-1.5 w-full text-left text-[13px] tabular-nums">
              <tbody className="divide-y divide-[var(--agx-hairline)]">
                {balances.map((b) => (
                  <tr key={b.asset}>
                    <td className="py-2 text-[var(--agx-ink)]">{b.symbol}</td>
                    <td className="py-2 text-right text-[var(--agx-ink-2)]">{b.total.toLocaleString("en-US", { maximumFractionDigits: 6 })}</td>
                    <td className="py-2 text-right text-[var(--agx-ink)]">{b.usdValue !== undefined ? formatUsd(b.usdValue) : "Unpriced"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* What is on it */}
        <div className="space-y-5">
          <div>
            <h3 className="text-[12.5px] font-medium text-[var(--agx-ink-2)]">Lanes · strategies trading here</h3>
            {lanes.length === 0 ? (
              <p className="mt-1 text-[13px] text-[var(--agx-ink-3)]">None. Deploy a strategy and it trades here.</p>
            ) : (
              <ul className="mt-1.5 space-y-1.5">
                {lanes.map((d) => {
                  const live = ["live", "running", "starting"].includes(d.status);
                  return (
                    <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-white/70 px-3 py-2">
                      <button type="button" onClick={() => onOpen(d)} className="min-w-0 text-left">
                        <span className="block truncate text-[13.5px] text-[var(--agx-ink)] hover:underline">{strategyTitle(d.strategy ?? d)}</span>
                        <span className="text-[11.5px] text-[var(--agx-ink-3)]">
                          Run #{d.id} · {live ? "running" : d.status.replace(/_/g, " ")} · started {timeAgo(d.createdAt, now)} · {d.fillsCount ?? 0} orders
                        </span>
                      </button>
                      <div className="flex gap-1">
                        {live && (
                          <button type="button" onClick={() => onPause(d)} aria-label="Pause" title="Pause" className="rounded-[8px] p-1.5 text-[var(--agx-ink-2)] hover:bg-black/5">
                            <Pause className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {d.status === "paused" && (
                          <button type="button" onClick={() => onResume(d)} aria-label="Resume" title="Resume" className="rounded-[8px] p-1.5 text-[var(--agx-ink-2)] hover:bg-black/5">
                            <Play className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button type="button" onClick={() => onStop(d)} aria-label="Stop" title="Stop and sell what it holds" className="rounded-[8px] p-1.5 text-[var(--agx-negative)] hover:bg-[var(--agx-negative-soft)]">
                          <Square className="h-3 w-3" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h3 className="text-[12.5px] font-medium text-[var(--agx-ink-2)]">Positions ({positions.length})</h3>
              {positions.length === 0 ? (
                <p className="mt-1 text-[13px] text-[var(--agx-ink-3)]">Holding nothing.</p>
              ) : (
                <ul className="mt-1.5 space-y-1.5">
                  {positions.map((p, i) => (
                    <li key={p.id ?? i} className="rounded-[10px] bg-white/70 px-3 py-2 text-[12.5px] tabular-nums">
                      <div className="flex justify-between text-[var(--agx-ink)]">
                        <span>{p.symbol ?? "Token"}</span>
                        <span>{p.qty.toLocaleString("en-US", { maximumFractionDigits: 6 })}</span>
                      </div>
                      <div className="mt-0.5 flex justify-between text-[11px] text-[var(--agx-ink-3)]">
                        <span>Bought {formatPrice(p.entryPrice)}</span>
                        <span>Now {formatPrice(p.markPrice ?? p.entryPrice)}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="text-[12.5px] font-medium text-[var(--agx-ink-2)]">Resting orders ({resting.length})</h3>
              {resting.length === 0 ? (
                <p className="mt-1 text-[13px] text-[var(--agx-ink-3)]">No stops or limits waiting at the venue.</p>
              ) : (
                <ul className="mt-1.5 space-y-1.5">
                  {resting.map((r) => (
                    <li key={r.id} className="rounded-[10px] bg-white/70 px-3 py-2 text-[12.5px] tabular-nums">
                      <div className="flex justify-between text-[var(--agx-ink)]">
                        <span>
                          {r.symbol || "Order"} · {r.type ?? "stop"}
                        </span>
                        <span>{formatPrice(r.triggerPrice ?? r.price)}</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--agx-ink-3)]">{r.state ?? "resting"}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div>
            <h3 className="text-[12.5px] font-medium text-[var(--agx-ink-2)]">Its own limits</h3>
            <p className="mt-1 text-[13px] text-[var(--agx-ink-3)]">
              {limits.length === 0 ? "None beyond the sector's." : limits.map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(" · ")}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
