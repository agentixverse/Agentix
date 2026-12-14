import { describe, expect, test } from "bun:test";
import { newActionId } from "@agentix/kernel";

describe("action ids", () => {
  test("fit every venue's client order id: 32 characters at most, from a safe alphabet", () => {
    const ids = new Set(Array.from({ length: 1000 }, newActionId));
    expect(ids.size).toBe(1000);
    for (const id of ids) expect(id).toMatch(/^act_[0-9a-f]{28}$/);
  });
});
