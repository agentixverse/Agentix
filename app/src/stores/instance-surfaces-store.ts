import { createSurfacesStore } from "./page-surfaces-store";

/** An installed data thread's page right pane (`/observatory/instances/$instanceId`): credentials, consumers, uninstall.
 *  The header toggle reads it; a panel's `connect` ask opens it. */
export const useInstanceSurfacesStore = createSurfacesStore("instance");
