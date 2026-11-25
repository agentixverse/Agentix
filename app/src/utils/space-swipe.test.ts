import { describe, expect, test } from "bun:test";
import { createSpaceSwipeState, evaluateTouchSwipe, feedWheelEvent } from "./space-swipe";

describe("space-swipe state machine", () => {
  test("ignores vertical and diagonal wheel scrolling", () => {
    const state = createSpaceSwipeState();
    const vert = feedWheelEvent(state, { deltaX: 0, deltaY: 60, now: 1000 }, 3, 0);
    expect(vert).toEqual({ handled: false, nextIndex: null, direction: 0 });

    const diag = feedWheelEvent(state, { deltaX: 40, deltaY: 35, now: 1020 }, 3, 0);
    expect(diag).toEqual({ handled: false, nextIndex: null, direction: 0 });
  });

  test("single horizontal flick switches once and ignores inertia momentum tail", () => {
    const state = createSpaceSwipeState();
    // Build up to threshold (48)
    const r1 = feedWheelEvent(state, { deltaX: 25, deltaY: 2, now: 1000 }, 3, 0);
    expect(r1).toEqual({ handled: true, nextIndex: null, direction: 0 });

    const r2 = feedWheelEvent(state, { deltaX: 30, deltaY: 1, now: 1016 }, 3, 0);
    expect(r2).toEqual({ handled: true, nextIndex: 1, direction: 1 });

    // Momentum tail arrives immediately after switch — must NOT jump to sector 2!
    const tail1 = feedWheelEvent(state, { deltaX: 60, deltaY: 0, now: 1040 }, 3, 1);
    expect(tail1).toEqual({ handled: true, nextIndex: null, direction: 0 });

    const tail2 = feedWheelEvent(state, { deltaX: 40, deltaY: 0, now: 1200 }, 3, 1);
    expect(tail2).toEqual({ handled: true, nextIndex: null, direction: 0 });

    // After 420ms lock expires, a new deliberate swipe switches cleanly
    const next = feedWheelEvent(state, { deltaX: 55, deltaY: 0, now: 1450 }, 3, 1);
    expect(next).toEqual({ handled: true, nextIndex: 2, direction: 1 });
  });

  test("unlocks early when wheel events settle below 3px for 120ms", () => {
    const state = createSpaceSwipeState();
    const r1 = feedWheelEvent(state, { deltaX: 55, deltaY: 0, now: 1000 }, 3, 0);
    expect(r1.nextIndex).toBe(1);

    // Quiet events at 1050 and 1180 (130ms of quiet < 3px)
    feedWheelEvent(state, { deltaX: 1, deltaY: 0, now: 1050 }, 3, 1);
    feedWheelEvent(state, { deltaX: 0.5, deltaY: 0, now: 1180 }, 3, 1);

    // Now unlocked before 420ms!
    const r2 = feedWheelEvent(state, { deltaX: 55, deltaY: 0, now: 1200 }, 3, 1);
    expect(r2.nextIndex).toBe(2);
  });

  test("clamps at bounds 0 and N-1 without wrapping", () => {
    const sLeft = createSpaceSwipeState();
    const atZero = feedWheelEvent(sLeft, { deltaX: -60, deltaY: 0, now: 1000 }, 3, 0);
    expect(atZero).toEqual({ handled: true, nextIndex: null, direction: 0 });

    const sRight = createSpaceSwipeState();
    const atEnd = feedWheelEvent(sRight, { deltaX: 60, deltaY: 0, now: 1000 }, 3, 2);
    expect(atEnd).toEqual({ handled: true, nextIndex: null, direction: 0 });
  });

  test("touch swipe triggers only on clear horizontal gesture and clamps at bounds", () => {
    expect(evaluateTouchSwipe({ dx: -60, dy: 10 }, 3, 0)).toEqual({ nextIndex: 1, direction: 1 });
    expect(evaluateTouchSwipe({ dx: 60, dy: 10 }, 3, 1)).toEqual({ nextIndex: 0, direction: -1 });
    expect(evaluateTouchSwipe({ dx: 60, dy: 50 }, 3, 1)).toEqual({ nextIndex: null, direction: 0 });
    expect(evaluateTouchSwipe({ dx: -30, dy: 0 }, 3, 0)).toEqual({ nextIndex: null, direction: 0 });
    expect(evaluateTouchSwipe({ dx: 60, dy: 0 }, 3, 0)).toEqual({ nextIndex: null, direction: 0 });
  });
});
