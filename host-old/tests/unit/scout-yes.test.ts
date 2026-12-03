// The Scout's "yes" in a test is shaped to what the ask asks for, and never invents a value (system.mdx, In a test).
import { describe, expect, test } from "bun:test";
import { scoutYes } from "../../src/reflex/replay";

describe("the Scout's yes in a test", () => {
  test("no schema is a plain yes; a boolean is true; a default is taken", () => {
    expect(scoutYes(undefined)).toEqual({ value: true });
    expect(scoutYes({ type: "boolean" })).toEqual({ value: true });
    expect(scoutYes({ type: "number", default: 2 })).toEqual({ value: 2 });
  });
  test("an object is its required fields, each decided the same way", () => {
    expect(scoutYes({ type: "object", properties: { go: { type: "boolean" }, why: { type: "string" } }, required: ["go"] })).toEqual({ value: { go: true } });
  });
  test("a required field the schema can't decide, such as a size with no default, is not guessed", () => {
    expect(scoutYes({ type: "object", properties: { go: { type: "boolean" }, qty: { type: "number", minimum: 0.01 } }, required: ["go", "qty"] })).toBeNull();
  });
});
