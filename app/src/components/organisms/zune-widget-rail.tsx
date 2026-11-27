import { AlertTriangle, Blocks, RefreshCw, X } from "lucide-react";
import * as React from "react";

import { Button } from "@/components/atoms/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/atoms/card";
import { getWidget } from "@/constants/widget-registry";
import type { WidgetDefinition } from "@/types/dashboard";
import {
  WIDGET_SIZE_SPANS,
  type WidgetDescriptor,
  type WidgetGridBounds,
  type WidgetSize,
} from "@/types/widgets-and-panes";
import { cn } from "@/utils";

/* ────────────────────────────── helpers ─────────────────────────────── */

export const DEFAULT_ZUNE_GRID_BOUNDS: WidgetGridBounds = {
  columns: 4,
  cellPx: 176,
  gapPx: 12,
};

/**
 * Map a legacy `13.3` card size (`sm` | `md` | `lg`) to a `9.7b` `WidgetSize` token.
 * See `docs/reference/ui/widgets-and-panes.mdx` ("Supported tile sizes").
 */
export function mapLegacySizeToWidgetSize(size: "sm" | "md" | "lg"): WidgetSize {
  switch (size) {
    case "sm":
      return "1x1";
    case "md":
      return "2x1";
    case "lg":
      return "2x2";
  }
}

/**
 * Convert a native `WidgetDefinition` from `WIDGET_REGISTRY` into a `WidgetDescriptor`
 * compatible with `ZuneWidgetRail` and `AmbientRail`.
 */
export function nativeWidgetToDescriptor(
  def: WidgetDefinition
): WidgetDescriptor {
  const defaultSize = mapLegacySizeToWidgetSize(def.size);
  return {
    id: def.id,
    title: def.name,
    description: def.description,
    source: "native",
    defaultSize,
    supportedSizes: [defaultSize],
    rails: ["ambient", "vertical"],
    requiresOrb: def.requiresOrb,
  };
}

/**
 * Resolve a valid tile size for a widget descriptor (rule 2: must be in `supportedSizes`).
 */
export function resolveTileSize(
  descriptor: WidgetDescriptor,
  requestedSize?: WidgetSize
): WidgetSize {
  if (requestedSize && descriptor.supportedSizes.includes(requestedSize)) {
    return requestedSize;
  }
  if (descriptor.supportedSizes.includes(descriptor.defaultSize)) {
    return descriptor.defaultSize;
  }
  return descriptor.supportedSizes[0] ?? "1x1";
}

/* ──────────────────── per-tile error boundary (rule 4) ───────────────── */

interface TileErrorBoundaryProps {
  title: string;
  children: React.ReactNode;
}

interface TileErrorBoundaryState {
  hasError: boolean;
  message: string | null;
}

/**
 * Rule 4 (`docs/reference/ui/widgets-and-panes.mdx`):
 * "A broken widget fails inside its tile only. Rendering errors, bridge timeouts,
 * or WASM traps in a widget are caught at the tile boundary and replaced with an
 * inline tile error state. Sibling tiles, the rail scroll loop, and the rest of
 * the dashboard continue uninterrupted."
 */
export class WidgetTileErrorBoundary extends React.Component<
  TileErrorBoundaryProps,
  TileErrorBoundaryState
> {
  override state: TileErrorBoundaryState = { hasError: false, message: null };

  static getDerivedStateFromError(error: unknown): TileErrorBoundaryState {
    const message =
      error instanceof Error ? error.message : "Widget failed to render";
    return { hasError: true, message };
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: null });
  };

  override render() {
    if (this.state.hasError) {
      return (
        <Card
          data-slot="widget-tile-error"
          className="border-destructive/40 flex h-full flex-col justify-between border-dashed"
        >
          <CardHeader className="pb-2">
            <CardTitle className="text-destructive flex items-center gap-1.5 text-xs font-medium">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span className="truncate">{this.props.title}</span>
            </CardTitle>
            <CardDescription className="line-clamp-2 text-xs">
              {this.state.message ?? "Widget error"}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            <Button
              size="sm"
              variant="outline"
              onClick={this.handleReset}
              className="h-7 gap-1.5 text-xs"
            >
              <RefreshCw className="size-3" />
              Reload tile
            </Button>
          </CardContent>
        </Card>
      );
    }
    return this.props.children;
  }
}

/* ─────────────────────────── tile renderer ───────────────────────────── */

function ThreadWidgetTile({
  descriptor,
  hasConnectedOrb,
  renderThreadWidget,
}: {
  descriptor: WidgetDescriptor;
  hasConnectedOrb: boolean;
  renderThreadWidget?: (descriptor: WidgetDescriptor) => React.ReactNode;
}) {
  if (descriptor.requiresOrb && !hasConnectedOrb) {
    return (
      <Card className="flex h-full flex-col justify-between border-dashed">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-1.5 text-sm font-medium">
            <Blocks className="text-muted-foreground size-4 shrink-0" />
            <span className="truncate">{descriptor.title}</span>
          </CardTitle>
          <CardDescription className="line-clamp-2 text-xs">
            Waiting for a connected orb
          </CardDescription>
        </CardHeader>
        <CardContent className="text-muted-foreground pt-0 text-xs">
          Connect an orb to stream live data for this thread widget.
        </CardContent>
      </Card>
    );
  }

  if (renderThreadWidget) {
    return <>{renderThreadWidget(descriptor)}</>;
  }

  return (
    <Card className="flex h-full flex-col justify-between">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-1.5 text-sm font-medium">
          <Blocks className="text-muted-foreground size-4 shrink-0" />
          <span className="truncate">{descriptor.title}</span>
        </CardTitle>
        <CardDescription className="line-clamp-2 text-xs">
          {descriptor.description}
        </CardDescription>
      </CardHeader>
      <CardContent className="text-muted-foreground pt-0 text-xs">
        {descriptor.threadId ? `Thread: ${descriptor.threadId}` : "Thread widget"}
      </CardContent>
    </Card>
  );
}

function TileContent({
  descriptor,
  sectorId,
  hasConnectedOrb,
  renderThreadWidget,
}: {
  descriptor: WidgetDescriptor;
  sectorId: number | null;
  hasConnectedOrb: boolean;
  renderThreadWidget?: (descriptor: WidgetDescriptor) => React.ReactNode;
}) {
  if (descriptor.source === "thread") {
    return (
      <ThreadWidgetTile
        descriptor={descriptor}
        hasConnectedOrb={hasConnectedOrb}
        renderThreadWidget={renderThreadWidget}
      />
    );
  }

  const nativeDef = getWidget(descriptor.id);
  if (!nativeDef) {
    return (
      <Card className="border-destructive/40 flex h-full flex-col border-dashed">
        <CardHeader>
          <CardDescription>Widget unavailable</CardDescription>
          <CardTitle className="text-sm font-medium">
            {descriptor.title}
          </CardTitle>
        </CardHeader>
      </Card>
    );
  }

  const Component = nativeDef.component;
  return <Component sectorId={sectorId} widgetId={descriptor.id} />;
}

/* ─────────────────────────── ZuneWidgetRail ──────────────────────────── */

export interface ZuneWidgetRailProps {
  /** Widgets to pack into the bounded vertical grid (native or thread-contributed). */
  widgets: readonly WidgetDescriptor[];
  /** Active sector id passed to native widgets. */
  sectorId: number | null;
  /** Whether the active sector has at least one connected orb (for `requiresOrb` thread widgets). */
  hasConnectedOrb?: boolean;
  /** Bounded grid geometry (columns, cellPx, gapPx, optional maxRows). */
  bounds?: WidgetGridBounds;
  /** Optional per-widget size overrides (validated against `supportedSizes`). */
  sizeOverrides?: Readonly<Record<string, WidgetSize>>;
  /** Optional renderer for thread-contributed widgets once the panel bridge is wired. */
  renderThreadWidget?: (descriptor: WidgetDescriptor) => React.ReactNode;
  /** Optional section title. */
  title?: string;
  /** Optional unique instance keys aligned with `widgets` (e.g. `CardInstance.id`). */
  tileKeys?: readonly string[];
  /** When true and `onRemoveTile` is provided, renders a remove button per tile. */
  isEditing?: boolean;
  /** Called when the user removes a tile in edit mode. */
  onRemoveTile?: (tileKey: string, descriptor: WidgetDescriptor) => void;
  className?: string;
}

/**
 * Zune-style vertical bounded box widget rail.
 *
 * Spec: `docs/reference/ui/widgets-and-panes.mdx` ("Rails" -> `vertical`, rules 1, 2, 4).
 *
 * - Packs `1x1`, `2x1`, `1x2`, and `2x2` widgets into a bounded multi-column
 *   dense grid with uniform cell size and gap.
 * - Rail owns all pixel geometry from `WidgetGridBounds`; widgets fill `h-full w-full`.
 * - Every tile is wrapped in `WidgetTileErrorBoundary` so a broken widget fails
 *   inside its tile only.
 */
export function ZuneWidgetRail({
  widgets,
  sectorId,
  hasConnectedOrb = false,
  bounds = DEFAULT_ZUNE_GRID_BOUNDS,
  sizeOverrides,
  renderThreadWidget,
  title,
  tileKeys,
  isEditing = false,
  onRemoveTile,
  className,
}: ZuneWidgetRailProps) {
  const columns = Math.max(2, bounds.columns);
  const verticalTiles = React.useMemo(
    () =>
      widgets
        .map((descriptor, index) => ({
          descriptor,
          tileKey: tileKeys?.[index] ?? `${descriptor.id}-${index}`,
        }))
        .filter(({ descriptor }) => descriptor.rails.includes("vertical")),
    [widgets, tileKeys]
  );

  const maxHeightPx =
    bounds.maxRows && bounds.maxRows > 0
      ? bounds.maxRows * bounds.cellPx + (bounds.maxRows - 1) * bounds.gapPx
      : undefined;

  if (verticalTiles.length === 0) {
    return null;
  }

  return (
    <section
      data-slot="zune-widget-rail"
      className={cn("flex flex-col gap-2", className)}
    >
      {title && (
        <header className="flex items-center justify-between">
          <h3 className="text-sm font-medium">{title}</h3>
          <span className="text-muted-foreground text-xs">
            {verticalTiles.length}{" "}
            {verticalTiles.length === 1 ? "tile" : "tiles"}
          </span>
        </header>
      )}

      <div
        className={cn(
          "grid grid-flow-dense",
          maxHeightPx !== undefined && "overflow-y-auto pr-1"
        )}
        style={{
          gridTemplateColumns: `repeat(${columns}, minmax(0, ${bounds.cellPx}px))`,
          gridAutoRows: `${bounds.cellPx}px`,
          gap: `${bounds.gapPx}px`,
          maxHeight: maxHeightPx !== undefined ? `${maxHeightPx}px` : undefined,
        }}
      >
        {verticalTiles.map(({ descriptor, tileKey }) => {
          const tileSize = resolveTileSize(
            descriptor,
            sizeOverrides?.[tileKey] ?? sizeOverrides?.[descriptor.id]
          );
          const span = WIDGET_SIZE_SPANS[tileSize];
          const colSpan = Math.min(span.cols, columns);

          return (
            <div
              key={tileKey}
              data-slot="zune-widget-tile"
              data-widget-id={descriptor.id}
              data-widget-size={tileSize}
              className="min-h-0 min-w-0 overflow-hidden"
              style={{
                gridColumn: `span ${colSpan} / span ${colSpan}`,
                gridRow: `span ${span.rows} / span ${span.rows}`,
              }}
            >
              <div className="flex h-full flex-col gap-1">
                {isEditing && onRemoveTile && (
                  <div className="flex shrink-0 items-center justify-between gap-1">
                    <span className="text-muted-foreground font-mono text-[10px]">
                      {tileSize}
                    </span>
                    <button
                      type="button"
                      aria-label="Remove card"
                      onClick={() => onRemoveTile(tileKey, descriptor)}
                      className="bg-background text-muted-foreground hover:text-destructive rounded-md border p-1"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                )}
                <div className="min-h-0 flex-1 overflow-hidden">
                  <WidgetTileErrorBoundary title={descriptor.title}>
                    <TileContent
                      descriptor={descriptor}
                      sectorId={sectorId}
                      hasConnectedOrb={hasConnectedOrb}
                      renderThreadWidget={renderThreadWidget}
                    />
                  </WidgetTileErrorBoundary>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
