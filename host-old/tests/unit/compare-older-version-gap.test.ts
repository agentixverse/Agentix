import { describe, expect, test } from "bun:test";
import { compareFidelityGaps } from "../../src/composition/host";

describe("F18 (D8): compare of an older version names a fidelity gap", () => {
  test("returns no gap when replaying the deployment's current version", () => {
    expect(compareFidelityGaps(7, 7)).toEqual([]);
  });

  test("names a fidelity gap when replaying an older version under the current surface and fitted values", () => {
    const gaps = compareFidelityGaps(5, 7);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toContain("version 5");
    expect(gaps[0]).toContain("current surface");
    expect(gaps[0]).toContain("fitted values");
  });
});
