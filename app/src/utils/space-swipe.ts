export interface SpaceSwipeState {
  accum: number;
  lockedUntil: number;
  quietSince: number | null;
  lastWheelAt: number;
}

export function createSpaceSwipeState(): SpaceSwipeState {
  return {
    accum: 0,
    lockedUntil: 0,
    quietSince: null,
    lastWheelAt: 0,
  };
}

export interface WheelResult {
  handled: boolean;
  nextIndex: number | null;
  direction: -1 | 1 | 0;
}

const WHEEL_THRESHOLD = 48;
const LOCK_MS = 420;
const QUIET_MS = 120;
const QUIET_DELTA = 3;
const GESTURE_GAP_MS = 160;

/**
 * Pure horizontal trackpad/wheel swipe state machine for Sector Spaces.
 * - Engages only when horizontal intent is clear (`|dx| > |dy| * 1.4` and `|dx| > 2`).
 * - Switches once when accumulated `|deltaX| >= 48`, clamped to `[0, sectorCount - 1]`.
 * - Locks out inertia tail until `420ms` elapses OR `|deltaX| < 3` is sustained for `120ms`.
 */
export function feedWheelEvent(
  state: SpaceSwipeState,
  input: { deltaX: number; deltaY: number; now: number },
  sectorCount: number,
  currentIndex: number,
): WheelResult {
  if (sectorCount <= 1) {
    return { handled: false, nextIndex: null, direction: 0 };
  }

  const { deltaX, deltaY, now } = input;
  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);

  // If currently locked from a previous switch, check unlock conditions
  if (state.lockedUntil > 0) {
    if (now >= state.lockedUntil) {
      state.lockedUntil = 0;
      state.quietSince = null;
      state.accum = 0;
    } else if (absX < QUIET_DELTA) {
      if (state.quietSince === null) state.quietSince = now;
      if (now - state.quietSince >= QUIET_MS) {
        state.lockedUntil = 0;
        state.quietSince = null;
        state.accum = 0;
      } else {
        // Still settling — swallow horizontal tail if horizontal
        return { handled: absX > absY * 1.4 && absX > 0, nextIndex: null, direction: 0 };
      }
    } else {
      state.quietSince = null;
      return { handled: absX > absY * 1.4, nextIndex: null, direction: 0 };
    }
  }

  // Require clear horizontal intent
  if (!(absX > absY * 1.4 && absX > 2)) {
    return { handled: false, nextIndex: null, direction: 0 };
  }

  // Reset accumulator if there was a pause between gestures
  if (state.lastWheelAt > 0 && now - state.lastWheelAt > GESTURE_GAP_MS) {
    state.accum = 0;
  }
  state.lastWheelAt = now;
  state.accum += deltaX;

  if (Math.abs(state.accum) >= WHEEL_THRESHOLD) {
    const dir: -1 | 1 = state.accum > 0 ? 1 : -1;
    const clamped = Math.max(0, Math.min(sectorCount - 1, currentIndex + dir));
    state.accum = 0;
    state.lockedUntil = now + LOCK_MS;
    state.quietSince = null;
    if (clamped !== currentIndex) {
      return { handled: true, nextIndex: clamped, direction: dir };
    }
    return { handled: true, nextIndex: null, direction: 0 };
  }

  return { handled: true, nextIndex: null, direction: 0 };
}

/**
 * Pure touchscreen horizontal swipe evaluator.
 * - Triggers only when `|dx| >= 48` and `|dx| > |dy| * 1.5`.
 * - Finger swiping left (`dx < 0`) advances to next sector (`+1`); swiping right (`dx > 0`) goes to previous (`-1`).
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
  const clamped = Math.max(0, Math.min(sectorCount - 1, currentIndex + dir));
  return clamped !== currentIndex ? { nextIndex: clamped, direction: dir } : { nextIndex: null, direction: 0 };
}
