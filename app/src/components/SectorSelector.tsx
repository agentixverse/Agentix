import { useEffect, useRef, useState } from "react";
import { Check, ChevronsUpDown, Loader2, Plus } from "lucide-react";
import type { SectorSummary } from "../types";

/**
 * The Agentix mark and the sector you are in. A sector is a whole workspace: its own orbs,
 * kill switches, limits and journal. Switching shows that sector; strategies in every sector keep running.
 */
export function SectorSelector({
  sectors,
  current,
  onSelect,
  onCreate,
}: {
  sectors: SectorSummary[];
  current: SectorSummary | undefined;
  onSelect: (id: string) => Promise<void>;
  onCreate: (name: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      setOpen(false);
      setAdding(false);
      setName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div ref={box} className="relative flex items-center gap-2.5">
      <img src="/agentix-light.svg" alt="Agentix" className="h-[22px] w-auto" />
      <span className="text-[16px] font-light text-[var(--agx-ink-3)]">/</span>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex min-h-[38px] items-center gap-2 rounded-[9px] px-2 text-[13px] text-[var(--agx-ink)] transition-colors hover:bg-white/70 sm:h-8 sm:min-h-0"
      >
        <span className="max-w-[180px] truncate" title={current?.name ?? "Sector"}>
          {current?.name ?? "Sector"}
        </span>
        {current && <span className="rounded-[6px] bg-black/[0.06] px-1.5 py-px text-[11px] text-[var(--agx-ink-2)]">{current.mode}</span>}
        <ChevronsUpDown className="h-3.5 w-3.5 text-[var(--agx-ink-3)]" />
      </button>

      {open && (
        <div className="agx-sheet agx-enter absolute left-0 top-[calc(100%+6px)] z-50 w-[280px] rounded-[14px] p-1.5" role="listbox" aria-label="Sectors">
          <p className="px-2.5 pb-1 pt-1.5 text-[11px] text-[var(--agx-ink-3)]" title="Each sector has its own orbs, limits and journal">Sectors</p>
          {sectors.map((s) => (
            <button
              key={s.id}
              type="button"
              role="option"
              aria-selected={s.current}
              disabled={busy !== null}
              onClick={() => (s.current ? setOpen(false) : run(s.id, () => onSelect(s.id)))}
              className="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[13px] text-[var(--agx-ink)] hover:bg-black/[0.04]"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-[var(--agx-ink)] text-[11px] font-medium text-white">
                {s.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="min-w-0 flex-1 truncate" title={s.name}>
                {s.name}
              </span>
              <span className="text-[11px] text-[var(--agx-ink-3)]">{s.mode}</span>
              {busy === s.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : s.current ? <Check className="h-3.5 w-3.5" /> : <span className="w-3.5" />}
            </button>
          ))}
          <div className="my-1 h-px bg-[var(--agx-hairline)]" />
          {adding ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) void run("new", () => onCreate(name.trim()));
              }}
              className="flex items-center gap-1.5 p-1"
            >
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Sector name, e.g. Momentum"
                maxLength={48}
                className="h-8 min-w-0 flex-1 rounded-[8px] border border-black/[0.08] bg-white/90 px-2.5 text-[13px] outline-none focus:border-black/20"
                style={{ outline: "none" }}
              />
              <button type="submit" disabled={!name.trim() || busy !== null} className="agx-pill-dark inline-flex h-8 items-center gap-1 rounded-[8px] px-2.5 text-[12.5px] font-medium disabled:opacity-40">
                {busy === "new" && <Loader2 className="h-3 w-3 animate-spin" />}
                Create
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[13px] text-[var(--agx-ink-2)] hover:bg-black/[0.04] hover:text-[var(--agx-ink)]"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-[7px] border border-dashed border-black/20">
                <Plus className="h-3.5 w-3.5" />
              </span>
              New paper sector
            </button>
          )}
          {error && <p className="px-2.5 pb-1.5 text-[12px] text-[var(--agx-negative)]">{error}</p>}
        </div>
      )}
    </div>
  );
}
