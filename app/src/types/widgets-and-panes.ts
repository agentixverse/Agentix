import type { TradeMode } from "@/modes/types";

/**
 * Shared TypeScript contracts for dashboard Widgets and Mission Panes.
 *
 * Spec: `docs/reference/ui/widgets-and-panes.mdx`
 * Consumed by:
 * - `9.7c` (Mission dockable right side panel — `PanelRight`)
 * - `9.7e` (Dashboard horizontal ambient rail & Zune-style vertical bounded widget rail)
 */

/* ────────────────────────────── Widgets ────────────────────────────── */

/**
 * Supported dashboard widget tile sizes (`columns` × `rows`).
 * See `docs/reference/ui/widgets-and-panes.mdx` ("Supported tile sizes").
 */
export const WIDGET_SIZES = ["1x1", "2x1", "1x2", "2x2"] as const;

export type WidgetSize = (typeof WIDGET_SIZES)[number];

/** Grid span (columns × rows) for each `WidgetSize` token. */
export const WIDGET_SIZE_SPANS: Readonly<
  Record<WidgetSize, Readonly<{ cols: 1 | 2; rows: 1 | 2 }>>
> = {
  "1x1": { cols: 1, rows: 1 },
  "2x1": { cols: 2, rows: 1 },
  "1x2": { cols: 1, rows: 2 },
  "2x2": { cols: 2, rows: 2 },
};

/** Dashboard rail surfaces a widget may mount in. */
export const WIDGET_RAILS = ["ambient", "vertical"] as const;

export type WidgetRailKind = (typeof WIDGET_RAILS)[number];

/** Where a widget or pane originates. */
export type UiSurfaceSource = "native" | "thread";

/**
 * Bounded grid geometry owned by the Zune-style vertical widget rail.
 * Widgets declare `WidgetSize` tokens; the rail computes pixels from these bounds.
 */
export interface WidgetGridBounds {
  /** Number of columns in the bounded vertical rail (minimum 2 to fit `2x1`/`2x2`). */
  readonly columns: number;
  /** Maximum number of rows visible in a single bounded box section (optional). */
  readonly maxRows?: number;
  /** Base square cell size in CSS pixels. */
  readonly cellPx: number;
  /** Uniform gap between cells in CSS pixels. */
  readonly gapPx: number;
}

/**
 * Declarative descriptor for a dashboard widget (native or thread-contributed).
 * Mirrors the `ui.widgets[]` manifest schema in `docs/reference/ui/widgets-and-panes.mdx`.
 */
export interface WidgetDescriptor {
  /** Stable identifier (namespaced by threadId for thread widgets). */
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly source: UiSurfaceSource;
  /** Default tile size; must be included in `supportedSizes`. */
  readonly defaultSize: WidgetSize;
  /** Allowed tile sizes this widget can render cleanly in. */
  readonly supportedSizes: readonly WidgetSize[];
  /** Rails this widget is compatible with. */
  readonly rails: readonly WidgetRailKind[];
  /** True when the widget requires a connected orb to render live data. */
  readonly requiresOrb?: boolean;
  /** Minimum polling interval in ms (floor: 1000 ms) for tool-backed widgets. */
  readonly refreshMs?: number;
  /** Thread-only fields (present when `source === "thread"`). */
  readonly threadId?: string;
  readonly attachmentId?: string;
  readonly entry?: string;
  readonly rooms?: readonly string[];
  readonly tools?: readonly string[];
}

/* ─────────────────────────────── Panes ─────────────────────────────── */

/**
 * Built-in panes shipped by Agentix and hosted in the Mission dockable right panel (`PanelRight`).
 */
export const BUILTIN_PANE_IDS = ["live-strategy"] as const;

export type BuiltinPaneId = (typeof BUILTIN_PANE_IDS)[number];

/**
 * Read-only mission context passed to any pane mounted inside `PanelRight`.
 * See `docs/reference/ui/widgets-and-panes.mdx` ("Context passed to a pane").
 */
export interface PaneContext {
  /** Active sector containing the mission. */
  readonly sectorId: number;
  /** Active mission identifier. */
  readonly missionId: string;
  /** Orbs attached to the active mission. */
  readonly orbIds: readonly string[];
  /** Active instrument/trading mode, or `null` when none is bound. */
  readonly mode: TradeMode | null;
  /** True when the mission is concluded; mutating asks must be disabled. */
  readonly readOnly: boolean;
}

/**
 * Declarative descriptor for a Mission right-drawer pane (built-in or thread-contributed).
 * Mirrors the `ui.panes[]` manifest schema in `docs/reference/ui/widgets-and-panes.mdx`.
 */
export interface PaneDescriptor {
  /** Stable identifier for the pane. */
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly source: UiSurfaceSource;
  /** Present when `source === "native"`. */
  readonly builtinId?: BuiltinPaneId;
  /** Instrument/trading modes this pane supports. Omit or leave empty for all modes. */
  readonly modes?: readonly TradeMode[];
  /** Thread-only fields (present when `source === "thread"`). */
  readonly threadId?: string;
  readonly attachmentId?: string;
  readonly entry?: string;
  readonly rooms?: readonly string[];
  readonly tools?: readonly string[];
}
