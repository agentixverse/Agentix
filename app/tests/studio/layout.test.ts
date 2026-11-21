// The tree layout (9.2e M1): pure flat nodes/edges for React Flow, with the
// composer's place numbers (overview.mdx, rule 4) computed in the same walk.
// Numbers are never written in the file (strategy-file.mdx rule 5), so they
// are derived here, exactly as the composer's refusals name them.
import { describe, expect, test } from "bun:test";
import { layoutStrategy } from "@/components/studio/layout";

const node = (id: string, type: string, extra: Record<string, unknown> = {}, children: unknown[] = []) => ({
  id,
  type,
  title: id,
  ...extra,
  ...(children.length ? { children } : {}),
});

const trend = () =>
  node("t1", "line", {}, [
    node("t2", "logic", { pass: "sol.body.size() >= 1" }),
    node("t3", "logic", { pass: "true" }),
    node("t4", "if", {}, [
      { id: "t5", title: "up", guard: "count_up >= 4", children: [node("t6", "logic", { pass: "sol.body[0].close > sma50" })] },
      { id: "t7", title: "down", guard: "count_down >= 4", children: [node("t8", "logic", { pass: "sol.body[0].close < sma50" })] },
      { id: "t9", title: "flat", guard: "true", children: [node("t10", "logic", { pass: "true" })] },
    ]),
    node("t11", "order", { via: "venue", fields: { side: "buy", type: "market", qty: { cel: "1.0" } } }),
    node("t12", "order", { via: "venue", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.8" } } }),
  ]);

describe("layoutStrategy", () => {
  test("numbers follow the composer's rule 4", () => {
    const { nodes } = layoutStrategy({ tree: trend() });
    const byId = Object.fromEntries(nodes.map((n) => [n.id, (n.data as any).number]));
    expect(byId).toEqual({
      t1: "1", t2: "1.1", t3: "1.2", t4: "1.3", t5: "1.3a", t6: "1.3a.1", t7: "1.3b", t8: "1.3b.1", t9: "1.3c", t10: "1.3c.1", t11: "1.4", t12: "1.5",
    });
  });

  test("every node except the root has one edge from its parent", () => {
    const { nodes, edges } = layoutStrategy({ tree: trend() });
    expect(nodes).toHaveLength(12);
    expect(edges).toHaveLength(11);
    const from = new Set(edges.map((e) => `${e.source}->${e.target}`));
    expect(from.has("t1->t2")).toBe(true);
    expect(from.has("t4->t5")).toBe(true);
    expect(from.has("t5->t6")).toBe(true);
    expect(edges.every((e) => e.source !== e.target)).toBe(true);
  });

  test("children line up under their parent and a parent centers over its children", () => {
    const { nodes } = layoutStrategy({ tree: trend() });
    const x = Object.fromEntries(nodes.map((n) => [n.id, n.position.x]));
    // Same-depth nodes are spaced apart (in walk order).
    expect(x.t2).toBeLessThan(x.t3);
    expect(x.t3).toBeLessThan(x.t4);
    expect(x.t11).toBeLessThan(x.t12);
    // The group card centers over its branches; the root over its children.
    const centroid = (a: string, b: string) => (x[a] + x[b]) / 2;
    expect(x.t4).toBeCloseTo((x.t5 + x.t7 + x.t9) / 3, 6);
    expect(x.t1).toBeCloseTo((x.t2 + x.t3 + x.t4 + x.t11 + x.t12) / 5, 6);
    expect(centroid("t5", "t7")).not.toBeCloseTo(x.t6, 6); // a branch centers over its single block is trivial
    // Rows descend: a child sits below its parent.
    const y = Object.fromEntries(nodes.map((n) => [n.id, n.position.y]));
    expect(y.t2).toBeGreaterThan(y.t1);
    expect(y.t6).toBeGreaterThan(y.t5);
  });

  test("a line-less root still numbers from 1", () => {
    const { nodes } = layoutStrategy({ tree: node("t1", "logic", { pass: "true" }) });
    expect((nodes[0].data as any).number).toBe("1");
  });
});
