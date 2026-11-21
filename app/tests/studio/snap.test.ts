// The studio's pure file ops (9.2e M1): the snap-to-tick formula, string
// leaves for the block panel, and writing values back into a file. The host
// test proves the applied formula passes check(); these prove the shapes.
import { describe, expect, test } from "bun:test";
import {
  setAtPath,
  snapPriceFormula,
  stringLeaves,
  tradeConnectionsOf,
  withSnapModifier,
} from "@/components/studio/fns";

const file = () => ({
  agentix: 1,
  name: "t",
  connections: {
    venue: { trade: "fault-dex", mode: "spot", assets: ["x:ok-ok", "x:USDC"] },
  },
  tree: {
    id: "t_root",
    type: "line",
    title: "top",
    children: [
      { id: "t_buy", type: "order", title: "buy", via: "venue", fields: { side: "buy", type: "market", qty: { cel: "5" } } },
    ],
  },
});

describe("snapPriceFormula", () => {
  test("is the tutorial shape with the pair's own tick", () => {
    expect(snapPriceFormula("0.01")).toBe(
      "data.type == 'limit' ? (has(data.price) ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'price': double(int(data.price / 0.01 + 0.999999999)) * 0.01} : data) : " +
        "data.type == 'stop_loss' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'trigger_price': double(int(data.trigger_price / 0.01 + 0.999999999)) * 0.01} : " +
        "data.type == 'take_profit' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'trigger_price': double(int(data.trigger_price / 0.01 + 0.999999999)) * 0.01} : " +
        "data.type == 'stop_loss_limit' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'price': double(int(data.price / 0.01 + 0.999999999)) * 0.01, 'trigger_price': double(int(data.trigger_price / 0.01 + 0.999999999)) * 0.01} : " +
        "data.type == 'take_profit_limit' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'price': double(int(data.price / 0.01 + 0.999999999)) * 0.01, 'trigger_price': double(int(data.trigger_price / 0.01 + 0.999999999)) * 0.01} : data",
    );
  });

  test("the limit branch snaps price only when the order carries one", () => {
    const formula = snapPriceFormula("0.25");
    expect(formula).toContain("data.type == 'limit' ? (has(data.price) ?");
    expect(formula).toContain(': data) :');
  });

  test("a whole tick is written as a double literal — CEL refuses int/double arithmetic", () => {
    const formula = snapPriceFormula("1");
    expect(formula).toContain("/ 1.0 +");
    expect(formula).toContain(") * 1.0");
    expect(formula).not.toContain("/ 1 +");
  });
});

describe("stringLeaves", () => {
  test("finds every string leaf with its path", () => {
    const node = {
      id: "t_buy", type: "order", title: "buy", via: "venue", bound: "once",
      fields: { side: "buy", type: "market", qty: { cel: "5" } },
      ask: { deadline: "1h", catch: "up" },
    } as any;
    expect(stringLeaves(node)).toEqual([
      { path: ["id"], value: "t_buy" },
      { path: ["type"], value: "order" },
      { path: ["title"], value: "buy" },
      { path: ["via"], value: "venue" },
      { path: ["bound"], value: "once" },
      { path: ["fields", "side"], value: "buy" },
      { path: ["fields", "type"], value: "market" },
      { path: ["fields", "qty", "cel"], value: "5" },
      { path: ["ask", "deadline"], value: "1h" },
      { path: ["ask", "catch"], value: "up" },
    ]);
  });
});

describe("setAtPath", () => {
  test("writes a deep value and keeps everything else", () => {
    const f = file();
    const out = setAtPath(f as any, ["tree", "children", 0, "fields", "qty", "cel"], "50");
    expect((out.tree.children[0] as any).fields.qty.cel).toBe("50");
    expect((f.tree.children[0] as any).fields.qty.cel).toBe("5"); // original untouched
    expect(out.connections).toEqual(f.connections);
  });
  test("creates intermediate objects when absent", () => {
    const out = setAtPath(file() as any, ["connections", "venue", "modifiers", "out"], ["x"]);
    expect((out.connections.venue.modifiers as any).out).toEqual(["x"]);
  });
});

describe("withSnapModifier", () => {
  test("appends the snap formula to the connection's out modifiers, keeping old ones", () => {
    const f = file() as any;
    f.connections.venue.modifiers = { out: ["custom"] };
    const out = withSnapModifier(String(JSON.stringify(f)), "venue", snapPriceFormula("0.01"));
    const conn = JSON.parse(out).connections.venue;
    expect(conn.modifiers.out).toEqual(["custom", snapPriceFormula("0.01")]);
    expect(conn.assets).toEqual(["x:ok-ok", "x:USDC"]);
  });
  test("records each file's trade connections", () => {
    expect(tradeConnectionsOf(file() as any)).toEqual([
      { via: "venue", trade: "fault-dex", assets: ["x:ok-ok", "x:USDC"], hasSnap: false },
    ]);
  });
  test("a trade connection is flagged when it has no out modifier", () => {
    expect(tradeConnectionsOf(file() as any)[0].hasSnap).toBe(false);
    const f = file() as any;
    f.connections.venue.modifiers = { out: ["x"] };
    expect(tradeConnectionsOf(f)[0].hasSnap).toBe(true);
  });
});
