import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Deployment, JournalEntry, ThreadStatus } from "../types";
import { strategyTitle } from "../lib/plain";

/**
 * "Needs you", in the top bar: only the things waiting on a person, each a link to where it's settled.
 * - a strategy waiting for your approval (its deployment is awaiting_approval)
 * - a strategy that stopped on an error (its latest run failed)
 * - a thread release waiting for you to install it (it asks for more than the one installed)
 * - orders your limits refused since you last opened this list
 * All of it is what the app already holds (bootstrap + the loaded journal); nothing is counted twice.
 */

type Item = { key: string; text: string; to: string };
const SEEN = "agx.seen.blocked";

function readSeen(): number {
  try {
    return Number(localStorage.getItem(SEEN) ?? 0) || 0;
  } catch {
    return 0;
  }
}

export function NeedsYou({ deployments, threads, journal, onGo }: { deployments: Deployment[]; threads: ThreadStatus[]; journal: JournalEntry[]; onGo: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(readSeen);
  const box = useRef<HTMLDivElement>(null);

  const items = useMemo(() => {
    const out: Item[] = [];
    for (const d of deployments) {
      if (d.status !== "awaiting_approval") continue;
      out.push({ key: `a${d.id}`, text: `${name(d)} is waiting for your approval`, to: d.strategyId ? `/strategies/${d.strategyId}` : "/strategies" });
    }
    // a failed run counts only while it is that strategy's latest
    const latest = new Map<string, Deployment>();
    for (const d of deployments) {
      const k = String(d.strategyId ?? d.strategyName ?? d.id);
      const cur = latest.get(k);
      if (!cur || Number(d.id) > Number(cur.id)) latest.set(k, d);
    }
    for (const d of latest.values()) {
      if (d.status === "failed") out.push({ key: `f${d.id}`, text: `${name(d)} stopped on an error`, to: d.strategyId ? `/strategies/${d.strategyId}` : "/strategies" });
    }
    for (const t of threads) {
      if (t.update) out.push({ key: `u${t.name}`, text: `${t.name} ${t.update.version} is waiting to be installed`, to: "/threads" });
    }
    const blocked = journal.filter((e) => e.type === "blocked" && e.seq > seen).length;
    if (blocked) out.push({ key: "blocked", text: `${blocked} ${blocked === 1 ? "order was" : "orders were"} refused by your limits`, to: "/guardrails" });
    return out;
  }, [deployments, threads, journal, seen]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  const go = (it: Item) => {
    setOpen(false);
    if (it.key === "blocked") {
      // opening the refusals counts them as seen
      const top = Math.max(seen, ...journal.filter((e) => e.type === "blocked").map((e) => e.seq));
      try {
        localStorage.setItem(SEEN, String(top));
      } catch {
        /* per-viewer convenience only */
      }
      setSeen(top);
    }
    onGo(it.to);
  };

  const n = items.length;
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-8 items-center gap-1.5 rounded-[9px] px-2.5 text-[var(--agx-ink-2)] hover:bg-white/70 hover:text-[var(--agx-ink)]"
      >
        {n ? (
          <>
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--agx-warning)]" />
            Needs you <span className="tabular-nums text-[var(--agx-ink)]">{n}</span>
          </>
        ) : (
          "All clear"
        )}
      </button>
      {open && (
        <div role="menu" className="agx-sheet agx-enter absolute right-0 top-10 z-50 w-[300px] rounded-[14px] p-1.5">
          {n === 0 ? (
            <p className="px-2.5 py-2 text-[12.5px] leading-relaxed text-[var(--agx-ink-3)]">Nothing is waiting on you. Approvals, thread updates, errors and refused orders show up here.</p>
          ) : (
            items.map((it) => (
              <button key={it.key} type="button" role="menuitem" onClick={() => go(it)} className="flex w-full items-center gap-2 rounded-[9px] px-2.5 py-2 text-left text-[12.5px] text-[var(--agx-ink)] hover:bg-black/[0.045]">
                <span className="min-w-0 flex-1">{it.text}</span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--agx-ink-3)]" />
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function name(d: Deployment): string {
  return d.strategy ? strategyTitle(d.strategy) : (d.strategyName ?? d.name ?? `Strategy #${d.strategyId ?? d.id}`);
}
