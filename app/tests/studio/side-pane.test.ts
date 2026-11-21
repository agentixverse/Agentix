// The block side pane's static read (9.2e M2): fields, properties, store and
// directions come from the file and the check answer's `names`; last trace
// lines come from the sector journal's block.* entries (content.block is the
// number, content.id the stable id) — the same fields the scout's `read`
// gives. Pure data in, shaped data out; the wire map per journal type is kept
// verbatim so no state word is invented.
import { describe, expect, test } from "bun:test";
import { sidePaneData } from "@/components/studio/side-pane";

const node = (over: Record<string, unknown> = {}) => ({
  id: "t_buy",
  type: "order",
  title: "buy 1",
  via: "venue",
  bound: "once",
  fields: { side: "buy", type: "market", qty: { cel: "1.0" } },
  directions: "Only when the market speaks.",
  ...over,
});

describe("sidePaneData", () => {
  test("fields are the block's own strings, properties its configured shape", () => {
    const data = sidePaneData(node(), "1.4", ["1.1.store.x", "1.4.store.qty", "1.2", "1.3.store.hi", "1.5", "1.4.1"], []);
    expect(data.number).toBe("1.4");
    expect(data.title).toBe("buy 1");
    expect(data.type).toBe("order");
    expect(data.fields["fields.qty.cel"]).toBe("1.0");
    expect(data.properties.bound).toBe("once");
    expect(data.properties.via).toBe("venue");
    expect(data.directions).toBe("Only when the market speaks.");
  });

  test("store is the block's own typed store paths, not the others", () => {
    const data = sidePaneData(node(), "1.4", ["1.1.store.x", "1.4.store.qty", "1.2", "1.3.store.hi", "1.4.store.price", "1.5", "1.4.1"], []);
    expect(data.store).toEqual(["qty", "price"]);
  });

  test("an `all` child's store reads under 1.4·1, not 1.4", () => {
    const data = sidePaneData(node(), "1.4·1", ["1.4·1.store.x", "1.4·2.store.y"], []);
    expect(data.store).toEqual(["x"]);
  });

  test("no store paths means no store", () => {
    const data = sidePaneData(node(), "1.2", ["1.1.store.x", "1.3", "1.5"], []);
    expect(data.store).toEqual([]);
  });
});

describe("trace lines", () => {
  const journal = [
    { type: "block.asked", at: 100, content: { block: "1.4", id: "t_buy", title: "buy 1", directions: "Watch.", to: "scout" } },
    { type: "mission.started", at: 90, content: { mission: 7 } },
    { type: "block.failed", at: 110, content: { block: "1.4", id: "t_buy", error: { kind: "timeout", message: "late" } } },
    { type: "block.asked", at: 105, content: { block: "1.5", id: "t_other", to: "scout" } },
  ] as never[];

  test("last trace lines are the block.* entries for this block, newest last", () => {
    const data = sidePaneData(node(), "1.4", [], journal);
    expect(data.trace.map((t) => t.type)).toEqual(["block.asked", "block.failed"]);
    expect(data.trace[0].at).toBe(100);
    // The journal's own type word, so the chip on the block can show it without renaming.
    expect(data.trace[1].text).toContain("block.failed");
  });

  test("an unwatched block has no trace", () => {
    const data = sidePaneData(node(), "1.9", [], journal);
    expect(data.trace).toEqual([]);
  });
});
