// 9.4b part 2: a tie inside one bar, settled from smaller bars.
// The pure helpers engines use when a stop and a take profit could both fire in one bar:
// which price was touched first inside the bar (from smaller bars of the same coin), and,
// with none, which loses more ("it fills the one that loses more", strategies.mdx).
import { describe, expect, test } from "bun:test";
import { firstTouched, losesMore } from "../src/threads/kit/fill.js";

// A tie bar of 5 minutes: stop at 95 (the low level), take profit at 108 (the high level).
// Smaller 1-minute bars over [0, 300s): which one touches a level first decides.
const SUB = [
  [0, 100, 105, 98, 101, 1], // neither level (h<108, l>95)
  [60, 101, 110, 97, 108, 1], // high touched first here (h 110 >= 108)
  [120, 108, 109, 91, 95, 1], // low touched afterwards (l 91 <= 95)
  [180, 95, 111, 96, 110, 1], // high again (no low)
  [240, 110, 111, 109, 110, 1], // neither
] as any;

describe("firstTouched", () => {
  test("the high level is touched first, in the 1m bar that reaches it", () => {
    expect(firstTouched(SUB, "95", "108")).toBe("high");
  });

  test("when the low level comes first it's the low, not the high", () => {
    const earlier = [
      [0, 100, 105, 94, 98, 1], // low touched immediately (l 94 <= 95)
      [60, 98, 110, 97, 108, 1], // high afterwards
    ] as any;
    expect(firstTouched(earlier, "95", "108")).toBe("low");
  });

  test("when one smaller bar contains both levels it can't say: null", () => {
    const straddle = [
      [0, 100, 120, 90, 100, 1], // both levels inside one 1m bar
    ] as any;
    expect(firstTouched(straddle, "95", "110")).toBeNull();
  });

  test("when no smaller bar touches either level it's null (the guess rule)", () => {
    const none = [
      [0, 100, 102, 98, 101, 1], // neither level (h<108, l>95)
    ] as any;
    expect(firstTouched(none, "95", "108")).toBeNull();
  });

  test("no smaller bars at all: null", () => {
    expect(firstTouched([], "95", "108")).toBeNull();
  });
});

// With no smaller bars, "the one that loses more": between two exit levels of one trade the
// loser tantamount to a worse price vs the trade's entry. A long trade's exits are sells; the
// lower one loses more. A short's are buys; the higher loses more.
describe("losesMore", () => {
  test("a sell-exit pair: the lower price loses more", () => {
    expect(losesMore("95", "108", "sell")).toBe("a");
    expect(losesMore("108", "95", "sell")).toBe("b");
  });

  test("a buy-exit pair: the higher price loses more", () => {
    expect(losesMore("105", "98", "buy")).toBe("a");
    expect(losesMore("98", "105", "buy")).toBe("b");
  });
});
