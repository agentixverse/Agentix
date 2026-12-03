import { describe, expect, test } from "bun:test";

import { orbsForStrategy } from "./orb-fit";
import { bindDocOrbs, orbIdsOfDoc, primaryOrbCapability, type StrategyDoc } from "./types";

const doc = (orb: number | string): StrategyDoc => ({
  agentix: 2,
  name: "x",
  uses: { main: { orb }, ind: { thread: "indicators" } },
  tree: { id: "r", kind: "line", children: [] },
});
const orbs = [
  { id: 1, network: "paper", threads: [{ name: "paper-net", role: "network", state: "attached" }, { name: "paper-dex", role: "extension", state: "attached" }] },
  { id: 2, network: "truemarkets-uat" },
];

describe("a strategy names its orb by id", () => {
  test("the ids it states", () => {
    expect(orbIdsOfDoc(doc(1))).toEqual({ main: 1 });
    expect(orbIdsOfDoc(doc("paper-net"))).toEqual({});
  });
  test("bound, an id reads as its orb's network thread; the older string form is untouched", () => {
    expect(bindDocOrbs(doc(1), orbs).uses.main).toEqual({ orb: "paper-net" });
    expect(bindDocOrbs(doc(2), orbs).uses.main).toEqual({ orb: "truemarkets-uat" });
    expect(bindDocOrbs(doc("paper-net"), orbs)).toEqual(doc("paper-net"));
    expect(bindDocOrbs(doc(9), orbs).uses.main).toEqual({ orb: 9 });
  });
  test("it deploys on that orb and no other", () => {
    expect(primaryOrbCapability(doc(2))).toMatchObject({ key: "main", thread: "", orbId: 2 });
    expect(orbsForStrategy(orbs, doc(2)).map((o) => o.id)).toEqual([2]);
  });
});
