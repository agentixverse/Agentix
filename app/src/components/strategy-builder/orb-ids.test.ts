import { describe, expect, test } from "bun:test";

import { orbFitsThread, orbsForStrategy } from "./orb-fit";
import { orbHandlesOfDoc, primaryOrbCapability, type StrategyDoc } from "./types";

const doc = (uses: StrategyDoc["uses"]): StrategyDoc => ({
  agentix: 2,
  name: "x",
  uses,
  tree: { id: "r", kind: "line", children: [] },
});

const orbs = [
  { id: 1, network: "paper", threads: [{ name: "paper-net", role: "network", state: "attached" }] },
  { id: 2, network: "truemarkets-uat" },
  { id: 3, network: "paper", threads: [{ name: "paper-net", role: "network", state: "attached" }] },
];

describe("portable network-thread strategies & deploy-time orb matching", () => {
  test("orbHandlesOfDoc enumerates every orb handle and ignores non-orb thread handles", () => {
    const d = doc({
      main: { orb: "paper-net" },
      hedge: { orb: "truemarkets-uat" },
      ind: { thread: "indicators" },
    });
    expect(orbHandlesOfDoc(d)).toEqual([
      { handle: "main", network: "paper-net" },
      { handle: "hedge", network: "truemarkets-uat" },
    ]);
  });

  test("primaryOrbCapability returns the first orb handle's network thread", () => {
    const d = doc({ main: { orb: "truemarkets-uat" }, ind: { thread: "indicators" } });
    expect(primaryOrbCapability(d)).toMatchObject({ key: "main", thread: "truemarkets-uat" });
  });

  test("deploy-time orb matching filters orbs to those whose network matches each handle", () => {
    expect(orbsForStrategy(orbs, doc({ main: { orb: "paper-net" } })).map((o) => o.id)).toEqual([1, 3]);
    expect(orbsForStrategy(orbs, doc({ main: { orb: "truemarkets-uat" } })).map((o) => o.id)).toEqual([2]);
    expect(orbs.filter((o) => orbFitsThread(o, "binance-testnet"))).toEqual([]);
  });
});
