import * as React from "react";

import type { WidgetSize } from "@/types/dashboard";
import { cn } from "@/utils";
import {
  applyWheelGesture,
  createAmbientRailState,
  endTouchHold,
  moveTouchGesture,
  releaseWheelBrake,
  startTouchHold,
  stepAmbientRail,
  type AmbientRailState,
} from "@/utils/ambient-rail";

/**
 * The card rail — the dashboard's horizontal layout primitive.
 *
 * ALWAYS one dimension. A rail is a horizontal line of cards that scrolls
 * left/right: a long line on desktop, the same line scrolled on mobile.
 * `marquee` swaps static scrolling for left-to-right ambient auto-scroll
 * driven by our `rAF` velocity/brake engine (`ambient-rail.ts`), so users can
 * hijack it with 2-finger flicks (both directions, continuous scrubbing) or
 * drag-and-hold to smoothly brake to a pause and resume on release.
 */

/** Size token → slot width. The single source of truth for card widths. */
export const RAIL_CARD_WIDTH: Record<WidgetSize, string> = {
  sm: "w-60", // 15rem
  md: "w-80", // 20rem
  lg: "w-[28rem]", // 28rem
};

export const RAIL_HEIGHT = "h-56"; // 14rem

export type MarqueeSpeed = "slow" | "normal" | "fast";

/** Base ambient velocity (px/s, left-to-right) per speed setting. */
const MARQUEE_VELOCITY_PX_S: Record<MarqueeSpeed, number> = {
  slow: 22,
  normal: 36,
  fast: 60,
};

export interface CardRailProps {
  children: React.ReactNode;
  /** Ambient auto-scroll with 2-finger gesture hijack. */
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

function AmbientMarqueeRail({
  children,
  speed,
  className,
}: {
  children: React.ReactNode;
  speed: MarqueeSpeed;
  className?: string;
}) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const trackWrapperRef = React.useRef<HTMLDivElement | null>(null);
  const primaryTrackRef = React.useRef<HTMLDivElement | null>(null);

  const baseVelocity = MARQUEE_VELOCITY_PX_S[speed];
  const stateRef = React.useRef<AmbientRailState>(
    createAmbientRailState({ baseVelocity })
  );
  const trackWidthRef = React.useRef<number>(0);
  const reducedMotionRef = React.useRef<boolean>(false);
  const lastTouchXRef = React.useRef<number | null>(null);
  const lastPointerPosRef = React.useRef<{ x: number; y: number } | null>(null);

  React.useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = mq.matches;
    const onChange = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Measure single track width (including trailing gap) for seamless looping
  React.useEffect(() => {
    const track = primaryTrackRef.current;
    if (!track) return;
    const measure = () => {
      // `pr-4` (16px) is included in scrollWidth so track 1 + track 2 butt seamlessly
      trackWidthRef.current = track.getBoundingClientRect().width;
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    return () => ro.disconnect();
  }, [children]);

  // rAF simulation loop — direct transform writes, zero React re-renders
  React.useEffect(() => {
    let rafId = 0;
    let lastFrameMs = performance.now();

    const tick = (nowMs: number) => {
      const dtMs = nowMs - lastFrameMs;
      lastFrameMs = nowMs;

      const next = stepAmbientRail(
        stateRef.current,
        dtMs,
        nowMs,
        trackWidthRef.current,
        {
          baseVelocity,
          reducedMotion: reducedMotionRef.current,
        }
      );
      stateRef.current = next;

      const wrapper = trackWrapperRef.current;
      if (wrapper) {
        wrapper.style.transform = `translate3d(${next.offset.toFixed(2)}px, 0, 0)`;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [baseVelocity]);

  // Non-passive wheel + touch + pointer-release listeners
  React.useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (event: WheelEvent) => {
      // Only hijack horizontal gestures (or shift+wheel); let vertical page scroll pass through
      const dx = event.deltaX;
      const dy = event.deltaY;
      const isHorizontal = Math.abs(dx) >= Math.abs(dy) || event.shiftKey;
      if (!isHorizontal) return;

      const raw = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
      event.preventDefault();
      // Natural trackpad swipe right (dx < 0) accelerates left-to-right (+); swipe left (dx > 0) reverses (-)
      const deltaPx = -raw;
      stateRef.current = applyWheelGesture(
        stateRef.current,
        deltaPx,
        performance.now(),
        { baseVelocity, reducedMotion: reducedMotionRef.current }
      );
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 0) return;
      lastTouchXRef.current = event.touches[0]!.clientX;
      stateRef.current = startTouchHold(stateRef.current, performance.now());
    };

    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length === 0 || lastTouchXRef.current === null) return;
      const x = event.touches[0]!.clientX;
      const deltaPx = x - lastTouchXRef.current;
      lastTouchXRef.current = x;
      stateRef.current = moveTouchGesture(
        stateRef.current,
        deltaPx,
        performance.now(),
        { baseVelocity, reducedMotion: reducedMotionRef.current }
      );
    };

    const onTouchEnd = () => {
      lastTouchXRef.current = null;
      stateRef.current = endTouchHold(stateRef.current, performance.now());
    };

    // On trackpads, moving the cursor (after lifting 2 fingers) or leaving the rail releases the drag-pause brake immediately
    const onPointerMove = (event: PointerEvent) => {
      const prev = lastPointerPosRef.current;
      lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
      if (!prev) return;
      const moved = Math.hypot(event.clientX - prev.x, event.clientY - prev.y);
      if (moved > 4 && stateRef.current.isBraking && !stateRef.current.isHolding) {
        stateRef.current = releaseWheelBrake(stateRef.current, performance.now());
      }
    };

    const onPointerLeave = () => {
      lastPointerPosRef.current = null;
      if (stateRef.current.isBraking && !stateRef.current.isHolding) {
        stateRef.current = releaseWheelBrake(stateRef.current, performance.now());
      }
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    el.addEventListener("pointermove", onPointerMove, { passive: true });
    el.addEventListener("pointerleave", onPointerLeave, { passive: true });

    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [baseVelocity]);

  return (
    <div
      ref={containerRef}
      data-slot="card-rail"
      data-marquee="true"
      className={cn(
        "group/rail relative w-full overflow-hidden touch-pan-y select-none",
        className
      )}
    >
      <div ref={trackWrapperRef} className="flex w-max will-change-transform">
        <div ref={primaryTrackRef} className="flex shrink-0 gap-4 pr-4">
          {children}
        </div>
        <div aria-hidden="true" className="flex shrink-0 gap-4 pr-4">
          {children}
        </div>
      </div>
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
    return (
      <AmbientMarqueeRail speed={speed} className={className}>
        {children}
      </AmbientMarqueeRail>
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
