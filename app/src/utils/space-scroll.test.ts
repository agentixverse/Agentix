import { describe, expect, test } from "bun:test";

import {
  lerpRgb,
  paneFade,
  positionFromProgress,
  type RgbTuple,
  scrollBehaviorFor,
  tintAt,
} from "./space-scroll";

const SLATE: RgbTuple = [100, 116, 139];
const BLUE: RgbTuple = [99, 102, 241];
const GREEN: RgbTuple = [16, 185, 129];

describe("the sector carousel's maths", () => {
  test("lerpRgb interpolates and clamps t to [0, 1]", () => {
    expect(lerpRgb(SLATE, GREEN, 0)).toEqual(SLATE);
    expect(lerpRgb(SLATE, GREEN, 1)).toEqual(GREEN);
    expect(lerpRgb([100, 100, 100], [200, 200, 200], 0.5)).toEqual([
      150, 150, 150,
    ]);
    expect(lerpRgb(SLATE, GREEN, -1)).toEqual(SLATE);
    expect(lerpRgb(SLATE, GREEN, 2)).toEqual(GREEN);
  });

  test("the carousel's progress reads as a position in sectors, and an edge's bounce never as another sector", () => {
    expect(positionFromProgress(0, 3)).toBe(0);
    expect(positionFromProgress(0.5, 3)).toBe(1);
    expect(positionFromProgress(0.75, 3)).toBe(1.5);
    expect(positionFromProgress(1, 3)).toBe(2);
    expect(positionFromProgress(-0.1, 3)).toBe(0); // bouncing past the first
    expect(positionFromProgress(1.1, 3)).toBe(2); // bouncing past the last
    expect(positionFromProgress(0.4, 1)).toBe(0); // a single sector has nowhere to go
  });

  test("the tint is each sector's own at rest, and blends while between two", () => {
    const tints = [SLATE, BLUE, GREEN];
    expect(tintAt(0, tints)).toEqual(SLATE);
    expect(tintAt(1, tints)).toEqual(BLUE);
    expect(tintAt(2, tints)).toEqual(GREEN);
    expect(tintAt(0.5, tints)).toEqual(lerpRgb(SLATE, BLUE, 0.5));
    expect(tintAt(1.25, tints)).toEqual(lerpRgb(BLUE, GREEN, 0.25));
    expect(tintAt(0, [])).toBeNull();
  });

  test("a pane is full in view and fades to 0.65 a pane away", () => {
    expect(paneFade(1, 1)).toBe(1);
    expect(paneFade(1.5, 1)).toBeCloseTo(0.825);
    expect(paneFade(0, 1)).toBeCloseTo(0.65);
    expect(paneFade(0, 2)).toBeCloseTo(0.65);
  });

  test("a picked neighbour slides; a jump further, or reduced motion, lands at once", () => {
    expect(scrollBehaviorFor(0, 1, false)).toBe("smooth");
    expect(scrollBehaviorFor(2, 1, false)).toBe("smooth");
    expect(scrollBehaviorFor(0, 2, false)).toBe("instant");
    expect(scrollBehaviorFor(0, 1, true)).toBe("instant");
  });
});
