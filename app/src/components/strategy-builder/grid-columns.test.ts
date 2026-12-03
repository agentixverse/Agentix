import { describe, expect, test } from "bun:test";
import { gridColumns } from "./live-flow";

describe("gridColumns", () => {
  test("under 4 children stay in one line", () => {
    expect([0, 1, 2, 3].map(gridColumns)).toEqual([1, 1, 2, 3]);
  });
  test("4 and up use the squarest grid", () => {
    expect(gridColumns(4)).toBe(2);
    expect(gridColumns(5)).toBe(3);
    expect(gridColumns(9)).toBe(3);
    expect(gridColumns(10)).toBe(4);
    expect(gridColumns(16)).toBe(4);
    expect(gridColumns(17)).toBe(5);
  });
});
