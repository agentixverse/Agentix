import * as React from "react";

import type { WidgetSize } from "@/types/dashboard";
import { cn } from "@/utils";

/**
 * The card rail — the dashboard's one layout primitive.
 *
 * ALWAYS one dimension. A rail is a horizontal line of cards that scrolls
 * left/right: a long line on desktop, the same line scrolled on mobile. There
 * is no wrapping and no second axis, at any viewport. `marquee` swaps manual
 * scrolling for ambient auto-scroll.
 *
 * ── The size contract ────────────────────────────────────────────────────
 * `RAIL_CARD_WIDTH` is the ONLY place a size token becomes pixels. A widget
 * declares `size: "sm" | "md" | "lg"` and the rail sets the slot width; the
 * card is handed `h-full w-full` and fills whatever it is given. This is why
 * any card fits any rail — the card never expresses a width, so it cannot
 * express a wrong one.
 *
 * ── Why marquee and editing are mutually exclusive ───────────────────────
 * Auto-scrolling content under a pointer that is trying to drag it is a
 * collision with no good handler: you either fight the animation or freeze it
 * mid-drag and desync the track. So the case is deleted rather than handled —
 * `marquee` renders a `pointer-events-none` track and the dashboard forces
 * `marquee={false}` while editing. There is no state in which a card is both
 * drifting and draggable.
 *
 * ── Why the duplicate track is React-rendered ────────────────────────────
 * Seamless marquee needs the content twice. The obvious way — and the way the
 * since-deleted `atoms/marquee.tsx` did it — is `cloneNode(true)`, which
 * produces DOM copies React neither owns nor updates: dead clones that drift
 * out of sync with state on the very first re-render. Here the second track is
 * rendered from the same `children`, so both copies are the same React tree
 * and cannot desync. It is `aria-hidden` so screen readers see it once.
 */

/** Size token → slot width. The single source of truth for card widths. */
export const RAIL_CARD_WIDTH: Record<WidgetSize, string> = {
  sm: "w-60", // 15rem
  md: "w-80", // 20rem
  lg: "w-[28rem]", // 28rem
};

/**
 * A rail has ONE height, for every card on it.
 *
 * Left to `align-items: stretch`, the tallest resident sets the row height and
 * every other card grows to match — drop one chart on a rail of metric cards
 * and the metric cards become 500px of mostly whitespace. Sizing is the rail's
 * job in both axes, so the height is fixed here and cards clip rather than
 * push. Size tokens vary the width only; that is the whole degree of freedom.
 */
export const RAIL_HEIGHT = "h-56"; // 14rem

export type MarqueeSpeed = "slow" | "normal" | "fast";

/** Seconds for one full track pass. Applied as an inline animation-duration. */
const MARQUEE_DURATION_S: Record<MarqueeSpeed, number> = {
  slow: 80,
  normal: 45,
  fast: 25,
};

export interface CardRailProps {
  children: React.ReactNode;
  /** Ambient auto-scroll. Implies non-interactive (see above). */
  marquee?: boolean;
  speed?: MarqueeSpeed;
  /** Ref to the scroll viewport, so callers can drive scroll buttons. */
  viewportRef?: React.Ref<HTMLDivElement>;
  className?: string;
}

/**
 * A single slot in a rail. Owns the width; the child owns nothing but content.
 */
export function CardRailItem({
  size,
  className,
  children,
  ...rest
}: React.ComponentProps<"div"> & { size: WidgetSize }) {
  return (
    <div
      data-slot="card-rail-item"
      className={cn(
        "shrink-0 snap-start overflow-hidden",
        RAIL_CARD_WIDTH[size],
        RAIL_HEIGHT,
        className
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

export function CardRail({
  children,
  marquee = false,
  speed = "normal",
  viewportRef,
  className,
}: CardRailProps) {
  if (marquee) {
    const duration = `${MARQUEE_DURATION_S[speed]}s`;
    // Two React-rendered tracks, each translating 0 → -100% of its own width.
    // Track 1 exits left exactly as track 2 arrives, so the loop is seamless.
    return (
      <div
        data-slot="card-rail"
        data-marquee="true"
        className={cn(
          "group/rail relative flex w-full gap-4 overflow-hidden",
          // Ambient display only — nothing in here is clickable or draggable.
          "pointer-events-none",
          className
        )}
      >
        {[0, 1].map((track) => (
          <div
            key={track}
            aria-hidden={track === 1 || undefined}
            className={cn(
              "flex shrink-0 gap-4",
              "animate-marquee motion-reduce:animate-none"
            )}
            style={{ animationDuration: duration }}
          >
            {children}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      ref={viewportRef}
      data-slot="card-rail"
      data-marquee="false"
      className={cn(
        // One dimension: scroll x, never wrap, never grow a second row.
        "hide-scrollbar flex w-full snap-x snap-mandatory gap-4 overflow-x-auto overflow-y-hidden pb-1",
        className
      )}
    >
      {children}
    </div>
  );
}
