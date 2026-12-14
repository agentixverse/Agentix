import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Wallet,
  Zap,
} from "lucide-react";
import type { KillSwitch, PaperOrb } from "../types";
import {
  formatDateTime,
  formatPrice,
  formatUsd,
  normalizeOrbBalances,
} from "../utils/format";

interface PaperWalletPanelProps {
  orbs: PaperOrb[];
  activeOrb: PaperOrb | null;
  kills: KillSwitch[];
  defaultPair: [string, string];
  defaultBaseSymbol: string;
  onSelectOrb: (orbId: string) => void;
  onCreateOrb: (opts: { name?: string; thread?: string; startingUsdc?: number; fresh?: boolean }) => Promise<void>;
  onExecuteTrade: (opts: {
    orbId: string;
    assets: [string, string];
    side: "buy" | "sell";
    quoteUsd?: number;
    stopLossPct?: number;
    missionId?: number;
    commandId: string;
  }) => Promise<{ fillPrice?: string; protection?: string; state?: string }>;
  onRefresh: () => Promise<void>;
}

export function PaperWalletPanel({
  orbs,
  activeOrb,
  kills,
  defaultPair,
  defaultBaseSymbol,
  onSelectOrb,
  onCreateOrb,
  onExecuteTrade,
  onRefresh,
}: PaperWalletPanelProps) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [quoteUsd, setQuoteUsd] = useState("250");
  const [stopLossPct, setStopLossPct] = useState("8");
  const [selectedMissionId, setSelectedMissionId] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [creatingOrb, setCreatingOrb] = useState(false);
  const [newOrbName, setNewOrbName] = useState("");
  const [newOrbCapital, setNewOrbCapital] = useState("10000");
  const [showNewOrbForm, setShowNewOrbForm] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const balances = useMemo(() => normalizeOrbBalances(activeOrb), [activeOrb]);
  const positions = activeOrb?.statement?.positions ?? [];
  const stops = activeOrb?.statement?.stops ?? [];
  const openOrders = activeOrb?.statement?.openOrders ?? [];
  const manualPositions = activeOrb?.manualPositions ?? [];
  const recon = activeOrb?.reconciliation;

  // Scope-aware kill checks: reduce/flatten blocks NEW entries (buy), NOT risk-reducing exits (sell)
  const relevantKills = useMemo(() => {
    if (!activeOrb) return kills;
    return kills.filter(
      (k) => k.scope !== "orb" || String(k.orbId) === String(activeOrb.id),
    );
  }, [kills, activeOrb]);

  const entriesBlocked = relevantKills.length > 0;
  const exitsBlocked = relevantKills.some((k) => (k.level as string) === "freeze");

  const effectiveMission =
    manualPositions.find((m) => String(m.missionId) === selectedMissionId) ?? manualPositions[0] ?? null;

  const handleOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrb || submitting) return;
    setFeedback(null);
    setSubmitting(true);
    try {
      const commandId = `ui:${activeOrb.id}:${side}:${crypto.randomUUID()}`;
      if (side === "buy") {
        const usd = Number(quoteUsd);
        const stop = Number(stopLossPct);
        if (!Number.isFinite(usd) || usd < 5) {
          throw new Error("Order notional must be at least $5 USDC.");
        }
        const res = await onExecuteTrade({
          orbId: activeOrb.id,
          assets: defaultPair,
          side: "buy",
          quoteUsd: usd,
          ...(Number.isFinite(stop) && stop > 0 && stop < 80 ? { stopLossPct: stop } : {}),
          commandId,
        });
        setFeedback({
          tone: "ok",
          text: `Buy filled${res.fillPrice ? ` @ ${formatPrice(Number(res.fillPrice))}` : ""}${
            res.protection ? ` · ${res.protection}` : ""
          }`,
        });
      } else {
        if (!effectiveMission) {
          throw new Error("No open live paper position on this orb to sell.");
        }
        const pair: [string, string] =
          effectiveMission.assets.length >= 2
            ? [effectiveMission.assets[0]!, effectiveMission.assets[1]!]
            : defaultPair;
        const res = await onExecuteTrade({
          orbId: activeOrb.id,
          assets: pair,
          side: "sell",
          missionId: effectiveMission.missionId,
          commandId,
        });
        setFeedback({
          tone: "ok",
          text: `Closed mission #${effectiveMission.missionId}${res.fillPrice ? ` @ ${formatPrice(Number(res.fillPrice))}` : ""}`,
        });
      }
    } catch (err) {
      setFeedback({
        tone: "err",
        text: err instanceof Error ? err.message : "Order refused by Door",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateOrb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingOrb) return;
    setCreatingOrb(true);
    setFeedback(null);
    try {
      const cap = Math.max(100, Number(newOrbCapital) || 10_000);
      await onCreateOrb({
        name: newOrbName.trim() || undefined,
        thread: "coingecko",
        startingUsdc: cap,
        fresh: true,
      });
      setNewOrbName("");
      setShowNewOrbForm(false);
      setFeedback({ tone: "ok", text: `Fresh Paper Orb created with ${formatUsd(cap, 0)} USDC.` });
    } catch (err) {
      setFeedback({ tone: "err", text: err instanceof Error ? err.message : "Could not create Paper Orb" });
    } finally {
      setCreatingOrb(false);
    }
  };

  return (
    <div className="space-y-5 agx-enter">
      {/* Header + Orb Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[22px] font-normal tracking-[-0.025em] text-[var(--agx-ink)]">
            Paper Wallet &amp; Ledger Reconciliation
          </h2>
          <p className="mt-0.5 text-[13px] text-[var(--agx-ink-2)]">
            Isolated <span className="font-mono-code text-[12px]">workerd</span> paper accounts backed by versioned SQLite <span className="font-mono-code text-[12px]">instance_storage</span> and double-entry <span className="font-mono-code text-[12px]">postings</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {orbs.length > 1 && (
            <select
              aria-label="Select Paper Orb"
              value={activeOrb?.id ?? ""}
              onChange={(e) => onSelectOrb(e.target.value)}
              className="agx-pill h-9 rounded-[10px] px-3 text-[12.5px] font-medium text-[var(--agx-ink)]"
            >
              {orbs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({formatUsd(o.statement?.equityUsd ?? o.statement?.cashUsdc ?? o.startingUsdc, 0)})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => onRefresh()}
            className="agx-pill inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-[12.5px] text-[var(--agx-ink)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Reconcile</span>
          </button>
          <button
            type="button"
            onClick={() => setShowNewOrbForm((v) => !v)}
            className="agx-pill-dark inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3.5 text-[12.5px] font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Fresh Orb</span>
          </button>
        </div>
      </div>

      {/* Create Fresh Orb Form */}
      {showNewOrbForm && (
        <form
          onSubmit={handleCreateOrb}
          className="agx-tile flex flex-wrap items-end gap-3 rounded-[14px] p-4"
        >
          <div className="flex-1 min-w-[180px]">
            <label className="block text-[11.5px] text-[var(--agx-ink-3)] mb-1">Orb Name</label>
            <input
              type="text"
              value={newOrbName}
              onChange={(e) => setNewOrbName(e.target.value)}
              placeholder="Solana Paper Orb #2"
              className="h-9 w-full rounded-[9px] border border-black/10 bg-white/85 px-3 text-[13px] text-[var(--agx-ink)]"
            />
          </div>
          <div className="w-36">
            <label className="block text-[11.5px] text-[var(--agx-ink-3)] mb-1">Starting USDC</label>
            <input
              type="number"
              min={100}
              step={500}
              value={newOrbCapital}
              onChange={(e) => setNewOrbCapital(e.target.value)}
              className="h-9 w-full rounded-[9px] border border-black/10 bg-white/85 px-3 text-[13px] tabular-nums text-[var(--agx-ink)]"
            />
          </div>
          <button
            type="submit"
            disabled={creatingOrb}
            className="agx-pill-dark h-9 rounded-[9px] px-4 text-[12.5px] font-medium"
          >
            {creatingOrb ? "Opening..." : "Open Paper Account"}
          </button>
        </form>
      )}

      {/* Top Account + Reconciliation Summary */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Balances, Reconciliation, Positions, Stops */}
        <div className="space-y-4 lg:col-span-7">
          {/* Reconciliation Banner */}
          <div className="agx-tile rounded-[16px] p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Wallet className="h-4 w-4 text-[var(--agx-ink-2)]" />
                  <span className="text-[14px] font-medium text-[var(--agx-ink)]">
                    {activeOrb?.name ?? "Solana Paper Orb"}
                  </span>
                  <span className="rounded-[6px] bg-black/[0.06] px-2 py-0.5 text-[11px] font-medium text-[var(--agx-ink-2)]">
                    {activeOrb?.thread ?? "coingecko"} · {activeOrb?.status ?? "connected"}
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap items-baseline gap-6 tabular-nums">
                  <div>
                    <div className="text-[11px] text-[var(--agx-ink-3)]">Total Equity</div>
                    <div className="text-[30px] font-light tracking-[-0.03em] text-[var(--agx-ink)]">
                      {formatUsd(activeOrb?.statement?.equityUsd ?? activeOrb?.statement?.cashUsdc ?? 10_000)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--agx-ink-3)]">Cash USDC</div>
                    <div className="text-[20px] font-normal text-[var(--agx-ink)]">
                      {formatUsd(activeOrb?.statement?.cashUsdc ?? 10_000)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--agx-ink-3)]">Starting Capital</div>
                    <div className="text-[16px] text-[var(--agx-ink-2)]">
                      {formatUsd(activeOrb?.startingUsdc ?? 10_000, 0)}
                    </div>
                  </div>
                </div>
              </div>

              {/* Reconciliation Badge */}
              <div
                className="inline-flex items-center gap-1.5 rounded-[9px] px-3 py-1.5 text-[12px] font-medium"
                style={{
                  background:
                    recon?.status === "mismatch"
                      ? "var(--agx-negative-soft)"
                      : recon?.status === "matched"
                        ? "var(--agx-positive-soft)"
                        : "rgba(255,255,255,0.7)",
                  color:
                    recon?.status === "mismatch"
                      ? "var(--agx-negative)"
                      : recon?.status === "matched"
                        ? "var(--agx-positive)"
                        : "var(--agx-ink-2)",
                }}
              >
                {recon?.status === "mismatch" ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                <span>
                  Ledger {recon?.status === "matched" ? "Matched" : recon?.status === "mismatch" ? "Mismatch" : "Synced"}
                </span>
              </div>
            </div>

            {recon?.differences && recon.differences.length > 0 && (
              <div className="mt-3 rounded-[10px] bg-[var(--agx-negative-soft)] px-3.5 py-2.5 text-[12px] text-[var(--agx-negative)]">
                <div className="font-medium mb-1">Reconciliation Discrepancies</div>
                <ul className="list-disc pl-4 space-y-0.5">
                  {recon.differences.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              </div>
            )}

            {recon?.at && (
              <div className="mt-2 text-[11px] text-[var(--agx-ink-3)] tabular-nums">
                Last reconciled {formatDateTime(recon.at)}
              </div>
            )}
          </div>

          {/* Holdings Table */}
          <div className="agx-tile rounded-[16px] p-5">
            <h3 className="text-[13.5px] font-medium text-[var(--agx-ink)] mb-3">
              Spot Balances ({balances.length})
            </h3>
            <div className="overflow-x-auto rounded-[11px] bg-white/75">
              <table className="w-full text-left text-[12.5px] tabular-nums">
                <thead>
                  <tr className="border-b border-black/[0.06] text-[11px] uppercase tracking-wider text-[var(--agx-ink-3)]">
                    <th className="px-3.5 py-2 font-medium">Asset</th>
                    <th className="px-3.5 py-2 font-medium">Total</th>
                    <th className="px-3.5 py-2 font-medium text-right">Est. Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05]">
                  {balances.map((b) => (
                    <tr key={b.asset}>
                      <td className="px-3.5 py-2.5">
                        <span className="font-medium text-[var(--agx-ink)]">{b.symbol}</span>
                        <span className="font-mono-code ml-2 text-[11px] text-[var(--agx-ink-3)]">{b.asset}</span>
                      </td>
                      <td className="px-3.5 py-2.5">{b.total.toLocaleString("en-US", { maximumFractionDigits: 6 })}</td>
                      <td className="px-3.5 py-2.5 text-right text-[var(--agx-ink-2)]">
                        {b.usdValue !== undefined ? formatUsd(b.usdValue) : "Unpriced"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Open Positions & Resting Venue Stops */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="agx-tile rounded-[16px] p-4">
              <h3 className="text-[13px] font-medium text-[var(--agx-ink)] mb-2.5">
                Open Positions ({positions.length})
              </h3>
              {positions.length === 0 ? (
                <p className="text-[12px] text-[var(--agx-ink-3)]">No open spot holdings on this orb.</p>
              ) : (
                <div className="space-y-2">
                  {positions.map((p, idx) => (
                    <div key={p.id ?? idx} className="rounded-[10px] bg-white/75 px-3 py-2 text-[12px] tabular-nums">
                      <div className="flex items-center justify-between font-medium">
                        <span>{p.symbol ?? "Token"}</span>
                        <span>{p.qty.toLocaleString("en-US", { maximumFractionDigits: 6 })}</span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[11px] text-[var(--agx-ink-3)]">
                        <span>Entry {formatPrice(p.entryPrice)}</span>
                        <span>Mark {formatPrice(p.markPrice ?? p.entryPrice)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="agx-tile rounded-[16px] p-4">
              <div className="flex items-center gap-1.5 mb-2.5">
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--agx-positive)]" />
                <h3 className="text-[13px] font-medium text-[var(--agx-ink)]">
                  Venue Resting Stops ({stops.length})
                </h3>
              </div>
              {stops.length === 0 && openOrders.length === 0 ? (
                <p className="text-[12px] text-[var(--agx-ink-3)]">No resting stops or open limit orders.</p>
              ) : (
                <div className="space-y-2">
                  {(stops.length > 0 ? stops : openOrders).map((o) => (
                    <div key={o.id} className="rounded-[10px] bg-white/75 px-3 py-2 text-[12px] tabular-nums">
                      <div className="flex items-center justify-between font-medium">
                        <span>{o.symbol || "STOP"} · {o.type}</span>
                        <span className="text-[var(--agx-negative)]">{formatPrice(o.triggerPrice ?? o.price)}</span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[11px] text-[var(--agx-ink-3)]">
                        <span className="font-mono-code">{o.id.slice(0, 12)}</span>
                        <span>{o.state}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right: Manual Protected Paper Order via Door */}
        <div className="lg:col-span-5">
          <div className="agx-tile rounded-[16px] p-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-[14.5px] font-medium text-[var(--agx-ink)]">
                  Manual Paper Order (Door)
                </h3>
                <p className="text-[12px] text-[var(--agx-ink-3)] mt-0.5">
                  Routes through Agentix Door, fills on live CoinGecko quotes, and arms a real venue resting stop.
                </p>
              </div>
              <span className="rounded-[7px] bg-white/80 px-2.5 py-1 text-[11.5px] font-medium text-[var(--agx-ink)]">
                {defaultBaseSymbol} / USDC
              </span>
            </div>

            {/* Buy / Sell toggle */}
            <div className="mt-4 grid grid-cols-2 gap-1.5 rounded-[11px] bg-black/[0.05] p-1">
              <button
                type="button"
                onClick={() => {
                  setSide("buy");
                  setFeedback(null);
                }}
                className={`h-9 rounded-[8px] text-[12.5px] font-medium transition-colors ${
                  side === "buy"
                    ? "bg-[var(--agx-ink)] text-white"
                    : "text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
                }`}
              >
                Buy {defaultBaseSymbol}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSide("sell");
                  setFeedback(null);
                }}
                className={`h-9 rounded-[8px] text-[12.5px] font-medium transition-colors ${
                  side === "sell"
                    ? "bg-[var(--agx-ink)] text-white"
                    : "text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
                }`}
              >
                Sell / Close ({manualPositions.length})
              </button>
            </div>

            <form onSubmit={handleOrder} className="mt-4 space-y-3.5">
              {side === "buy" ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11.5px] text-[var(--agx-ink-3)] mb-1">
                        Notional (USDC)
                      </label>
                      <input
                        type="number"
                        min={5}
                        step={25}
                        value={quoteUsd}
                        onChange={(e) => setQuoteUsd(e.target.value)}
                        className="h-10 w-full rounded-[10px] border border-black/10 bg-white/90 px-3 text-[13.5px] tabular-nums text-[var(--agx-ink)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] text-[var(--agx-ink-3)] mb-1">
                        Venue Stop-Loss (%)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={75}
                        step={0.5}
                        value={stopLossPct}
                        onChange={(e) => setStopLossPct(e.target.value)}
                        className="h-10 w-full rounded-[10px] border border-black/10 bg-white/90 px-3 text-[13.5px] tabular-nums text-[var(--agx-ink)]"
                      />
                    </div>
                  </div>

                  {entriesBlocked && (
                    <div className="rounded-[10px] bg-[var(--agx-negative-soft)] px-3 py-2 text-[12px] text-[var(--agx-negative)]">
                      A standing kill switch is blocking new entries on this orb. Lift it in Guardrails, or switch to Sell to reduce risk.
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting || !activeOrb || entriesBlocked}
                    className="agx-pill-dark flex h-10 w-full items-center justify-center gap-2 rounded-[11px] text-[13px] font-medium"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Executing via Door...</span>
                      </>
                    ) : (
                      <>
                        <Zap className="h-3.5 w-3.5" />
                        <span>Submit Protected Paper Buy</span>
                      </>
                    )}
                  </button>
                </>
              ) : (
                <>
                  {manualPositions.length === 0 ? (
                    <div className="rounded-[11px] bg-white/70 p-4 text-[12.5px] text-[var(--agx-ink-2)]">
                      No open live paper positions held on <strong>{activeOrb?.name}</strong>.
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[11.5px] text-[var(--agx-ink-3)] mb-1">
                        Select Open Position / Mission to Close
                      </label>
                      <select
                        value={effectiveMission ? String(effectiveMission.missionId) : ""}
                        onChange={(e) => setSelectedMissionId(e.target.value)}
                        className="h-10 w-full rounded-[10px] border border-black/10 bg-white/90 px-3 text-[13px] tabular-nums text-[var(--agx-ink)]"
                      >
                        {manualPositions.map((m) => (
                          <option key={m.missionId} value={String(m.missionId)}>
                            Mission #{m.missionId} · {m.assets[0]?.split(":")[1]?.toUpperCase() ?? "Asset"} · qty{" "}
                            {m.qty.toLocaleString("en-US", { maximumFractionDigits: 6 })}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting || !activeOrb || !effectiveMission || exitsBlocked}
                    className="agx-pill-dark flex h-10 w-full items-center justify-center gap-2 rounded-[11px] text-[13px] font-medium"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Closing Position...</span>
                      </>
                    ) : (
                      <span>Close Full Position on Paper Orb</span>
                    )}
                  </button>
                </>
              )}
            </form>

            {feedback && (
              <div
                className="mt-3.5 rounded-[10px] px-3.5 py-2.5 text-[12.5px]"
                style={{
                  background:
                    feedback.tone === "ok" ? "var(--agx-positive-soft)" : "var(--agx-negative-soft)",
                  color: feedback.tone === "ok" ? "var(--agx-positive)" : "var(--agx-negative)",
                }}
              >
                {feedback.text}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
