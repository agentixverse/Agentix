import { describe, expect, test } from "bun:test";
import type { JournalEntry } from "@/api/types";
import { collapseConsecutiveRefusals } from "./collapse";

function mk(id: number, type: string, reason: string): JournalEntry {
  return {
    id,
    type,
    content: { reason },
    created_at: new Date(1_700_000_000_000 + id * 1000).toISOString(),
  } as unknown as JournalEntry;
}

describe("collapseConsecutiveRefusals", () => {
  test("collapses consecutive identical order.refused entries into one group", () => {
    const entries = [
      mk(1, "fill", ""),
      mk(2, "order.refused", "stop trigger must be below market"),
      mk(3, "order.refused", "stop trigger must be below market"),
      mk(4, "order.refused", "stop trigger must be below market"),
      mk(5, "order.refused", "insufficient balance"),
      mk(6, "block.failed", "timeout"),
      mk(7, "block.failed", "timeout"),
    ];
    const items = collapseConsecutiveRefusals(entries);
    expect(items.length).toBe(4);
    expect(items[0]).toEqual({ kind: "single", entry: entries[0]! });
    expect(items[1]).toMatchObject({
      kind: "refusal-group",
      entryType: "order.refused",
      reason: "stop trigger must be below market",
    });
    if (items[1]!.kind === "refusal-group") {
      expect(items[1]!.entries).toHaveLength(3);
    }
    expect(items[2]).toEqual({ kind: "single", entry: entries[4]! });
    expect(items[3]).toMatchObject({
      kind: "refusal-group",
      entryType: "block.failed",
      reason: "timeout",
    });
    if (items[3]!.kind === "refusal-group") {
      expect(items[3]!.entries).toHaveLength(2);
    }
  });
});
