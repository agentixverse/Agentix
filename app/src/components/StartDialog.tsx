import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import type { Deployment, PaperOrb, VisualGraph } from "../types";
import { strategyTitle } from "../lib/plain";
import { formatUsd } from "../utils/format";

interface StartDialogProps {
  title: string;
  graph: VisualGraph;
  venue: string;
  orbs: PaperOrb[];
  defaultOrbId?: string;
  neededThread?: string;
  checkEvery: string;
  running: Deployment | null;
  onConfirm: (orbId: string) => Promise<void>;
  onClose: () => void;
}

/** Review first, then approve: one dialog for the two-step deploy. */
export function StartDialog({ title, graph, venue, orbs, defaultOrbId, neededThread, checkEvery, running, onConfirm, onClose }: StartDialogProps) {
  const initialOrbId = (defaultOrbId && orbs.some((o) => o.id === defaultOrbId) ? defaultOrbId : orbs[0]?.id) ?? "";
  const [selectedOrbId, setSelectedOrbId] = useState(initialOrbId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!orbs.some((o) => o.id === selectedOrbId)) {
      setSelectedOrbId((defaultOrbId && orbs.some((o) => o.id === defaultOrbId) ? defaultOrbId : orbs[0]?.id) ?? "");
    }
  }, [orbs, defaultOrbId, selectedOrbId]);

  const chosenOrb = orbs.find((o) => o.id === selectedOrbId) ?? orbs[0] ?? null;

  const confirm = async () => {
    if (!chosenOrb) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(chosenOrb.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start");
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 p-4 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div className="agx-sheet w-full max-w-[460px] rounded-[20px] p-5 agx-enter" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[20px] font-normal tracking-[-0.02em] text-[var(--agx-ink)]">Deploy to paper?</h2>
            <p className="mt-0.5 text-[13px] text-[var(--agx-ink-2)]">{title} will trade on its own with paper money. Review the rules, then approve them.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-[8px] p-1.5 text-[var(--agx-ink-2)] hover:bg-black/5">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 rounded-[12px] bg-black/[0.035] p-3 text-[13px] leading-relaxed text-[var(--agx-ink)]">{graph.directions}</div>

        <dl className="mt-3 grid grid-cols-2 gap-2 text-[12.5px]">
          <div className="rounded-[10px] bg-black/[0.035] px-3 py-2">
            <dt className="text-[var(--agx-ink-3)]">Runs on</dt>
            <dd className="mt-0.5 text-[14px] text-[var(--agx-ink)]">
              {orbs.length > 1 ? (
                <select
                  aria-label="Orb to trade on"
                  value={chosenOrb?.id ?? ""}
                  onChange={(e) => setSelectedOrbId(e.target.value)}
                  className="w-full rounded-[7px] border border-black/10 bg-white/90 px-2 py-1 text-[13px] text-[var(--agx-ink)] outline-none focus:border-black/25"
                >
                  {orbs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} ({formatUsd(o.statement?.equityUsd)})
                    </option>
                  ))}
                </select>
              ) : chosenOrb ? (
                <span className="block truncate" title={`${chosenOrb.name} · ${venue}`}>
                  {chosenOrb.name}
                </span>
              ) : (
                <span className="text-[var(--agx-ink-3)]">No matching orb</span>
              )}
            </dd>
          </div>
          <div className="rounded-[10px] bg-black/[0.035] px-3 py-2">
            <dt className="text-[var(--agx-ink-3)]">Checks</dt>
            <dd className="mt-0.5 text-[14px] text-[var(--agx-ink)]">{checkEvery}</dd>
          </div>
        </dl>

        {orbs.length === 0 && (
          <div className="mt-3 flex gap-2 rounded-[12px] bg-[var(--agx-warning-soft)] px-3 py-2.5 text-[12.5px] leading-relaxed text-[var(--agx-warning)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              No connected {neededThread ? <b className="font-medium">{neededThread}</b> : "paper"} orb is available yet. Open <b className="font-medium">Orbs</b> to create one first.
            </span>
          </div>
        )}

        {running && (
          <div className="mt-3 flex gap-2 rounded-[12px] bg-[var(--agx-warning-soft)] px-3 py-2.5 text-[12.5px] leading-relaxed text-[var(--agx-warning)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              <b className="font-medium">{strategyTitle(running.strategy ?? running)}</b> is already running. One strategy runs once at a
              time, so its current run stops first and sells what it holds. Your other strategies keep running.
            </span>
          </div>
        )}

        {error && <p className="mt-3 text-[12.5px] text-[var(--agx-negative)]">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="agx-pill h-9 rounded-[10px] px-4 text-[13px] text-[var(--agx-ink)]">
            Not yet
          </button>
          <button type="button" onClick={confirm} disabled={busy || !chosenOrb} className="agx-pill-dark inline-flex h-9 items-center gap-1.5 rounded-[10px] px-4 text-[13px] font-medium disabled:opacity-40">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {running ? "Replace the run and deploy" : "Approve and deploy"}
          </button>
        </div>
      </div>
    </div>
  );
}
