import { describe, expect, test } from "bun:test";

import { createSurfacesStore } from "./page-surfaces-store";

describe("surfaces store transitions", () => {
  test("starts closed with no active surface", () => {
    const useStore = createSurfacesStore("w2-test-start");
    expect(useStore.getState().open).toBe(false);
    expect(useStore.getState().active).toBeNull();
  });

  test("openSurface opens the panel onto the surface", () => {
    const useStore = createSurfacesStore("w2-test-open");
    useStore.getState().openSurface("account");
    expect(useStore.getState().open).toBe(true);
    expect(useStore.getState().active).toBe("account");
  });

  test("back returns to the list but keeps the panel open", () => {
    const useStore = createSurfacesStore("w2-test-back");
    useStore.getState().openSurface("account");
    useStore.getState().back();
    expect(useStore.getState().open).toBe(true);
    expect(useStore.getState().active).toBeNull();
  });

  test("setOpen closes and reopens onto the last surface", () => {
    const useStore = createSurfacesStore("w2-test-reopen");
    useStore.getState().openSurface("strategy");
    useStore.getState().setOpen(false);
    expect(useStore.getState().open).toBe(false);
    expect(useStore.getState().active).toBe("strategy");
    useStore.getState().setOpen(true);
    expect(useStore.getState().open).toBe(true);
    expect(useStore.getState().active).toBe("strategy");
  });

  test("factories are independent per page name", () => {
    const orb = createSurfacesStore("w2-test-orb");
    const mission = createSurfacesStore("w2-test-mission");
    orb.getState().openSurface("account");
    expect(orb.getState().active).toBe("account");
    expect(mission.getState().open).toBe(false);
    expect(mission.getState().active).toBeNull();
  });
});
