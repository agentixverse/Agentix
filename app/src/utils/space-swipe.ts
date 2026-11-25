export type RgbTuple = [number, number, number];

export interface SpaceSwipeState {
  accum: number;
  locked: boolean;
  lockedDir: -1 | 1 | 0;
  minLockedAbsX: number;
  quietSince: number | null;
  lastWheelAt: number;
}

export function createSpaceSwipeState(): SpaceSwipeState {
  return {
    accum: 0,
    locked: false,
    lockedDir: 0,
    minLockedAbsX: Infinity,
    quietSince: null,
    lastWheelAt: 0,
  };
}

export interface WheelResult {
  handled: boolean;
  nextIndex: number | null;
  direction: -1 | 1 | 0;
  dragOffsetPx: number;
  dragProgress: number;
}

export const SCRUB_DISTANCE_PX = 88;
export const COMMIT_PROGRESS = 0.48;
export const EDGE_RUBBER_BAND = 0.22;
export const EDGE_MAX_PROGRESS = 0.42;
const GESTURE_END_GAP_MS = 85;
const QUIET_MS = 65;
const QUIET_DELTA = 2;
const REVERSE_UNLOCK_DELTA = 6;
const GESTURE_GAP_MS = 140;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Linearly interpolate between two RGB color tuples (`t` clamped to `[0, 1]`). */
export function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const k = clamp(t, 0, 1);
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

/**
 * Smooth asymptotic rubber-band resistance when pulling past sector `0` or sector `N - 1`.
 * Keeps edge progress strictly below `COMMIT_PROGRESS` so edges always feel springy and never lock.
 */
export function applyEdgeRubberBand(
  rawOffsetPx: number,
  currentIndex: number,
  sectorCount: number,
): number {
  const pullingPastStart = currentIndex <= 0 && rawOffsetPx < 0;
  const pullingPastEnd = currentIndex >= sectorCount - 1 && rawOffsetPx > 0;
  if (pullingPastStart || pullingPastEnd) {
    return Math.tanh(rawOffsetPx / 120) * (SCRUB_DISTANCE_PX * EDGE_MAX_PROGRESS);
  }
  return rawOffsetPx;
}

/**
 * Pure horizontal trackpad/wheel swipe & scrub state machine for Sector Spaces.
 * - Strictly 1 swipe gesture = at most 1 single sector move (no matter how hard the flick).
 * - Decaying inertia tail stays locked, while a deliberate 2nd swipe (velocity re-acceleration,
 *   `>= 85ms` stream pause, `>= 65ms` quiet settle, or opposite direction) unlocks immediately.
 * - Edges (`0` and `N - 1`) rubber-band asymptotically without locking so they spring cleanly back.
 */
export function feedWheelEvent(
  state: SpaceSwipeState,
  input: { deltaX: number; deltaY: number; now: number },
  sectorCount: number,
  currentIndex: number,
): WheelResult {
  if (sectorCount <= 1) {
    return { handled: false, nextIndex: null, direction: 0, dragOffsetPx: 0, dragProgress: 0 };
  }

  const { deltaX, deltaY, now } = input;
  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);

  // Strictly gesture-bounded lock: swallow decaying inertia, but unlock instantly on a new deliberate swipe.
  if (state.locked) {
    const gap = state.lastWheelAt > 0 ? now - state.lastWheelAt : 0;
    const reversed = state.lockedDir !== 0 && deltaX * state.lockedDir < 0 && absX >= REVERSE_UNLOCK_DELTA;
    const reaccelerated = state.minLockedAbsX <= 14 && absX >= state.minLockedAbsX * 2 + 8;
    if (gap >= GESTURE_END_GAP_MS || reversed || reaccelerated) {
      state.locked = false;
      state.lockedDir = 0;
      state.minLockedAbsX = Infinity;
      state.quietSince = null;
      state.accum = 0;
    } else if (absX < QUIET_DELTA) {
      state.lastWheelAt = now;
      state.minLockedAbsX = Math.min(state.minLockedAbsX, absX);
      if (state.quietSince === null) state.quietSince = now;
      if (now - state.quietSince >= QUIET_MS) {
        state.locked = false;
        state.lockedDir = 0;
        state.minLockedAbsX = Infinity;
        state.quietSince = null;
        state.accum = 0;
      } else {
        return {
          handled: absX > 0 && absX >= absY,
          nextIndex: null,
          direction: 0,
          dragOffsetPx: 0,
          dragProgress: 0,
        };
      }
    } else {
      state.lastWheelAt = now;
      state.minLockedAbsX = Math.min(state.minLockedAbsX, absX);
      state.quietSince = null;
      return {
        handled: absX >= absY,
        nextIndex: null,
        direction: 0,
        dragOffsetPx: 0,
        dragProgress: 0,
      };
    }
  }

  // Require clear horizontal intent
  if (!(absX > absY * 1.4 && absX > 2)) {
    return { handled: false, nextIndex: null, direction: 0, dragOffsetPx: 0, dragProgress: 0 };
  }

  // Reset accumulator if there was a pause between gestures
  if (state.lastWheelAt > 0 && now - state.lastWheelAt > GESTURE_GAP_MS) {
    state.accum = 0;
  }
  state.lastWheelAt = now;
  state.accum += deltaX;

  const pullingPastEdge =
    (currentIndex <= 0 && state.accum < 0) || (currentIndex >= sectorCount - 1 && state.accum > 0);
  const dampedOffset = applyEdgeRubberBand(state.accum, currentIndex, sectorCount);
  const progress = clamp(dampedOffset / SCRUB_DISTANCE_PX, -1, 1);

  if (!pullingPastEdge && Math.abs(progress) >= COMMIT_PROGRESS) {
    const dir: -1 | 1 = progress > 0 ? 1 : -1;
    const clamped = clamp(currentIndex + dir, 0, sectorCount - 1);
    state.accum = 0;
    state.locked = true;
    state.lockedDir = dir;
    state.minLockedAbsX = absX;
    state.quietSince = null;
    if (clamped !== currentIndex) {
      return { handled: true, nextIndex: clamped, direction: dir, dragOffsetPx: 0, dragProgress: 0 };
    }
  }

  return {
    handled: true,
    nextIndex: null,
    direction: 0,
    dragOffsetPx: dampedOffset,
    dragProgress: progress,
  };
}

/** Live touchmove scrub progress (`dx < 0` = swiping left toward next sector = positive progress). */
export function evaluateTouchMove(
  input: { dx: number; dy: number },
  sectorCount: number,
  currentIndex: number,
): { handled: boolean; dragOffsetPx: number; dragProgress: number } {
  if (sectorCount <= 1) return { handled: false, dragOffsetPx: 0, dragProgress: 0 };
  const absX = Math.abs(input.dx);
  const absY = Math.abs(input.dy);
  if (!(absX > absY * 1.35 && absX > 4)) {
    return { handled: false, dragOffsetPx: 0, dragProgress: 0 };
  }
  // Invert dx so swiping finger left (dx < 0) gives positive progress toward next sector
  const rawOffset = -input.dx;
  const damped = applyEdgeRubberBand(rawOffset, currentIndex, sectorCount);
  return {
    handled: true,
    dragOffsetPx: damped,
    dragProgress: clamp(damped / SCRUB_DISTANCE_PX, -1, 1),
  };
}

/**
 * Pure touchscreen horizontal swipe commit evaluator on `touchend`.
 * - Triggers only when `|dx| >= 48` (or `|progress| >= 0.48`) and `|dx| > |dy| * 1.5`.
 */
export function evaluateTouchSwipe(
  input: { dx: number; dy: number },
  sectorCount: number,
  currentIndex: number,
): { nextIndex: number | null; direction: -1 | 1 | 0 } {
  if (sectorCount <= 1) return { nextIndex: null, direction: 0 };
  const absX = Math.abs(input.dx);
  const absY = Math.abs(input.dy);
  if (!(absX >= 48 && absX > absY * 1.5)) {
    return { nextIndex: null, direction: 0 };
  }
  const dir: -1 | 1 = input.dx < 0 ? 1 : -1;
  const clamped = clamp(currentIndex + dir, 0, sectorCount - 1);
  return clamped !== currentIndex ? { nextIndex: clamped, direction: dir } : { nextIndex: null, direction: 0 };
}
