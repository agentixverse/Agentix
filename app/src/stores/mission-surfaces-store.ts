import { createSurfacesStore } from "./page-surfaces-store";

/** The mission page's surfaces store (`/missions/$missionId`). The header's
 *  mission pane toggle reads it; the page passes its state into `SurfacePanel`. */
export const useMissionSurfacesStore = createSurfacesStore("mission");
