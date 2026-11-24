import { describe, expect, test } from "bun:test";

import { compareAttemptOf, reusableComparePair, type PriorCompareHalf } from "../../src/composition/host";

const half = (over: Partial<PriorCompareHalf> = {}): PriorCompareHalf => ({
  id: 1,
  state: "done",
  report: "{}",
  version_id: 10,
  command_id: "compare:attempt-1:a",
  ...over,
});

describe("F15: compare half reuse requires both halves from the same attempt", () => {
  test("reuses when both halves are done, at the same version, and share the same attempt", () => {
    const scout = half({ id: 1, command_id: "compare:uuid-1:a" });
    const pass = half({ id: 2, command_id: "compare:uuid-1:b" });
    expect(compareAttemptOf(scout.command_id)).toBe("compare:uuid-1");
    expect(reusableComparePair(scout, pass, 10)).toEqual({ scout, pass });
  });

  test("does NOT reuse the done half when its sibling failed", () => {
    const scout = half({ id: 1, state: "done", command_id: "compare:uuid-1:a" });
    const pass = half({ id: 2, state: "failed", report: null, command_id: "compare:uuid-1:b" });
    expect(reusableComparePair(scout, pass, 10)).toBeNull();
  });

  test("does NOT reuse halves saved in different attempts", () => {
    const scout = half({ id: 1, state: "done", command_id: "compare:uuid-1:a" });
    const pass = half({ id: 3, state: "done", command_id: "compare:uuid-2:b" });
    expect(reusableComparePair(scout, pass, 10)).toBeNull();
  });

  test("does NOT reuse when either half is at a different version", () => {
    const scout = half({ id: 1, version_id: 9, command_id: "compare:uuid-1:a" });
    const pass = half({ id: 2, version_id: 10, command_id: "compare:uuid-1:b" });
    expect(reusableComparePair(scout, pass, 10)).toBeNull();
  });
});
