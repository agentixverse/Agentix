/**
 * Dashboard — card-rail + widget-registry model.
 *
 * The dashboard is bare by default and user-curated. Its shape is:
 *
 *   DashboardLayout → RailConfig[] → CardInstance[] → (registry lookup) → WidgetDefinition
 *
 * ONE dimension, always: a rail is a horizontal line of cards. There is no
 * grid, no x/y, no width/height per card — a card declares a size TOKEN and
 * the rail owns the pixels. That is what makes "any card fits any rail" true
 * by construction rather than by convention.
 *
 * Supersedes the earlier `ModuleType`/`DashboardModuleConfig` sketch in this
 * file, which had zero importers and modelled a 2-D grid we are not building.
 */

import type * as React from "react";

/* ────────────────────────────── widgets ────────────────────────────── */

/**
 * Where a widget came from.
 * - `native` — ships with agentix.
 * - `thread` — contributed by an installed thread's AGX manifest (`ui` field).
 *   Reserved: the registry API is proven end-to-end this round with a
 *   placeholder renderer; real thread iframes are a later round.
 */
export type WidgetCategory = "native" | "thread";

/**
 * The card size contract. A widget declares a token; `RAIL_CARD_WIDTH` in
 * `@/components/molecules/card-rail` is the single place tokens become pixels.
 * Adding a size means adding one entry there — never per-card CSS.
 */
export type WidgetSize = "sm" | "md" | "lg";

/** Props every registered widget receives. Uniform, so any card fits any rail. */
export interface WidgetProps {
  /** Sector the dashboard is scoped to. `null` when none is selected. */
  sectorId: number | null;
  /** Registry id of the widget being rendered (useful for thread widgets). */
  widgetId: string;
}

export interface WidgetDefinition {
  /** Stable registry key. Persisted in layout; renaming one orphans instances. */
  id: string;
  name: string;
  description: string;
  category: WidgetCategory;
  size: WidgetSize;
  component: React.ComponentType<WidgetProps>;
  /**
   * True when the widget needs at least one orb to show anything real.
   * Drives the "Create an orb to unlock portfolio cards" curation prompt.
   */
  /**
   * DECLARED BY EVERY WIDGET, READ BY NOTHING (rotation #5 finding).
   *
   * Each registry entry states whether it needs an orb to be meaningful, and
   * no code has ever consulted the flag — the canvas gates its curation
   * prompts on a separately-computed `hasOrbs`, and the widget picker ignores
   * this entirely. So `requiresOrb: true` and `requiresOrb: false` are
   * behaviourally identical today.
   *
   * Left in place rather than deleted because the picker is the obvious
   * consumer ("this card needs an orb" beside a card that would render empty),
   * and that is a product decision rather than a cleanup. Flagged for a ruling
   * in the R15 report; if the answer is "no consumer coming", it should go —
   * an unread declaration is inventory, and inventory nobody has claimed is
   * how the saved-but-inert preference started.
   */
  requiresOrb?: boolean;
}

/* ────────────────────────────── layout ─────────────────────────────── */

/** One placed card. `widgetId` resolves against the registry at render time. */
export interface CardInstance {
  /** Unique per placement — the same widget may appear on several rails. */
  id: string;
  widgetId: string;
}

export type RailLayout = "horizontal" | "vertical";

export interface RailConfig {
  id: string;
  title: string;
  /**
   * Rail layout mode. Defaults to `"horizontal"` when omitted for backward
   * compatibility with persisted layouts.
   * - `"horizontal"` — single-row card rail (`CardRail`, supports `marquee`).
   * - `"vertical"` — Zune-style vertical bounded box grid (`ZuneWidgetRail`).
   */
  layout?: RailLayout;
  /**
   * Ambient auto-scroll. Presentation-only: a marquee rail is not
   * interactive and cannot be edited (see `card-rail.tsx` for why the
   * exclusivity is structural rather than guarded). Horizontal rails only.
   */
  marquee: boolean;
  cards: CardInstance[];
}

export interface DashboardLayout {
  /** Bumped when the persisted shape changes; drives zustand `migrate`. */
  version: number;
  rails: RailConfig[];
}
