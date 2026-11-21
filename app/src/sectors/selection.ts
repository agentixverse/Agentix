// The sector selection (9.1 A4, plan Q6): no zustand — a 10-line module with
// React state. The id persists in localStorage (not a credential). The switcher
// adopts the first sector only when nothing is chosen, and heals a dead id only
// once the query has settled (the heal guard is the caller's; see the switcher).
import { useEffect, useState } from "react";

const STORAGE_KEY = "agentix-sector";
type Listener = (id: number | null) => void;

let activeId: number | null = null;
try {
  activeId = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as number | null;
} catch {
  activeId = null;
}
const listeners = new Set<Listener>();

export function setActiveSector(id: number | null) {
  activeId = id;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(id));
  for (const l of listeners) l(id);
}

export function useActiveSector(): number | null {
  const [id, setId] = useState(activeId);
  useEffect(() => {
    const listener: Listener = (next) => setId(next);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return id;
}

// The heal rule as a pure function (9.1 A4, plan Q6): an already-chosen sector
// that is still in the list is kept; nothing chosen or a dead id resolves to the
// first sector once the list has settled. Before settlement, nothing is changed.
export function chooseInitial(sectors: { id: number }[], activeId: number | null, settled: boolean): number | null {
  if (!settled) return activeId;
  if (activeId !== null && sectors.some((s) => s.id === activeId)) return activeId;
  return sectors.length > 0 ? sectors[0].id : null;
}
