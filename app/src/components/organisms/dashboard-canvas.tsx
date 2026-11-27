import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import {
  GripVertical,
  LayoutDashboard,
  LayoutGrid,
  Pencil,
  Plus,
  RotateCcw,
  Rows3,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import * as React from "react";

import { useOrbs } from "@/api/hooks/use-orbs";
import { Button } from "@/components/atoms/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/atoms/card";
import { Switch } from "@/components/atoms/switch";
import { CardRail, CardRailItem } from "@/components/molecules/card-rail";
import { WidgetPicker } from "@/components/organisms/widget-picker";
import {
  ZuneWidgetRail,
  nativeWidgetToDescriptor,
} from "@/components/organisms/zune-widget-rail";
import { getWidget } from "@/constants/widget-registry";
import { useRouter } from "@/hooks/navigation";
import { useSectorDashboard } from "@/stores/dashboard-store";
import type { CardInstance, RailConfig, WidgetSize } from "@/types/dashboard";
import type { SectorType } from "@/types/sector";
import type { WidgetDescriptor } from "@/types/widgets-and-panes";
import { cn } from "@/utils";

/**
 * The dashboard canvas: an ordered list of rails, each an ordered list of
 * cards, curated by drag-and-drop.
 *
 * Bare by default. A user with a sector and nothing else sees prompts that
 * teach the next step — add a card, create an orb — never empty widgets
 * rendering zeros.
 */

/* ─────────────────────────── drag transform ─────────────────────────── */

/**
 * dnd-kit ships a `CSS` helper in `@dnd-kit/utilities`, which is present in
 * node_modules ONLY as a transitive dependency of `@dnd-kit/sortable` — it is
 * not declared in `app/package.json`. Importing it would be a phantom
 * dependency: working today, breaking silently whenever sortable's own deps
 * change. The transform string is four fields of arithmetic, so we build it
 * here and the phantom import never exists to go stale.
 */
function toTransformStyle(
  transform: { x: number; y: number; scaleX: number; scaleY: number } | null,
  transition: string | undefined
): React.CSSProperties {
  if (!transform) return { transition };
  const { x, y, scaleX, scaleY } = transform;
  return {
    transform: `translate3d(${x}px, ${y}px, 0) scaleX(${scaleX}) scaleY(${scaleY})`,
    transition,
  };
}

/* ───────────────────────────── card cell ────────────────────────────── */

function WidgetBody({
  widgetId,
  sectorId,
}: {
  widgetId: string;
  sectorId: number | null;
}) {
  const widget = getWidget(widgetId);

  // Unknown id: a layout persisted against a registry that has since changed.
  // A normal state, not an error — the registry's `undefined` return is what
  // makes persisting `thread.*` ids safe before thread UIs exist.
  if (!widget) {
    return (
      <Card className="border-destructive/40 h-full border-dashed">
        <CardHeader>
          <CardDescription>Card unavailable</CardDescription>
          <CardTitle className="text-base font-medium">
            This card is no longer installed
          </CardTitle>
        </CardHeader>
      </Card>
    );
  }

  const Component = widget.component;
  return <Component sectorId={sectorId} widgetId={widgetId} />;
}

function SortableCard({
  card,
  size,
  sectorId,
  isEditing,
  onRemove,
}: {
  card: CardInstance;
  size: WidgetSize;
  sectorId: number | null;
  isEditing: boolean;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: card.id, disabled: !isEditing });

  return (
    <CardRailItem
      ref={setNodeRef}
      size={size}
      style={toTransformStyle(transform, transition)}
      className={cn(isDragging && "z-10 opacity-40")}
    >
      {/*
        Edit controls sit ABOVE the card, never on top of it. Overlaying them
        collided with whatever each widget happens to put in its top-right —
        `CardAction` badges, chart range toggles — and no amount of padding
        fixes that for every widget the registry will ever hold. Outside the
        card, the collision cannot occur at all.
      */}
      <div className="flex h-full flex-col gap-1">
        {isEditing && (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-label="Drag to reorder"
              className="bg-background text-muted-foreground hover:text-foreground cursor-grab rounded-md border p-1 active:cursor-grabbing"
              {...attributes}
              {...listeners}
            >
              <GripVertical className="size-4" />
            </button>
            <button
              type="button"
              aria-label="Remove card"
              onClick={onRemove}
              className="bg-background text-muted-foreground hover:text-destructive rounded-md border p-1"
            >
              <X className="size-4" />
            </button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-hidden">
          <WidgetBody widgetId={card.widgetId} sectorId={sectorId} />
        </div>
      </div>
    </CardRailItem>
  );
}

/* ────────────────────────────── the rail ────────────────────────────── */

function RailBlock({
  rail,
  sectorId,
  isEditing,
  hasOrbs,
}: {
  rail: RailConfig;
  sectorId: number | null;
  isEditing: boolean;
  hasOrbs: boolean;
}) {
  // Bound to this sector's layout — see `useSectorDashboard`. The rail cannot
  // write into another sector's dashboard because it never holds a sector id
  // to get wrong.
  const {
    addCard,
    removeCard,
    removeRail,
    setRailLayout,
    toggleMarquee,
    renameRail,
  } = useSectorDashboard(sectorId);
  const { setNodeRef, isOver } = useDroppable({ id: rail.id });

  const railLayout = rail.layout ?? "horizontal";
  const isVertical = railLayout === "vertical";

  // Editing forces stillness: a rail can never be both drifting and draggable.
  // Vertical Zune rails never use horizontal marquee.
  const marquee = !isVertical && rail.marquee && !isEditing;

  const cards = rail.cards.map((card) => (
    <SortableCard
      key={card.id}
      card={card}
      size={getWidget(card.widgetId)?.size ?? "sm"}
      sectorId={sectorId}
      isEditing={isEditing}
      onRemove={() => removeCard(rail.id, card.id)}
    />
  ));

  const zuneWidgets = React.useMemo<WidgetDescriptor[]>(() => {
    if (!isVertical) return [];
    return rail.cards.map((card) => {
      const def = getWidget(card.widgetId);
      if (def) return nativeWidgetToDescriptor(def);
      return {
        id: card.widgetId,
        title: "Card unavailable",
        description: "This card is no longer installed",
        source: "native",
        defaultSize: "1x1",
        supportedSizes: ["1x1"],
        rails: ["ambient", "vertical"],
      };
    });
  }, [isVertical, rail.cards]);

  const zuneTileKeys = React.useMemo(
    () => (isVertical ? rail.cards.map((card) => card.id) : []),
    [isVertical, rail.cards]
  );

  return (
    <section className="flex flex-col gap-2">
      <header className="flex items-center gap-2 px-4 lg:px-6">
        {isEditing ? (
          <input
            value={rail.title}
            onChange={(event) => renameRail(rail.id, event.target.value)}
            aria-label="Rail title"
            className="border-input focus-visible:ring-ring w-40 rounded-md border bg-transparent px-2 py-1 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
          />
        ) : (
          <h3 className="text-sm font-medium">{rail.title}</h3>
        )}

        <div className="ml-auto flex items-center gap-2">
          {isEditing && (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setRailLayout(rail.id, isVertical ? "horizontal" : "vertical")
                }
                aria-label={
                  isVertical
                    ? "Switch to horizontal rail"
                    : "Switch to vertical Zune rail"
                }
              >
                {isVertical ? (
                  <>
                    <Rows3 className="size-4" /> Horizontal
                  </>
                ) : (
                  <>
                    <LayoutGrid className="size-4" /> Zune
                  </>
                )}
              </Button>
              {!isVertical && (
                <label className="text-muted-foreground flex items-center gap-2 text-xs">
                  <Switch
                    checked={rail.marquee}
                    onCheckedChange={() => toggleMarquee(rail.id)}
                    aria-label="Ambient marquee"
                  />
                  Marquee
                </label>
              )}
              <WidgetPicker
                onAdd={(widgetId) => addCard(rail.id, widgetId)}
                hasOrbs={hasOrbs}
                trigger={
                  <Button size="sm" variant="ghost">
                    <Plus className="size-4" /> Card
                  </Button>
                }
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => removeRail(rail.id)}
                aria-label="Remove rail"
              >
                <Trash2 className="size-4" />
              </Button>
            </>
          )}
          {!isEditing && !isVertical && rail.marquee && (
            <span className="text-muted-foreground text-xs">ambient</span>
          )}
          {!isEditing && isVertical && (
            <span className="text-muted-foreground text-xs">zune</span>
          )}
        </div>
      </header>

      <div
        ref={setNodeRef}
        className={cn(
          "rounded-lg px-4 py-1 transition-colors lg:px-6",
          isOver && isEditing && "bg-accent/40"
        )}
      >
        {rail.cards.length === 0 ? (
          <EmptyRailPrompt
            railId={rail.id}
            hasOrbs={hasOrbs}
            onAdd={(widgetId) => addCard(rail.id, widgetId)}
          />
        ) : isVertical ? (
          <ZuneWidgetRail
            widgets={zuneWidgets}
            tileKeys={zuneTileKeys}
            sectorId={sectorId}
            hasConnectedOrb={hasOrbs}
            isEditing={isEditing}
            onRemoveTile={(cardId) => removeCard(rail.id, cardId)}
          />
        ) : (
          <SortableContext
            items={rail.cards.map((card) => card.id)}
            strategy={horizontalListSortingStrategy}
          >
            <CardRail marquee={marquee}>{cards}</CardRail>
          </SortableContext>
        )}
      </div>
    </section>
  );
}

/* ─────────────────────────── curation prompts ───────────────────────── */

function EmptyRailPrompt({
  railId,
  hasOrbs,
  onAdd,
}: {
  railId: string;
  hasOrbs: boolean;
  onAdd: (widgetId: string) => void;
}) {
  const router = useRouter();

  return (
    <div
      data-rail-empty={railId}
      className="border-muted-foreground/25 flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-4 py-10 text-center"
    >
      <LayoutDashboard className="text-muted-foreground size-8" />
      <div>
        <p className="text-sm font-medium">This rail is empty</p>
        <p className="text-muted-foreground mt-1 max-w-sm text-xs">
          {hasOrbs
            ? "Add your first card — drag it anywhere along the rail."
            : "Create an orb to unlock portfolio cards. You can still add cards now; they will fill in once an orb is trading."}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <WidgetPicker onAdd={onAdd} hasOrbs={hasOrbs} />
        {!hasOrbs && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => router.push("/observatory/orbs")}
          >
            Create an orb
          </Button>
        )}
      </div>
    </div>
  );
}

/* ────────────────────────────── the canvas ──────────────────────────── */

export function DashboardCanvas({
  sectorId,
  sectorName,
  sectorKind,
}: {
  sectorId: number | null;
  sectorName?: string;
  sectorKind?: SectorType;
}) {
  const {
    layout,
    isEditing,
    setEditing,
    addRail,
    moveCard,
    seedStarterCards,
    resetLayout,
  } = useSectorDashboard(sectorId);

  /*
   * Ambient read: this only decides which curation prompt to show. A failure
   * here must not put an error card on the dashboard, so it is treated as
   * "no orbs known" — stated, rather than falling out of `data === undefined`.
   */
  const orbsState = useOrbs(sectorId ?? undefined);
  const hasOrbs =
    orbsState.status === "ready" && orbsState.data.length > 0;

  const [activeCard, setActiveCard] = React.useState<CardInstance | null>(null);

  const sensors = useSensors(
    // A small activation distance keeps the remove button clickable: a click
    // is not a drag until the pointer has actually travelled.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const railOf = React.useCallback(
    (cardId: string) =>
      layout.rails.find((rail) => rail.cards.some((c) => c.id === cardId)),
    [layout.rails]
  );

  const totalCards = layout.rails.reduce(
    (sum, rail) => sum + rail.cards.length,
    0
  );

  function handleDragStart(event: DragStartEvent) {
    const id = String(event.active.id);
    const rail = railOf(id);
    setActiveCard(rail?.cards.find((c) => c.id === id) ?? null);
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveCard(null);
    const { active, over } = event;
    if (!over) return;

    const activeId = String(active.id);
    const overId = String(over.id);
    if (activeId === overId) return;

    const from = railOf(activeId);
    if (!from) return;

    // `over` is either another card (drop at its index) or a rail (append).
    const overRail = railOf(overId);
    if (overRail) {
      const toIndex = overRail.cards.findIndex((c) => c.id === overId);
      moveCard(from.id, activeId, overRail.id, toIndex);
      return;
    }

    const target = layout.rails.find((rail) => rail.id === overId);
    if (target) moveCard(from.id, activeId, target.id, target.cards.length);
  }

  return (
    <div className="flex flex-col gap-6 py-4 md:py-6">
      <div className="flex flex-wrap items-center gap-2 px-4 lg:px-6">
        {/*
          The heading names the sector, because this dashboard IS per sector
          now and two sectors can hold very different curations. "Dashboard"
          alone was fine when there was one; with a switcher it is the label
          most likely to leave someone reading paper numbers as if they were
          live. `PAPER`/`LIVE` rides along for the same reason.
        */}
        <h2 className="text-base font-semibold" data-testid="dashboard-heading">
          {sectorName ?? "Dashboard"}
        </h2>
        {sectorKind && (
          <span
            className={cn(
              "rounded-full border px-2 py-0.5 text-[10px] font-medium tracking-wide",
              sectorKind === "live"
                ? "border-green-500/40 bg-green-500/10 text-green-600"
                : "text-muted-foreground"
            )}
            data-testid="dashboard-sector-kind"
          >
            {sectorKind === "live" ? "LIVE" : "PAPER"}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {isEditing && (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => addRail(undefined, "horizontal")}
              >
                <Plus className="size-4" /> Horizontal rail
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => addRail(undefined, "vertical")}
              >
                <LayoutGrid className="size-4" /> Vertical Zune rail
              </Button>
              <Button size="sm" variant="ghost" onClick={resetLayout}>
                <RotateCcw className="size-4" /> Reset
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant={isEditing ? "default" : "outline"}
            onClick={() => setEditing(!isEditing)}
          >
            <Pencil className="size-4" /> {isEditing ? "Done" : "Customize"}
          </Button>
        </div>
      </div>

      {totalCards === 0 && (
        <div className="px-4 lg:px-6">
          <Card className="border-dashed">
            <CardHeader>
              <CardTitle className="text-base">
                Your dashboard is yours to build
              </CardTitle>
              <CardDescription>
                Nothing here yet — on purpose. Add the cards you care about, or
                start from the four performance cards.
              </CardDescription>
            </CardHeader>
            <div className="flex flex-wrap gap-2 px-6">
              <Button size="sm" onClick={seedStarterCards}>
                <Sparkles className="size-4" /> Add starter cards
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEditing(true)}
              >
                <Pencil className="size-4" /> Customize
              </Button>
            </div>
          </Card>
        </div>
      )}

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setActiveCard(null)}
      >
        <div className="flex flex-col gap-6">
          {layout.rails.map((rail) => (
            <RailBlock
              key={rail.id}
              rail={rail}
              sectorId={sectorId}
              isEditing={isEditing}
              hasOrbs={hasOrbs}
            />
          ))}
        </div>

        <DragOverlay>
          {activeCard ? (
            // The overlay is a free-floating copy, so it is outside the rail
            // that would otherwise size it. Give it the same slot.
            <CardRailItem
              size={getWidget(activeCard.widgetId)?.size ?? "sm"}
              className="opacity-90 shadow-lg"
            >
              <WidgetBody widgetId={activeCard.widgetId} sectorId={sectorId} />
            </CardRailItem>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
