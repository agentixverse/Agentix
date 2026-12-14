import { useState } from "react";
import { AlertOctagon, CheckCircle2, Loader2, ShieldAlert, ShieldCheck, Unlock } from "lucide-react";
import type { KillSwitch, PaperOrb } from "../types";
import { formatDateTime } from "../utils/format";

interface GuardrailsPanelProps {
  kills: KillSwitch[];
  orbs: PaperOrb[];
  activeOrb: PaperOrb | null;
  sectorPolicy?: Record<string, unknown>;
  onRaiseKill: (opts: {
    level: "reduce" | "flatten";
    reason: string;
    scope: "sector" | "orb";
    orbId?: string;
  }) => Promise<void>;
  onLiftKill: (id: string) => Promise<void>;
}

export function GuardrailsPanel({
  kills,
  orbs,
  activeOrb,
  sectorPolicy,
  onRaiseKill,
  onLiftKill,
}: GuardrailsPanelProps) {
  const [scope, setScope] = useState<"sector" | "orb">("sector");
  const [orbId, setOrbId] = useState(activeOrb?.id ?? orbs[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const triggerKill = async (level: "reduce" | "flatten") => {
    setError(null);
    setBusy(level);
    try {
      await onRaiseKill({
        level,
        reason: reason.trim() || (level === "flatten" ? "Manual emergency flatten" : "Manual reduce-only halt"),
        scope,
        ...(scope === "orb" ? { orbId: orbId || activeOrb?.id } : {}),
      });
      setReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not raise kill switch");
    } finally {
      setBusy(null);
    }
  };

  const lift = async (id: string) => {
    setError(null);
    setBusy(id);
    try {
      await onLiftKill(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not lift kill switch");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5 agx-enter">
      <div>
        <h2 className="text-[22px] font-normal tracking-[-0.025em] text-[var(--agx-ink)]">
          Guardrails &amp; Kill Switches
        </h2>
        <p className="mt-0.5 text-[13px] text-[var(--agx-ink-2)]">
          Enforced synchronously inside the Agentix Door before any order leaves the host. <strong>Reduce Only</strong> halts new entries while permitting risk-reducing exits; <strong>Flatten All</strong> closes open holdings immediately.
        </p>
      </div>

      {/* Raise Kill Switch Card */}
      <div className="agx-tile rounded-[16px] p-5">
        <div className="flex items-center gap-2 mb-3.5">
          <ShieldAlert className="h-4 w-4 text-[var(--agx-negative)]" />
          <h3 className="text-[14px] font-medium text-[var(--agx-ink)]">Emergency Control</h3>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="block text-[11.5px] text-[var(--agx-ink-3)] mb-1">Scope</label>
            <div className="grid grid-cols-2 gap-1 rounded-[9px] bg-black/[0.05] p-1">
              {(["sector", "orb"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setScope(s)}
                  className={`h-7 rounded-[7px] text-[12px] font-medium capitalize transition-colors ${
                    scope === s ? "bg-white text-[var(--agx-ink)] shadow-xs" : "text-[var(--agx-ink-2)]"
                  }`}
                >
                  {s === "sector" ? "Whole Sector" : "Single Orb"}
                </button>
              ))}
            </div>
          </div>

          {scope === "orb" && (
            <div>
              <label className="block text-[11.5px] text-[var(--agx-ink-3)] mb-1">Target Orb</label>
              <select
                value={orbId || activeOrb?.id || ""}
                onChange={(e) => setOrbId(e.target.value)}
                className="h-9 w-full rounded-[9px] border border-black/10 bg-white/85 px-3 text-[13px]"
              >
                {orbs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className={scope === "orb" ? "" : "sm:col-span-2"}>
            <label className="block text-[11.5px] text-[var(--agx-ink-3)] mb-1">Reason (logged to Journal)</label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., High volatility pause / testing Door halt"
              className="h-9 w-full rounded-[9px] border border-black/10 bg-white/85 px-3 text-[13px] text-[var(--agx-ink)]"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => triggerKill("reduce")}
            className="agx-pill inline-flex h-9 items-center gap-1.5 rounded-[10px] px-4 text-[12.5px] font-medium text-[var(--agx-warning)]"
          >
            {busy === "reduce" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldAlert className="h-3.5 w-3.5" />}
            <span>Raise Reduce-Only Kill</span>
          </button>

          <button
            type="button"
            disabled={busy !== null}
            onClick={() => triggerKill("flatten")}
            className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-[var(--agx-negative)] px-4 text-[12.5px] font-medium text-white shadow-xs transition-transform active:scale-[0.96]"
          >
            {busy === "flatten" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <AlertOctagon className="h-3.5 w-3.5" />}
            <span>Flatten All Positions</span>
          </button>
        </div>

        {error && (
          <div className="mt-3 rounded-[9px] bg-[var(--agx-negative-soft)] px-3 py-2 text-[12px] text-[var(--agx-negative)]">
            {error}
          </div>
        )}
      </div>

      {/* Standing Kills List */}
      <div className="agx-tile rounded-[16px] p-5">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="text-[14px] font-medium text-[var(--agx-ink)]">
            Standing Kill Switches ({kills.length})
          </h3>
          {kills.length === 0 && (
            <span className="inline-flex items-center gap-1 text-[12px] text-[var(--agx-positive)]">
              <CheckCircle2 className="h-3.5 w-3.5" />
              All clear — Door open
            </span>
          )}
        </div>

        {kills.length === 0 ? (
          <p className="text-[12.5px] text-[var(--agx-ink-2)]">
            No active kill switches. Automated strategies and manual orders are permitted subject to Door policy checks.
          </p>
        ) : (
          <div className="space-y-2.5">
            {kills.map((k) => (
              <div
                key={k.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-white/80 px-4 py-3"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="rounded-[6px] px-2 py-0.5 text-[11px] font-semibold uppercase"
                      style={{
                        background:
                          k.level === "flatten" ? "var(--agx-negative-soft)" : "var(--agx-warning-soft)",
                        color: k.level === "flatten" ? "var(--agx-negative)" : "var(--agx-warning)",
                      }}
                    >
                      {k.level}
                    </span>
                    <span className="text-[13px] font-medium text-[var(--agx-ink)]">{k.reason}</span>
                    <span className="rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 text-[10.5px] text-[var(--agx-ink-2)]">
                      {k.scope === "orb" ? `Orb #${k.orbId}` : "Sector-wide"}
                    </span>
                  </div>
                  <div className="mt-1 font-mono-code text-[11px] text-[var(--agx-ink-3)] tabular-nums">
                    {k.id} {k.createdAt ? `· raised ${formatDateTime(k.createdAt)}` : ""}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busy === k.id}
                  onClick={() => lift(k.id)}
                  className="agx-pill-dark inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium"
                >
                  {busy === k.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unlock className="h-3.5 w-3.5" />}
                  <span>Lift Kill</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Door Policy & Protection Architecture */}
      <div className="agx-tile rounded-[16px] p-5">
        <div className="flex items-center gap-2 mb-2.5">
          <ShieldCheck className="h-4 w-4 text-[var(--agx-positive)]" />
          <h3 className="text-[14px] font-medium text-[var(--agx-ink)]">Active Sector Policy &amp; Door Invariants</h3>
        </div>
        <div className="grid grid-cols-1 gap-3 text-[12.5px] text-[var(--agx-ink-2)] sm:grid-cols-3">
          <div className="rounded-[11px] bg-white/70 p-3">
            <div className="text-[11px] text-[var(--agx-ink-3)]">Custody &amp; Isolation</div>
            <div className="mt-1 font-medium text-[var(--agx-ink)]">Paper Sector · Zero Live Keys</div>
            <p className="mt-0.5 text-[11.5px]">Every order runs through `paper-kit.js` inside `workerd`.</p>
          </div>
          <div className="rounded-[11px] bg-white/70 p-3">
            <div className="text-[11px] text-[var(--agx-ink-3)]">Protection Failure Handling</div>
            <div className="mt-1 font-medium text-[var(--agx-ink)]">Mission-Scoped Emergency Flatten</div>
            <p className="mt-0.5 text-[11.5px]">If a strategy tree aborts after entry, the Door closes held spot immediately.</p>
          </div>
          <div className="rounded-[11px] bg-white/70 p-3">
            <div className="text-[11px] text-[var(--agx-ink-3)]">Sector Policy Document</div>
            <div className="font-mono-code mt-1 text-[11px] text-[var(--agx-ink)] break-all">
              {sectorPolicy && Object.keys(sectorPolicy).length > 0
                ? JSON.stringify(sectorPolicy)
                : "{ mode: 'paper', approval: 'explicit-hash' }"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
