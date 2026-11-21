import { create } from "zustand";
import { devtools, persist, createJSONStorage } from "zustand/middleware";
import { immer } from "zustand/middleware/immer";

interface SectorState {
  activeSectorId: number | null;
}

interface SectorActions {
  setActiveSector: (id: number) => void;
  clearActiveSector: () => void;
}

type SectorStore = SectorState & SectorActions;

export const useSectorStore = create<SectorStore>()(
  devtools(
    persist(
      immer((set) => ({
        activeSectorId: null,

        setActiveSector: (id) =>
          set((state) => {
            state.activeSectorId = id;
          }),

        clearActiveSector: () =>
          set((state) => {
            state.activeSectorId = null;
          }),
      })),
      {
        name: "sector-storage",
        storage: createJSONStorage(() => localStorage),
        // 9.1b P2 (manager ruling): the 9.1 selection module
        // (`@/sectors/selection.ts`, `agentix-sector`) is the rule the sector
        // store follows — wired in, not replaced. A persisted id from either
        // store is kept if it is still in the list (chooseInitial), else the
        // first sector once settled. `selection.ts` remains the single
        // settled-list decision point; this store is its storage.
      }
    ),
    { name: "SectorStore" }
  )
);
