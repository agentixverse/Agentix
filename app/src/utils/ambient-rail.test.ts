import { describe, expect, test } from "bun:test";

import {
  applyWheelGesture,
  createAmbientRailState,
  DEFAULT_AMBIENT_RAIL_CONFIG,
  endTouchHold,
  moveTouchGesture,
  startTouchHold,
  stepAmbientRail,
  wrapOffset,
} from "./ambient-rail";

const TRACK_WIDTH = 1000;
const FRAME_MS = 16;

function advanceFrames(
  initial: ReturnType<typeof createAmbientRailState>,
  frames: number,
  startMs: number,
  overrides?: Parameters<typeof stepAmbientRail>[4]
) {
  let state = initial;
  let now = startMs;
  for (let i = 0; i < frames; i++) {
    now += FRAME_MS;
    state = stepAmbientRail(state, FRAME_MS, now, TRACK_WIDTH, overrides);
  }
  return { state, now };
}

describe("ambient-rail velocity & brake engine", () => {
  test("defaults to left-to-right ambient drift (baseVelocity > 0)", () => {
    const state = createAmbientRailState();
    expect(state.currentVelocity).toBe(DEFAULT_AMBIENT_RAIL_CONFIG.baseVelocity);
    expect(state.currentVelocity).toBeGreaterThan(0);

    const next = stepAmbientRail(state, FRAME_MS, FRAME_MS, TRACK_WIDTH);
    // Offset wraps into [-trackWidth, 0), advancing in the positive (left-to-right) direction.
    expect(next.currentVelocity).toBeCloseTo(
      DEFAULT_AMBIENT_RAIL_CONFIG.baseVelocity,
      5
    );
    expect(next.offset).toBeGreaterThan(-TRACK_WIDTH);
    expect(next.offset).toBeLessThan(0);
  });

  test("wrapOffset seamlessly wraps positive and negative offsets into [-trackWidth, 0)", () => {
    expect(wrapOffset(0, 1000)).toBe(-1000);
    expect(wrapOffset(10, 1000)).toBe(-990);
    expect(wrapOffset(-10, 1000)).toBe(-10);
    expect(wrapOffset(-1010, 1000)).toBe(-10);
    expect(wrapOffset(123, 0)).toBe(0);
  });

  test("2-finger flick right (positive) ramps velocity up then smoothly decays back to baseVelocity", () => {
    let state = createAmbientRailState();
    state = applyWheelGesture(state, 40, 100);
    expect(state.currentVelocity).toBeGreaterThan(
      DEFAULT_AMBIENT_RAIL_CONFIG.baseVelocity * 5
    );

    const { state: afterDecay } = advanceFrames(state, 240, 100);
    expect(afterDecay.currentVelocity).toBeCloseTo(
      DEFAULT_AMBIENT_RAIL_CONFIG.baseVelocity,
      1
    );
  });

  test("2-finger flick left (negative) reverses direction then smoothly decays back to left-to-right baseVelocity", () => {
    let state = createAmbientRailState();
    state = applyWheelGesture(state, -40, 100);
    expect(state.currentVelocity).toBeLessThan(-200);

    // Immediately after flick, velocity is still negative (moving right-to-left).
    const early = stepAmbientRail(state, FRAME_MS, 100 + FRAME_MS, TRACK_WIDTH);
    expect(early.currentVelocity).toBeLessThan(0);

    // After release coasting, velocity smoothly returns to positive left-to-right baseVelocity.
    const { state: settled } = advanceFrames(state, 200, 100);
    expect(settled.currentVelocity).toBeCloseTo(
      DEFAULT_AMBIENT_RAIL_CONFIG.baseVelocity,
      1
    );
  });

  test("continuous swiping accumulates velocity smoothly in either direction up to maxVelocity", () => {
    let state = createAmbientRailState();
    let now = 100;
    const velocities: number[] = [];

    for (let i = 0; i < 6; i++) {
      now += FRAME_MS;
      state = applyWheelGesture(state, -25, now);
      state = stepAmbientRail(state, FRAME_MS, now, TRACK_WIDTH);
      velocities.push(state.currentVelocity);
    }

    // Each continuous swipe pushes velocity further negative (higher speed).
    expect(velocities[0]).toBeLessThan(0);
    expect(velocities[3]).toBeLessThan(velocities[0]);
    expect(Math.abs(state.currentVelocity)).toBeLessThanOrEqual(
      DEFAULT_AMBIENT_RAIL_CONFIG.maxVelocity
    );
  });

  test("2-finger drag & hold pause brake lerps velocity to 0 from either direction, then smoothly resumes", () => {
    // Start with a fast negative flick, then hold-brake.
    let state = createAmbientRailState();
    state = applyWheelGesture(state, -50, 100);
    expect(state.currentVelocity).toBeLessThan(-400);

    // User holds fingers still (touch hold).
    state = startTouchHold(state, 120);
    const { state: braked, now: afterBrake } = advanceFrames(state, 45, 120);
    expect(braked.isBraking).toBe(true);
    expect(Math.abs(braked.currentVelocity)).toBeLessThan(1);

    // User lifts fingers -> smoothly ramps back to left-to-right baseVelocity.
    const released = endTouchHold(braked, afterBrake);
    expect(released.isHolding).toBe(false);
    expect(released.isBraking).toBe(false);

    const { state: resumed } = advanceFrames(released, 150, afterBrake);
    expect(resumed.currentVelocity).toBeCloseTo(
      DEFAULT_AMBIENT_RAIL_CONFIG.baseVelocity,
      1
    );
  });

  test("touch drag followed by resting fingers engages hold-brake automatically after holdTimeoutMs", () => {
    let state = createAmbientRailState();
    state = moveTouchGesture(state, 30, 100);
    expect(state.isHolding).toBe(true);
    expect(state.isBraking).toBe(false);
    expect(state.currentVelocity).toBeGreaterThan(200);

    // Fingers stay resting with no more move events past holdTimeoutMs.
    const { state: braked } = advanceFrames(state, 60, 100);
    expect(braked.isBraking).toBe(true);
    expect(Math.abs(braked.currentVelocity)).toBeLessThan(1);
  });

  test("wheel near-zero delta engages brake and releases after idle timeout", () => {
    let state = createAmbientRailState();
    state = applyWheelGesture(state, 0.5, 100);
    expect(state.isBraking).toBe(true);

    // During holdTimeoutMs, velocity brakes toward 0.
    const mid = stepAmbientRail(state, 50, 150, TRACK_WIDTH);
    expect(mid.isBraking).toBe(true);
    expect(mid.currentVelocity).toBeLessThan(state.currentVelocity);

    // Past wheelBrakeHoldMs with no new wheel events, brake releases and resumes baseVelocity.
    const { state: resumed } = advanceFrames(mid, 260, 150);
    expect(resumed.isBraking).toBe(false);
    expect(resumed.currentVelocity).toBeCloseTo(
      DEFAULT_AMBIENT_RAIL_CONFIG.baseVelocity,
      1
    );
  });

  test("prefers-reduced-motion pauses auto-scroll at 0 while still allowing manual gesture scrolling", () => {
    const reduced = { reducedMotion: true };
    let state = createAmbientRailState(reduced);
    expect(state.currentVelocity).toBe(0);

    // Manual flick still moves the rail.
    state = applyWheelGesture(state, 30, 100, reduced);
    expect(state.currentVelocity).toBeGreaterThan(100);

    // On release, decays back to 0 instead of baseVelocity.
    const { state: settled } = advanceFrames(state, 200, 100, reduced);
    expect(settled.currentVelocity).toBe(0);
  });
});
