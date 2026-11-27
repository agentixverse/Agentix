import * as React from "react";
import type { EmblaCarouselType, EmblaOptionsType } from "embla-carousel";
import useEmblaCarousel from "embla-carousel-react";
import { WheelGesturesPlugin } from "embla-carousel-wheel-gestures";

import { cn } from "@/utils";
import {
  paneFade,
  positionFromProgress,
  type RgbTuple,
  scrollBehaviorFor,
  tintAt,
} from "@/utils/space-scroll";

/**
 * Swipes come from the trackpad (the wheel-gestures plugin, whose synthetic events are untrusted) and from touch.
 * A real mouse drag is left alone, so clicking a mission and selecting text in a pane work as they always have.
 */
const watchDrag: EmblaOptionsType["watchDrag"] = (_, evt) =>
  evt.type.startsWith("touch") || !evt.isTrusted;

/**
 * One swipe is one sector, whatever the input: `skipSnaps: false` lets a flick reach only the next snap, and the
 * plugin ends a trackpad swipe the moment its momentum starts (it knows the gesture's phases through the
 * `wheel-gestures` library), so momentum never carries into a second sector. It also keeps a sideways swipe on
 * the carousel from going Back or Forward. Embla gives the edges their resistance and bounce.
 */
const OPTIONS = {
  align: "start",
  skipSnaps: false,
  watchDrag,
} satisfies EmblaOptionsType;
const PLUGINS = [WheelGesturesPlugin({ forceWheelAxis: "x" })];

/**
 * The sector tint lives in `--space-rgb` on the root; the carousel paints it from the scroll position. While a
 * swipe runs, `--space-tint-transition: none` lets the blend follow the fingers; a picked jump keeps its fade.
 */
function paintTint(rgb: RgbTuple | null): void {
  if (rgb)
    document.documentElement.style.setProperty("--space-rgb", rgb.join(", "));
}

/**
 * How far a pane may be pulled past the first or last sector. Embla allows up to half the pane and springs it
 * back from there, which feels rubbery; a short, firm give says "the end" without the bounce.
 */
const EDGE_PULL_PX = 24;

/** Keep the motion within the edge pull: its position, every frame it renders from, and where it is heading. */
function capEdgePull(api: EmblaCarouselType): void {
  const { limit, location, offsetLocation, previousLocation, target } =
    api.internalEngine();
  const furthest = limit.min - EDGE_PULL_PX; // past the last sector (positions run negative)
  const nearest = limit.max + EDGE_PULL_PX; // past the first
  for (const v of [location, offsetLocation, previousLocation, target]) {
    const x = v.get();
    if (x < furthest) v.set(furthest);
    else if (x > nearest) v.set(nearest);
  }
}

/** Where the motion is, in sectors. */
function positionIn(api: EmblaCarouselType): number {
  return positionFromProgress(
    api.scrollProgress(),
    api.scrollSnapList().length,
  );
}

export interface SpaceCarouselProps<T extends { id: number }> {
  /** Every sector, however many. */
  items: readonly T[];
  activeIndex: number;
  /** Each item's tint, in order: blended live while a swipe is between two. */
  tints: readonly RgbTuple[];
  /** A swipe came to rest on the item at `index`. */
  onSettle: (index: number) => void;
  /**
   * The item nearest in view changed: called the moment a swipe crosses halfway, well before it settles, so a
   * title or an indicator can keep pace with the pane. Once per change, never per frame.
   */
  onView?: (index: number) => void;
  renderPane: (item: T, index: number) => React.ReactNode;
  reducedMotion?: boolean;
  /** The viewport: give it a bounded height for its panes to scroll in. */
  className?: string;
  paneClassName?: string;
}

/**
 * The sectors side by side, swiped one at a time (Embla Carousel). This component only reads the motion: it paints
 * the tint and each pane's fade every frame, without React state, reports the sector in view as it changes and
 * where a swipe came to rest, and moves to a sector picked from outside (a dot, a new sector).
 */
export function SpaceCarousel<T extends { id: number }>({
  items,
  activeIndex,
  tints,
  onSettle,
  onView,
  renderPane,
  reducedMotion = false,
  className,
  paneClassName,
}: SpaceCarouselProps<T>) {
  // The starting sector is read once; later changes go through `scrollTo`, never a re-initialisation.
  const [options] = React.useState(() => ({
    ...OPTIONS,
    startIndex: activeIndex,
  }));
  const [viewportRef, embla] = useEmblaCarousel(options, PLUGINS);
  // What the event handlers read, so a render never re-binds them mid-swipe.
  const latest = React.useRef({
    activeIndex,
    tints,
    onSettle,
    onView,
    reducedMotion,
  });
  latest.current = { activeIndex, tints, onSettle, onView, reducedMotion };
  // Set while a picked sector slides in, so its tint fades instead of following the motion.
  const picking = React.useRef(false);

  React.useEffect(() => {
    if (!embla) return;
    const root = document.documentElement;
    let viewed = embla.selectedScrollSnap();
    const paint = (api: EmblaCarouselType) => {
      const position = positionIn(api);
      const { tints, reducedMotion, onView } = latest.current;
      paintTint(tintAt(position, tints));
      const nearest = Math.round(position);
      if (nearest !== viewed) {
        viewed = nearest;
        onView?.(nearest);
      }
      api.slideNodes().forEach((node, i) => {
        node.style.opacity = reducedMotion ? "" : String(paneFade(position, i));
      });
    };
    const onScroll = (api: EmblaCarouselType) => {
      capEdgePull(api);
      if (!picking.current)
        root.style.setProperty("--space-tint-transition", "none");
      paint(api);
    };
    const clearStalePreventClick = (api: EmblaCarouselType) => {
      // WheelGesturesPlugin drives Embla with synthetic mousedown/mousemove/mouseup
      // events without a follow-up click, leaving Embla's internal `preventClick`
      // latched `true`. Because `watchDrag` ignores trusted mouse events, the next
      // real click on a button/link inside the pane would be swallowed (requiring
      // a double click). Dispatching a non-bubbling click directly on `rootNode`
      // resets Embla's capture-phase guard without reaching any child controls.
      api.rootNode().dispatchEvent(
        new MouseEvent("click", { bubbles: false, cancelable: true }),
      );
    };
    const onPointerUp = (api: EmblaCarouselType) => {
      clearStalePreventClick(api);
    };
    const onSettled = (api: EmblaCarouselType) => {
      picking.current = false;
      root.style.removeProperty("--space-tint-transition");
      paint(api);
      clearStalePreventClick(api);
      const index = api.selectedScrollSnap();
      if (index !== latest.current.activeIndex) latest.current.onSettle(index);
    };
    // Re-initialised (the sectors loaded, one added or removed): make sure it rests on the active sector.
    const onReInit = (api: EmblaCarouselType) => {
      const { activeIndex } = latest.current;
      if (api.selectedScrollSnap() !== activeIndex)
        api.scrollTo(activeIndex, true);
      paint(api);
    };
    embla
      .on("scroll", onScroll)
      .on("pointerUp", onPointerUp)
      .on("settle", onSettled)
      .on("reInit", onReInit);
    onReInit(embla);
    return () => {
      embla
        .off("scroll", onScroll)
        .off("pointerUp", onPointerUp)
        .off("settle", onSettled)
        .off("reInit", onReInit);
    };
  }, [embla]);

  // A sector picked from outside: a neighbour slides there, a jump further (or reduced motion) lands at once.
  React.useEffect(() => {
    if (!embla) return;
    const from = embla.selectedScrollSnap();
    if (from === activeIndex) return;
    const jump =
      scrollBehaviorFor(from, activeIndex, reducedMotion) === "instant";
    picking.current = !jump;
    embla.scrollTo(activeIndex, jump);
  }, [embla, activeIndex, reducedMotion]);

  // A tint changed (customised, or a sector added): repaint where the motion is.
  React.useEffect(() => {
    if (embla) paintTint(tintAt(positionIn(embla), tints));
  }, [embla, tints]);

  return (
    <div
      ref={viewportRef}
      className={cn("overflow-hidden overscroll-x-contain", className)}
    >
      {/* `touch-pan-y`: a finger's vertical scroll stays the pane's; its sideways swipe is Embla's. */}
      <div className="flex h-full touch-pan-y touch-pinch-zoom">
        {items.map((item, index) => {
          const active = index === activeIndex;
          return (
            <div
              key={item.id}
              aria-hidden={!active}
              inert={!active}
              className={cn(
                "min-w-0 shrink-0 grow-0 basis-full",
                paneClassName,
              )}
            >
              {renderPane(item, index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
