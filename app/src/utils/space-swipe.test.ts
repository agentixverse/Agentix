import { describe, expect, test } from "bun:test";
import {
  EDGE_RUBBER_BAND,
  applyEdgeRubberBand,
  createSpaceSwipeState,
  evaluateTouchMove,
  evaluateTouchSwipe,
  feedWheelEvent,
  lerpRgb,
} from "./space-swipe";

describe("space-swipe state machine & color lerp", () => {
  test("lerpRgb interpolates RGB tuples cleanly and clamps t to [0, 1]", () => {
    expect(lerpRgb([100, 116, 139], [16, 185, 129], 0)).toEqual([100, 116, 139]);
    expect(lerpRgb([100, 116, 139], [16, 185, 129], 1)).toEqual([16, 185, 129]);
    expect(lerpRgb([100, 100, 100], [200, 200, 200], 0.5)).toEqual([150, 150, 150]);
    expect(lerpRgb([10, 20, 30], [110, 120, 130], -0.5)).toEqual([10, 20, 30]);
    expect(lerpRgb([10, 20, 30], [110, 120, 130], 2)).toEqual([110, 120, 130]);
  });

  test("applyEdgeRubberBand damps pulls past sector 0 or N-1 by 0.22x", () => {
    expect(applyEdgeRubberBand(-50, 0, 3)).toBeCloseTo(-50 * EDGE_RUBBER_BAND);
    expect(applyEdgeRubberBand(50, 0, 3)).toBe(50);
    expect(applyEdgeRubberBand(50, 2, 3)).toBeCloseTo(50 * EDGE_RUBBER_BAND);
    expect(applyEdgeRubberBand(-50, 2, 3)).toBe(-50);
  });

  test("ignores vertical and diagonal wheel scrolling", () => {
    const state = createSpaceSwipeState();
    const vert = feedWheelEvent(state, { deltaX: 0, deltaY: 60, now: 1000 }, 3, 0);
    expect(vert.handled).toBe(false);
    expect(vert.dragProgress).toBe(0);

    const diag = feedWheelEvent(state, { deltaX: 40, deltaY: 35, now: 1020 }, 3, 0);
    expect(diag.handled).toBe(false);
    expect(diag.dragProgress).toBe(0);
  });

  test("reports live scrub dragProgress, commits at >= 0.48, and ignores inertia tail", () => {
    const state = createSpaceSwipeState();
    // Partial scrub: 22 / 88 = 0.25 (< 0.48)
    const r1 = feedWheelEvent(state, { deltaX: 22, deltaY: 1, now: 1000 }, 3, 0);
    expect(r1.handled).toBe(true);
    expect(r1.nextIndex).toBeNull();
    expect(r1.dragProgress).toBeCloseTo(0.25);

    // Crosses 0.48 threshold (22 + 24 = 46 -> 46/88 = 0.522)
    const r2 = feedWheelEvent(state, { deltaX: 24, deltaY: 1, now: 1016 }, 3, 0);
    expect(r2.handled).toBe(true);
    expect(r2.nextIndex).toBe(1);
    expect(r2.direction).toBe(1);

    // Continuous 1200ms hard-flick momentum tail must NEVER jump to sector 2 (1 swipe = 1 sector)
    for (let t = 1040; t <= 2200; t += 40) {
      const tail = feedWheelEvent(state, { deltaX: 35, deltaY: 0, now: t }, 3, 1);
      expect(tail.nextIndex).toBeNull();
      expect(tail.dragProgress).toBe(0);
    }

    // After a real gesture pause (>= 180ms with no wheel events), next deliberate swipe commits cleanly
    const next = feedWheelEvent(state, { deltaX: 55, deltaY: 0, now: 2450 }, 3, 1);
    expect(next.nextIndex).toBe(2);
  });

  test("unlocks early when wheel events settle below 2px for 120ms or direction reverses", () => {
    const state = createSpaceSwipeState();
    expect(feedWheelEvent(state, { deltaX: 55, deltaY: 0, now: 1000 }, 3, 0).nextIndex).toBe(1);

    feedWheelEvent(state, { deltaX: 1, deltaY: 0, now: 1050 }, 3, 1);
    feedWheelEvent(state, { deltaX: 0.5, deltaY: 0, now: 1180 }, 3, 1);

    expect(feedWheelEvent(state, { deltaX: 55, deltaY: 0, now: 1200 }, 3, 1).nextIndex).toBe(2);

    // Deliberate opposite-direction swipe unlocks immediately
    expect(feedWheelEvent(state, { deltaX: -55, deltaY: 0, now: 1240 }, 3, 2).nextIndex).toBe(1);
  });

  test("clamps at bounds 0 and N-1 with rubber-band resistance", () => {
    const sLeft = createSpaceSwipeState();
    const atZero = feedWheelEvent(sLeft, { deltaX: -60, deltaY: 0, now: 1000 }, 3, 0);
    expect(atZero.nextIndex).toBeNull();
    expect(atZero.dragProgress).toBeCloseTo((-60 * EDGE_RUBBER_BAND) / 88);

    const sRight = createSpaceSwipeState();
    const atEnd = feedWheelEvent(sRight, { deltaX: 60, deltaY: 0, now: 1000 }, 3, 2);
    expect(atEnd.nextIndex).toBeNull();
    expect(atEnd.dragProgress).toBeCloseTo((60 * EDGE_RUBBER_BAND) / 88);
  });

  test("touch move scrubs live and touch end commits only on clear horizontal gesture", () => {
    const move = evaluateTouchMove({ dx: -44, dy: 4 }, 3, 0);
    expect(move.handled).toBe(true);
    expect(move.dragProgress).toBeCloseTo(0.5);

    expect(evaluateTouchSwipe({ dx: -60, dy: 10 }, 3, 0)).toEqual({ nextIndex: 1, direction: 1 });
    expect(evaluateTouchSwipe({ dx: 60, dy: 10 }, 3, 1)).toEqual({ nextIndex: 0, direction: -1 });
    expect(evaluateTouchSwipe({ dx: 60, dy: 50 }, 3, 1)).toEqual({ nextIndex: null, direction: 0 });
    expect(evaluateTouchSwipe({ dx: -30, dy: 0 }, 3, 0)).toEqual({ nextIndex: null, direction: 0 });
  });
});
