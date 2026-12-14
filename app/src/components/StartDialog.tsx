import { useState } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import type { Deployment, VisualGraph } from "../types";
import { strategyTitle } from "../lib/plain";

interface StartDialogProps {
  title: string;
  graph: VisualGraph;
  venue: string;
  checkEvery: string;
  running: Deployment | null;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/** Review first, then approve: one dialog for the two-step deploy. */
export function StartDialog({ title, graph, venue, checkEvery, running, onConfirm, onClose }: StartDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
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
            <p className="mt-0.5 text-[13px] text-[var(--agx-ink-2)]">{title} will run on its own with simulated money. Review the rules, then approve them.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-[8px] p-1.5 text-[var(--agx-ink-2)] hover:bg-black/5">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 rounded-[12px] bg-black/[0.035] p-3 text-[13px] leading-relaxed text-[var(--agx-ink)]">{graph.directions}</div>

        <dl className="mt-3 grid grid-cols-2 gap-2 text-[12.5px]">
          <div className="rounded-[10px] bg-black/[0.035] px-3 py-2">
            <dt className="text-[var(--agx-ink-3)]">Runs on</dt>
            <dd className="text-[15px] text-[var(--agx-ink)]">{venue}</dd>
          </div>
          <div className="rounded-[10px] bg-black/[0.035] px-3 py-2">
            <dt className="text-[var(--agx-ink-3)]">Checks</dt>
            <dd className="text-[15px] text-[var(--agx-ink)]">{checkEvery}</dd>
          </div>
        </dl>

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
          <button type="button" onClick={confirm} disabled={busy} className="agx-pill-dark inline-flex h-9 items-center gap-1.5 rounded-[10px] px-4 text-[13px] font-medium">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {running ? "Replace the run and deploy" : "Approve and deploy"}
          </button>
        </div>
      </div>
    </div>
  );
}
