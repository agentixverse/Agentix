// The kill screen's functions (9.3 C3): recorded responses only, no host boot,
// no DOM. A `pressed` kill shows a lift button; a `threshold_reduce` kill
// doesn't, and names the condition; one press sends one id; `flatten` is a
// different button — and, until the manager lifts the STOP, not wired.
import { describe, expect, test } from "bun:test";
import { PRESSES, canLift, conditionLine, confirmedPress, liftBody, pressBody } from "../../src/controls/kills";

// Recorded shapes of GET /sectors/:id/kills after Q2 (check against the
// host: standingKills now carries `lifter` from the registry).
const PRESSED = {
  id: "pressed:sector-1:u-1",
  reason: "pressed",
  scope: { kind: "sector", id: 1 },
  level: "reduce",
  why: "pressed reduce",
  by: "user",
  lifter: "you",
};
const THRESHOLD = {
  id: "threshold_reduce:sector-1",
  reason: "threshold_reduce",
  scope: { kind: "sector", id: 1 },
  level: "reduce",
  why: "a threshold's level is `reduce`: it lifts when the threshold clears",
  by: "host",
  lifter: "condition",
};

describe("kill screen functions", () => {
  test("a pressed kill shows a lift button (its lifter is you)", () => {
    expect(canLift(PRESSED)).toBe(true);
  });

  test("a threshold_reduce kill shows no lift button, and names the condition", () => {
    expect(canLift(THRESHOLD)).toBe(false);
    // The registry's words: it ends on its own, lifting it brings it back
    // (kills.ts:126-127 — the refusal is the code's own sentence).
    expect(conditionLine(THRESHOLD)).toBe(
      `this one ends on its own: ${THRESHOLD.why}. Lifting it by hand would bring it straight back, or be unsafe`,
    );
  });

  test("one press sends one id, never a second", () => {
    expect(liftBody(PRESSED.id)).toEqual({ id: "pressed:sector-1:u-1" });
  });

  test("flatten is a button of its own, and posts only behind the confirm step", () => {
    const flatten = PRESSES.find((p) => p.level === "flatten");
    expect(flatten).toBeDefined();
    expect(flatten!.wired).toBe(true);
    expect(PRESSES.filter((p) => p.wired).map((p) => p.level).sort()).toEqual(["flatten", "freeze", "reduce"]);
  });

  test("pressBody at flatten is the same shape as reduce and freeze, with level flatten", () => {
    const scope = { kind: "sector", id: 1 };
    expect(pressBody(scope, "flatten", "you pressed it")).toEqual({ scope, level: "flatten", why: "you pressed it" });
    expect(pressBody(scope, "reduce", "you pressed it")).toEqual({ scope, level: "reduce", why: "you pressed it" });
  });

  test("a press without confirming sends nothing", () => {
    const scope = { kind: "sector", id: 1 };
    expect(confirmedPress(null, false)).toBeNull();
    expect(confirmedPress({ scope, level: "flatten", why: "x" }, false)).toBeNull();
    expect(confirmedPress({ scope, level: "flatten", why: "x" }, true)).toEqual({ scope, level: "flatten", why: "x" });
  });

  test("a press body carries scope, level and why (server.ts:113)", () => {
    expect(pressBody({ kind: "sector", id: 1 }, "freeze", "you pressed it")).toEqual({
      scope: { kind: "sector", id: 1 },
      level: "freeze",
      why: "you pressed it",
    });
  });
});
