// The sector switcher (9.1 A4, plan Q6/Q7): adapts the old switcher
// (sector-switcher.tsx) as Tailwind — no radix. Selection persistence,
// adopt-first-only, heal-when-settled; a failed read is shown with the server's
// sentence, never as an empty list. The create modal switches to the new sector.
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSectors, type Sector } from "../sectors";
import { useSectorStore } from "@/stores/sector-store";
import { setActiveSector, useActiveSector, chooseInitial } from "../sectors/selection";
import { client, ApiError } from "../api/client";
import { useApiError } from "../api/use-api-error";

function CreateSectorModal({ onClose, onSwitch }: { onClose: () => void; onSwitch: (id: number) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"paper" | "live">("paper");
  const apiError = useApiError();
  const create = useMutation({
    mutationFn: async () => {
      const out = (await client.request("/sectors", {
        method: "POST",
        body: { command_id: crypto.randomUUID(), name: name.trim(), mode },
      })) as { sector: Sector };
      return out.sector;
    },
    onSuccess: async (sector) => {
      await queryClient.invalidateQueries({ queryKey: ["sectors"] });
      onSwitch(sector.id);
      onClose();
    },
    onError: apiError.set,
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" role="dialog" aria-modal="true">
      <form
        className="w-80 rounded-xl bg-white p-4 shadow-xl dark:bg-neutral-900"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
      >
        <h2 className="text-sm font-semibold">New sector</h2>
        <label className="mt-3 block text-xs text-neutral-600 dark:text-neutral-400">
          Name
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
          />
        </label>
        <fieldset className="mt-3">
          <legend className="text-xs text-neutral-600 dark:text-neutral-400">Mode</legend>
          <div className="mt-1 flex gap-2">
            {(["paper", "live"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`flex-1 rounded-md border px-2 py-1.5 text-sm ${mode === m ? "border-neutral-900 bg-neutral-900 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900" : "border-neutral-300 dark:border-neutral-700"}`}
              >
                {m}
              </button>
            ))}
          </div>
        </fieldset>
        {apiError.value && <p className="mt-3 text-xs text-red-600">{apiError.value.detail ?? apiError.value.message}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-neutral-600 dark:text-neutral-400">
            Cancel
          </button>
          <button type="submit" disabled={create.isPending} className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white dark:bg-neutral-100 dark:text-neutral-900">
            {create.isPending ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function SectorSwitcher() {
  const navigate = useNavigate();
  const { data: sectors, isLoading, isFetching, error } = useSectors();
  const storeActiveId = useSectorStore((state) => state.activeSectorId);
  const setStoreSector = useSectorStore((state) => state.setActiveSector);
  // 9.1b P2 (manager ruling): the old zustand store is the selection
  // authority the pages read; `selection.ts` (useActiveSector/chooseInitial)
  // is the single rule it follows. Active is the store's id, kept in sync
  // with the module's so the two never fork.
  const moduleActiveId = useActiveSector();
  const activeId = storeActiveId ?? moduleActiveId;
  const [creating, setCreating] = useState(false);

  // Adopt or heal, decided once the list has settled.
  useEffect(() => {
    if (!sectors) return;
    const next = chooseInitial(sectors, activeId, !isLoading && !isFetching);
    if (next !== activeId) {
      setActiveSector(next);
      if (next !== null) setStoreSector(next);
    }
  }, [sectors, isLoading, isFetching, activeId, setStoreSector]);

  // ⌘1–⌘0 switch to the nth sector (0 = the tenth).
  useEffect(() => {
    if (!sectors) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.length !== 1 || !"0123456789".includes(e.key)) return;
      const i = e.key === "0" ? 9 : Number(e.key) - 1;
      if (sectors[i]) {
        e.preventDefault();
        setActiveSector(sectors[i].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sectors]);

  const pick = (id: number) => {
    setStoreSector(id);
    setActiveSector(id);
    void navigate({ to: "/sectors/$id/orbs", params: { id: String(id) } });
  };

  return (
    <div className="flex flex-col gap-2 border-b border-neutral-200 p-3 dark:border-neutral-800">
      <p className="px-1 text-[11px] font-medium tracking-wide text-neutral-500 uppercase">Sector</p>
      {isLoading ? (
        <p className="px-1 py-2 text-sm text-neutral-500">Loading sectors…</p>
      ) : error ? (
        <p className="px-1 py-2 text-sm text-red-600">{error instanceof ApiError ? (error.detail ?? error.message) : "The sector read failed."}</p>
      ) : !sectors || sectors.length === 0 ? (
        <p className="px-1 py-2 text-sm text-neutral-500">
          No sectors — create your first.
        </p>
      ) : (
        <select
          value={activeId ?? ""}
          onChange={(e) => pick(Number(e.target.value))}
          className="w-full rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
          aria-label="Active sector"
        >
          <option value="" disabled>
            Choose a sector
          </option>
          {sectors.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.mode})
              {s.state === "archived" ? " — archived" : ""}
            </option>
          ))}
        </select>
      )}
      <div className="flex items-center justify-between px-1">
        <p className="text-[11px] text-neutral-400">⌘1–⌘0 switches sectors</p>
        <button onClick={() => setCreating(true)} className="text-xs font-medium text-neutral-700 hover:underline dark:text-neutral-300">
          + New sector
        </button>
      </div>
      {creating && (
        <CreateSectorModal
          onClose={() => setCreating(false)}
          onSwitch={(id) => pick(id)}
        />
      )}
    </div>
  );
}
