import { createSurfacesStore } from "./page-surfaces-store";

/** The orb page's surfaces store (`/observatory/orbs/$orbId`). The header
 *  toggle reads it; the page passes its state into `SurfacePanel`. */
export const useOrbSurfacesStore = createSurfacesStore("orb");
