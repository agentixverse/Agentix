import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface SurfacesState {
  open: boolean;
  active: string | null;
  setOpen: (open: boolean) => void;
  openSurface: (id: string) => void;
  back: () => void;
}

/** One surfaces store per page, persisted under `name`. The page passes
 *  `open`/`active` and the actions into `SurfacePanel`'s props. */
export function createSurfacesStore(name: string) {
  return create<SurfacesState>()(
    persist(
      (set) => ({
        open: false,
        active: null,
        setOpen: (open) => set({ open }),
        openSurface: (id) => set({ open: true, active: id }),
        back: () => set({ active: null }),
      }),
      { name: `agentix-surfaces-${name}` },
    ),
  );
}
