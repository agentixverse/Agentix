/**
 * Pure rAF velocity & brake state machine for the horizontal AmbientRail.
 *
 * Spec: `docs/reference/ui/widgets-and-panes.mdx` ("Rails" -> `ambient`).
 *
 * Design:
 * - Default ambient drift is **left to right** (`baseVelocity > 0`).
 * - 2-finger flick (either direction) injects a velocity impulse that smoothly
 *   decays back to `baseVelocity` on release.
 * - Continuous swiping accumulates/blends impulses smoothly up to `±maxVelocity`.
 * - 2-finger drag & hold pause brake (or resting touch / near-zero active delta)
 *   smoothly lerps `currentVelocity` to `0` from either direction, then smoothly
 *   ramps back to `baseVelocity` once released / idle timeout elapses.
 * - `prefers-reduced-motion` sets the resting target velocity to `0` while still
 *   allowing manual gesture scrolling.
 */

export interface AmbientRailConfig {
  /** Ambient drift speed in px/s. Positive = left to right. */
  readonly baseVelocity: number;
  /** Maximum absolute velocity in px/s. */
  readonly maxVelocity: number;
  /** Exponential lerp rate (1/s) back to target resting velocity when coasting. */
  readonly decayRate: number;
  /** Exponential lerp rate (1/s) toward 0 when braking/holding. */
  readonly brakeRate: number;
  /** Multiplier converting gesture delta (px) into velocity impulse (px/s). */
  readonly gestureGain: number;
  /** Idle timeout (ms) before a touch hold engages brake. */
  readonly holdTimeoutMs: number;
  /** How long (ms) a trackpad 2-finger drag-pause stays braked before auto-resuming if cursor doesn't move. */
  readonly wheelBrakeHoldMs: number;
  /** Active gesture delta threshold (px) at or below which braking engages. */
  readonly brakeDeltaThreshold: number;
  /** When true, resting ambient velocity is 0; manual gestures still scroll. */
  readonly reducedMotion: boolean;
}

export const DEFAULT_AMBIENT_RAIL_CONFIG: AmbientRailConfig = {
  baseVelocity: 36,
  maxVelocity: 2400,
  decayRate: 3.2,
  brakeRate: 16,
  gestureGain: 18,
  holdTimeoutMs: 160,
  wheelBrakeHoldMs: 1200,
  brakeDeltaThreshold: 3.5,
  reducedMotion: false,
};

export interface AmbientRailState {
  /** Current horizontal translation in px, wrapped into `[-trackWidth, 0)`. */
  readonly offset: number;
  /** Current velocity in px/s. Positive = left-to-right, negative = right-to-left. */
  readonly currentVelocity: number;
  /** True while a touch/pointer hold is active. */
  readonly isHolding: boolean;
  /** True while the pause brake is actively pulling velocity toward 0. */
  readonly isBraking: boolean;
  /** Timestamp (ms) of the most recent gesture or hold event. */
  readonly lastGestureAtMs: number;
}

const MAX_DT_MS = 100;
const ZERO_SNAP_EPSILON = 0.05;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function resolveAmbientRailConfig(
  overrides?: Partial<AmbientRailConfig>
): AmbientRailConfig {
  if (!overrides) return DEFAULT_AMBIENT_RAIL_CONFIG;
  return {
    ...DEFAULT_AMBIENT_RAIL_CONFIG,
    ...overrides,
  };
}

/**
 * Create the initial state for an ambient rail.
 * Starts drifting left-to-right at `baseVelocity` (or `0` under reduced motion).
 */
export function createAmbientRailState(
  overrides?: Partial<AmbientRailConfig>
): AmbientRailState {
  const cfg = resolveAmbientRailConfig(overrides);
  return {
    offset: 0,
    currentVelocity: cfg.reducedMotion ? 0 : cfg.baseVelocity,
    isHolding: false,
    isBraking: false,
    lastGestureAtMs: 0,
  };
}

/**
 * Wrap a horizontal offset into `[-trackWidth, 0)` for seamless two-track looping.
 * Returns `0` when `trackWidth <= 0`.
 */
export function wrapOffset(offset: number, trackWidth: number): number {
  if (!Number.isFinite(trackWidth) || trackWidth <= 0) return 0;
  const mod = ((offset % trackWidth) + trackWidth) % trackWidth;
  const wrapped = mod - trackWidth;
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

/**
 * Apply a wheel / trackpad 2-finger gesture delta (in px, positive = left-to-right).
 * - Significant delta injects a velocity impulse (accumulating on continuous swipes).
 * - Near-zero delta (`|deltaPx| <= brakeDeltaThreshold`) engages the drag-pause brake.
 */
export function applyWheelGesture(
  state: AmbientRailState,
  deltaPx: number,
  nowMs: number,
  overrides?: Partial<AmbientRailConfig>
): AmbientRailState {
  const cfg = resolveAmbientRailConfig(overrides);

  if (Math.abs(deltaPx) <= cfg.brakeDeltaThreshold) {
    return {
      ...state,
      isBraking: true,
      lastGestureAtMs: nowMs,
    };
  }

  const impulse = deltaPx * cfg.gestureGain;
  const blended = clamp(
    state.currentVelocity * 0.6 + impulse,
    -cfg.maxVelocity,
    cfg.maxVelocity
  );

  return {
    ...state,
    currentVelocity: blended,
    isBraking: false,
    lastGestureAtMs: nowMs,
  };
}

/**
 * Engage touch/pointer hold (2-finger drag & hold pause brake).
 */
export function startTouchHold(
  state: AmbientRailState,
  nowMs: number
): AmbientRailState {
  return {
    ...state,
    isHolding: true,
    isBraking: true,
    lastGestureAtMs: nowMs,
  };
}

/**
 * Apply a touch drag move delta (in px, positive = left-to-right).
 * If the user pauses while still holding (`|deltaPx| <= brakeDeltaThreshold`),
 * braking engages immediately; otherwise velocity follows the swipe.
 */
export function moveTouchGesture(
  state: AmbientRailState,
  deltaPx: number,
  nowMs: number,
  overrides?: Partial<AmbientRailConfig>
): AmbientRailState {
  const cfg = resolveAmbientRailConfig(overrides);

  if (Math.abs(deltaPx) <= cfg.brakeDeltaThreshold) {
    return {
      ...state,
      isHolding: true,
      isBraking: true,
      lastGestureAtMs: nowMs,
    };
  }

  const impulse = deltaPx * cfg.gestureGain;
  const blended = clamp(
    state.currentVelocity * 0.6 + impulse,
    -cfg.maxVelocity,
    cfg.maxVelocity
  );

  return {
    ...state,
    currentVelocity: blended,
    isHolding: true,
    isBraking: false,
    lastGestureAtMs: nowMs,
  };
}

/**
 * Release touch/pointer hold so the rail smoothly resumes its resting velocity.
 */
export function endTouchHold(
  state: AmbientRailState,
  nowMs: number
): AmbientRailState {
  return {
    ...state,
    isHolding: false,
    isBraking: false,
    lastGestureAtMs: nowMs,
  };
}

/**
 * Release a trackpad wheel drag-pause brake immediately (e.g. when the user
 * lifts their fingers and moves the pointer or leaves the rail).
 */
export function releaseWheelBrake(
  state: AmbientRailState,
  nowMs: number
): AmbientRailState {
  if (!state.isBraking || state.isHolding) return state;
  return {
    ...state,
    isBraking: false,
    lastGestureAtMs: nowMs,
  };
}

/**
 * Advance the ambient rail simulation by one rAF frame (`dtMs`).
 */
export function stepAmbientRail(
  state: AmbientRailState,
  dtMs: number,
  nowMs: number,
  trackWidth: number,
  overrides?: Partial<AmbientRailConfig>
): AmbientRailState {
  const cfg = resolveAmbientRailConfig(overrides);
  const clampedDtMs = clamp(Number.isFinite(dtMs) ? dtMs : 0, 0, MAX_DT_MS);
  const dt = clampedDtMs / 1000;

  let isBraking = state.isBraking;
  const elapsedSinceGesture = nowMs - state.lastGestureAtMs;
  const wheelReleaseMs =
    overrides?.wheelBrakeHoldMs ??
    (overrides?.holdTimeoutMs !== undefined ? overrides.holdTimeoutMs : cfg.wheelBrakeHoldMs);

  if (state.isHolding) {
    // While fingers are resting on the surface with no recent movement, engage brake.
    if (elapsedSinceGesture >= cfg.holdTimeoutMs) {
      isBraking = true;
    }
  } else if (isBraking && elapsedSinceGesture >= wheelReleaseMs) {
    // Wheel drag-pause brake releases once the hold timeout elapses.
    isBraking = false;
  }

  const restingVelocity = cfg.reducedMotion ? 0 : cfg.baseVelocity;
  const targetVelocity = isBraking ? 0 : restingVelocity;
  const rate = isBraking ? cfg.brakeRate : cfg.decayRate;

  const alpha = 1 - Math.exp(-rate * dt);
  let nextVelocity =
    state.currentVelocity + (targetVelocity - state.currentVelocity) * alpha;

  if (targetVelocity === 0 && Math.abs(nextVelocity) < ZERO_SNAP_EPSILON) {
    nextVelocity = 0;
  }

  const nextOffset = wrapOffset(state.offset + nextVelocity * dt, trackWidth);

  return {
    ...state,
    offset: nextOffset,
    currentVelocity: nextVelocity,
    isBraking,
  };
}
