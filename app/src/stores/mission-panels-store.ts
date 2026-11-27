import { create } from "zustand";
import { persist } from "zustand/middleware";

import { BUILTIN_PANE_IDS } from "@/types/widgets-and-panes";

interface MissionPanelsState {
  chartOpen: boolean;
  inspectorOpen: boolean;
  paneDrawerOpen: boolean;
  activePaneId: string;
  toggleChart: () => void;
  toggleInspector: () => void;
  togglePaneDrawer: () => void;
  setChartOpen: (open: boolean) => void;
  setInspectorOpen: (open: boolean) => void;
  setPaneDrawerOpen: (open: boolean) => void;
  setActivePaneId: (paneId: string) => void;
}

export const useMissionPanelsStore = create<MissionPanelsState>()(
  persist(
    (set) => ({
      chartOpen: false,
      inspectorOpen: true,
      paneDrawerOpen: false,
      activePaneId: BUILTIN_PANE_IDS[0],
      toggleChart: () => set((s) => ({ chartOpen: !s.chartOpen })),
      toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
      togglePaneDrawer: () => set((s) => ({ paneDrawerOpen: !s.paneDrawerOpen })),
      setChartOpen: (open) => set({ chartOpen: open }),
      setInspectorOpen: (open) => set({ inspectorOpen: open }),
      setPaneDrawerOpen: (open) => set({ paneDrawerOpen: open }),
      setActivePaneId: (paneId) => set({ activePaneId: paneId }),
    }),
    { name: "agentix-mission-panels" },
  ),
);
