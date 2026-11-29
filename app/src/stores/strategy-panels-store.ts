import { create } from "zustand";
import { persist } from "zustand/middleware";

interface StrategyPanelsState {
  bottomOpen: boolean;
  inspectorOpen: boolean;
  toggleBottom: () => void;
  toggleInspector: () => void;
  setBottomOpen: (open: boolean) => void;
  setInspectorOpen: (open: boolean) => void;
}

export const useStrategyPanelsStore = create<StrategyPanelsState>()(
  persist(
    (set) => ({
      bottomOpen: false,
      inspectorOpen: true,
      toggleBottom: () => set((s) => ({ bottomOpen: !s.bottomOpen })),
      toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
      setBottomOpen: (open) => set({ bottomOpen: open }),
      setInspectorOpen: (open) => set({ inspectorOpen: open }),
    }),
    { name: "agentix-strategy-panels" },
  ),
);
