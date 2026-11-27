import * as React from "react";
import { create } from "zustand";
import { createJSONStorage, devtools, persist } from "zustand/middleware";
import { immer } from "zustand/middleware/immer";

import { STARTER_WIDGET_IDS } from "@/constants/widget-registry";
import type {
  CardInstance,
  DashboardLayout,
  RailConfig,
  RailLayout,
} from "@/types/dashboard";

/**
 * Dashboard layout state — ONE LAYOUT PER SECTOR.
 *
 * ── WHY THIS CHANGED ──────────────────────────────────────────────────────
 * There used to be a single `layout` for the whole tradespace. Every sector
 * showed the same rails, so switching sector re-pointed the widgets at new data
 * while the curation stayed put. That is wrong in the specific way this product
 * cannot afford: a sector is a trading ENVIRONMENT — paper and live are
 * different money — and the cards a user wants in front of them differ per
 * environment. Worse, the layout looked unchanged across the switch, which is
 * the visual cue people rely on to know whether anything happened.
 *
 * Layouts are now keyed by sector id. Switching sector switches dashboards.
 *
 * Persisted to localStorage now; the same actions will back onto an API when
 * the persistence contract is negotiated with Agent A. Nothing here assumes
 * localStorage beyond the `persist` config, so that swap is a storage-adapter
 * change, not a rewrite.
 *
 * ── THE DEFAULT IS ONE CARD, NOT ZERO AND NOT FOUR (R26) ──────────────────
 * It used to be completely bare, on the reasoning that a new user with no orbs
 * should be taught by curation prompts rather than shown four widgets reading
 * zeros. That reasoning was about FAKE NUMBERS, and it still holds for the
 * analytics cards — a `$0.00` on an empty sector is a claim.
 *
 * The deployments card is not that. It answers "is anything trading my money",
 * its empty state is a true sentence rather than a zero, and the operator ruled
 * it default-on because the alternative is a widget you must know to add in
 * order to learn that a strategy is running. That is Emergency-Stop adjacent:
 * safety information behind an opt-in nobody opts into.
 *
 * So the default is exactly one card, and the line is drawn where it was
 * already drawn — nothing that would render an invented number.
 */

/**
 * Bumped to 3 for the deployments default.
 *
 * The migration is ADDITIVE ONLY: it inserts the deployments card at the top of
 * an existing layout's first rail and touches nothing else — no removal, no
 * reordering, no rail changes. Rewriting curation someone did by hand would be
 * a worse trespass than the gap it fixes, but leaving existing dashboards alone
 * entirely would leave every current user with exactly the hazard the ruling is
 * about. Adding one card is the smallest thing that actually delivers it.
 */
const LAYOUT_VERSION = 4;

/** Present in every default layout. */
const DEFAULT_WIDGET_ID = "native.deployments";

/** Ids are only ever compared, never parsed. */
function makeId(prefix: string) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function makeRail(
  title: string,
  cards: CardInstance[] = [],
  layout: RailLayout = "horizontal"
): RailConfig {
  return { id: makeId("rail"), title, layout, marquee: false, cards };
}

function defaultLayout(): DashboardLayout {
  return {
    version: LAYOUT_VERSION,
    rails: [
      makeRail(
        "Overview",
        STARTER_WIDGET_IDS.map((widgetId) => ({ id: makeId("card"), widgetId })),
      ),
    ],
  };
}

interface DashboardState {
  /** Keyed by sector id, stringified because JSON object keys are strings. */
  layouts: Record<string, DashboardLayout>;
  /**
   * The pre-v2 single layout, held until one sector adopts it.
   *
   * Version 1 stored one layout for the whole tradespace. Discarding it on
   * upgrade would silently delete curation the user actually did, and there is
   * no sector id recorded against it to migrate it to — so it waits here and
   * the first sector to open an empty dashboard takes it. Cleared on adoption,
   * so this runs exactly once per install.
   */
  legacyLayout: DashboardLayout | null;
  /** Curation mode. Drag handles, remove buttons and rail controls appear. */
  isEditing: boolean;
}

interface DashboardActions {
  setEditing: (editing: boolean) => void;

  addRail: (sectorId: number, title?: string, layout?: RailLayout) => void;
  removeRail: (sectorId: number, railId: string) => void;
  renameRail: (sectorId: number, railId: string, title: string) => void;
  setRailLayout: (sectorId: number, railId: string, layout: RailLayout) => void;
  toggleMarquee: (sectorId: number, railId: string) => void;

  addCard: (sectorId: number, railId: string, widgetId: string) => void;
  removeCard: (sectorId: number, railId: string, cardId: string) => void;
  /**
   * Moves a card within or across rails. `toIndex` is the destination index in
   * the destination rail AFTER removal from the source.
   */
  moveCard: (
    sectorId: number,
    fromRailId: string,
    cardId: string,
    toRailId: string,
    toIndex: number
  ) => void;

  seedStarterCards: (sectorId: number) => void;
  resetLayout: (sectorId: number) => void;

  /** Reads a sector's layout, creating (or adopting) one on first access. */
  ensureLayout: (sectorId: number) => void;
}

type DashboardStore = DashboardState & DashboardActions;

const findRail = (layout: DashboardLayout, railId: string) =>
  layout.rails.find((rail) => rail.id === railId);

export const useDashboardStore = create<DashboardStore>()(
  devtools(
    persist(
      immer<DashboardStore>((set) => {
        /**
         * Every mutation goes through here, so "which sector's layout" is
         * answered in one place and no action can forget to scope itself.
         */
        const onLayout = (
          sectorId: number,
          mutate: (layout: DashboardLayout) => void
        ) =>
          set((state) => {
            const key = String(sectorId);
            state.layouts[key] ??= defaultLayout();
            mutate(state.layouts[key]);
          });

        return {
          layouts: {},
          legacyLayout: null,
          isEditing: false,

          ensureLayout: (sectorId) =>
            set((state) => {
              const key = String(sectorId);
              const existing = state.layouts[key];
              if (existing) {
                // A layout with zero rails is a dead end: rails are where the
                // "Add card" affordance lives, so there is no way back except
                // Reset, which most people will not find. Reachable by removing
                // the last rail, and by adopting a v1 layout that was already in
                // that state. Healed on read rather than defended against at
                // every call site.
                if (existing.rails.length === 0) {
                  existing.rails.push(makeRail("Overview"));
                }
                return;
              }
              if (state.legacyLayout) {
                state.layouts[key] = state.legacyLayout;
                state.legacyLayout = null;
                if (state.layouts[key].rails.length === 0) {
                  state.layouts[key].rails.push(makeRail("Overview"));
                }
                return;
              }
              state.layouts[key] = defaultLayout();
            }),

          setEditing: (editing) =>
            set((state) => {
              state.isEditing = editing;
              // Marquee and editing are mutually exclusive by construction:
              // entering edit mode stills every rail rather than leaving a
              // drifting track under the pointer.
              if (editing) {
                for (const layout of Object.values(state.layouts)) {
                  for (const rail of layout.rails) rail.marquee = false;
                }
              }
            }),

          addRail: (sectorId, title, layout = "horizontal") =>
            onLayout(sectorId, (l) => {
              const defaultTitle =
                layout === "vertical"
                  ? `Zune Rail ${l.rails.length + 1}`
                  : `Rail ${l.rails.length + 1}`;
              l.rails.push(makeRail(title ?? defaultTitle, [], layout));
            }),

          removeRail: (sectorId, railId) =>
            onLayout(sectorId, (layout) => {
              layout.rails = layout.rails.filter((rail) => rail.id !== railId);
            }),

          renameRail: (sectorId, railId, title) =>
            onLayout(sectorId, (layout) => {
              const rail = findRail(layout, railId);
              if (rail) rail.title = title;
            }),

          setRailLayout: (sectorId, railId, layout) =>
            onLayout(sectorId, (dashboard) => {
              const rail = findRail(dashboard, railId);
              if (!rail) return;
              rail.layout = layout;
              if (layout === "vertical") {
                rail.marquee = false;
              }
            }),

          toggleMarquee: (sectorId, railId) =>
            onLayout(sectorId, (layout) => {
              const rail = findRail(layout, railId);
              if (!rail || (rail.layout ?? "horizontal") === "vertical") return;
              rail.marquee = !rail.marquee;
            }),

          addCard: (sectorId, railId, widgetId) =>
            onLayout(sectorId, (layout) => {
              const rail = findRail(layout, railId);
              if (rail) rail.cards.push({ id: makeId("card"), widgetId });
            }),

          removeCard: (sectorId, railId, cardId) =>
            onLayout(sectorId, (layout) => {
              const rail = findRail(layout, railId);
              if (rail) rail.cards = rail.cards.filter((c) => c.id !== cardId);
            }),

          moveCard: (sectorId, fromRailId, cardId, toRailId, toIndex) =>
            onLayout(sectorId, (layout) => {
              const from = findRail(layout, fromRailId);
              const to = findRail(layout, toRailId);
              if (!from || !to) return;

              const index = from.cards.findIndex((c) => c.id === cardId);
              if (index === -1) return;

              const [card] = from.cards.splice(index, 1);
              const clamped = Math.max(0, Math.min(toIndex, to.cards.length));
              to.cards.splice(clamped, 0, card);
            }),

          seedStarterCards: (sectorId) =>
            onLayout(sectorId, (layout) => {
              if (layout.rails.length === 0) layout.rails.push(makeRail("Overview"));
              const rail = layout.rails[0];
              /*
                Skip anything already on the board. Before the deployments card
                became a default this could not collide with anything, so it
                appended blindly; now "Add starter cards" on a fresh dashboard
                would have produced two identical deployment widgets, which
                reads as a bug in the data rather than in the seeding.
              */
              const present = new Set(
                layout.rails.flatMap((r) => r.cards.map((card) => card.widgetId))
              );
              for (const widgetId of STARTER_WIDGET_IDS) {
                if (present.has(widgetId)) continue;
                rail.cards.push({ id: makeId("card"), widgetId });
              }
            }),

          resetLayout: (sectorId) =>
            set((state) => {
              state.layouts[String(sectorId)] = defaultLayout();
              state.isEditing = false;
            }),
        };
      }),
      {
        name: "dashboard-layout-storage",
        storage: createJSONStorage(() => localStorage),
        version: LAYOUT_VERSION,
        // Only layouts are durable. `isEditing` is session UI state — a user
        // who reloads should land on their dashboard, not in edit mode.
        partialize: (state) => ({
          layouts: state.layouts,
          legacyLayout: state.legacyLayout,
        }),
        migrate: (persisted, version) => {
          if (version >= LAYOUT_VERSION) return persisted as DashboardState;

          /*
            ── THIS BRANCH IS GUARDED BY SHAPE, NOT BY VERSION NUMBER ────────
            It used to fire on `version < 2` alone, and returning `layouts: {}`
            is DESTRUCTIVE — it discards every per-sector layout the user built.

            That is not hypothetical. I bumped LAYOUT_VERSION to 3 in one edit
            and wrote the v2 → v3 branch in the next; the dev server reloaded in
            between, ran this code with version 2 against a version-3 constant,
            took the v1 path, and wiped the operator's dashboard. A half-written
            change is a change, the moment it hits disk with HMR watching.

            So the version number no longer decides on its own. v1 is a SHAPE:
            a single `layout` key and no `layouts` map. A persisted state that
            has `layouts` is never v1, whatever the number says, and the
            fallthrough below preserves it. Same lesson as the R25 classifier —
            test the payload, not the label.
          */
          const maybeV1 = persisted as
            | { layout?: DashboardLayout; layouts?: unknown }
            | undefined;
          if (maybeV1 && !maybeV1.layouts) {
            return {
              layouts: {},
              legacyLayout: maybeV1.layout ?? null,
              isEditing: false,
            } as DashboardState;
          }

          /*
            v2 → v3: the deployments card becomes part of every dashboard.

            Additive and idempotent. A layout that already has the card is left
            exactly as it is — including one where the user deliberately placed
            it somewhere other than the top, which must not be "corrected".
          */
          const state = persisted as DashboardState;
          for (const layout of Object.values(state.layouts ?? {})) {
            if (layout.rails.length === 0) layout.rails.push(makeRail("Overview"));
            const present = layout.rails.some((rail) =>
              rail.cards.some((card) => card.widgetId === DEFAULT_WIDGET_ID)
            );
            if (!present) {
              layout.rails[0].cards.unshift({
                id: makeId("card"),
                widgetId: DEFAULT_WIDGET_ID,
              });
            }
            layout.version = LAYOUT_VERSION;
          }
          return { ...state, isEditing: false };
        },
      }
    ),
    { name: "DashboardStore" }
  )
);

/**
 * A sector's dashboard, with every action pre-bound to it.
 *
 * The scoping lives here rather than at each call site on purpose: the canvas
 * calls `addCard(railId, widgetId)` in six places, and a version of this where
 * each caller remembers to pass a sector id is a version where one of them
 * eventually does not — writing a card into the wrong sector's dashboard.
 */
/**
 * The layout rendered before a sector's real one exists.
 *
 * A module constant, not a `defaultLayout()` call in the render path. The first
 * version of this called the factory inline, which mints fresh `rail_xxxx` ids
 * on EVERY render — so the empty rail had a different identity each frame,
 * dnd-kit's droppable registration churned, and the id the user dropped onto
 * had already ceased to exist by the time the handler ran. Frozen so the
 * mistake cannot come back by accident.
 */
/*
  Carries the deployments card too, so the placeholder and the real layout
  agree. If this stayed bare, every dashboard would render empty for a frame
  and then pop a card in — and "did something just appear?" is the wrong first
  impression for the one widget that reports on live money.

  Ids are literals rather than `makeId()` output for the reason in the note
  above: this object must have the same identity on every render.
*/
const EMPTY_LAYOUT: DashboardLayout = Object.freeze({
  version: LAYOUT_VERSION,
  rails: [
    Object.freeze({
      id: "rail_placeholder",
      title: "Overview",
      layout: "horizontal",
      marquee: false,
      cards: [
        Object.freeze({
          id: "card_placeholder_deployments",
          widgetId: DEFAULT_WIDGET_ID,
        }) as CardInstance,
      ],
    }) as RailConfig,
  ],
}) as DashboardLayout;

export function useSectorDashboard(sectorId: number | null) {
  const layouts = useDashboardStore((state) => state.layouts);
  const legacyLayout = useDashboardStore((state) => state.legacyLayout);
  const ensureLayout = useDashboardStore((state) => state.ensureLayout);
  const store = useDashboardStore();

  /*
   * Rails, cards, and marquee are local layout state, not host money.
   * They should still be editable before a sector exists. Key `0` is the
   * sector-less fallback scope (host sector ids start at 1), so customization
   * actions have a real destination instead of silently no-op'ing on `null`.
   */
  const scopeId = sectorId ?? 0;
  const key = String(scopeId);
  const stored = key === null ? undefined : layouts[key];

  // Adopt-or-create is a WRITE, so it happens after commit rather than during
  // render. Until it lands the placeholder above stands in — same shape, stable
  // identity, and `ensureLayout` is idempotent so a double-invoked effect is
  // harmless.
  React.useEffect(() => {
    if (!stored || stored.rails.length === 0) ensureLayout(scopeId);
  }, [scopeId, stored, ensureLayout]);

  const layout = stored ?? legacyLayout ?? EMPTY_LAYOUT;

  return {
    layout,
    isEditing: store.isEditing,
    setEditing: store.setEditing,
    addRail: (title?: string, layout?: RailLayout) =>
      store.addRail(scopeId, title, layout),
    removeRail: (railId: string) => store.removeRail(scopeId, railId),
    renameRail: (railId: string, title: string) =>
      store.renameRail(scopeId, railId, title),
    setRailLayout: (railId: string, layout: RailLayout) =>
      store.setRailLayout(scopeId, railId, layout),
    toggleMarquee: (railId: string) => store.toggleMarquee(scopeId, railId),
    addCard: (railId: string, widgetId: string) =>
      store.addCard(scopeId, railId, widgetId),
    removeCard: (railId: string, cardId: string) =>
      store.removeCard(scopeId, railId, cardId),
    moveCard: (
      fromRailId: string,
      cardId: string,
      toRailId: string,
      toIndex: number
    ) =>
      store.moveCard(scopeId, fromRailId, cardId, toRailId, toIndex),
    seedStarterCards: () => store.seedStarterCards(scopeId),
    resetLayout: () => store.resetLayout(scopeId),
  };
}
