import { describe, expect, test } from "bun:test";
import type { SectorKill } from "@/api/hooks/use-orbs";
import { filterRelevantKills } from "./kill-scope";

const ORBS = [
  { id: 1, network: "paper-net", threads: [{ name: "paper-dex", state: "attached" }] },
  { id: 2, network: "binance-testnet", threads: [] },
];

const KILLS: SectorKill[] = [
  { id: "login_refused:orb-2:binance-testnet", reason: "login_refused", scope: { kind: "orb", id: 2 }, level: "reduce", why: "binance-testnet: login missing" },
  { id: "manual:sector-1", reason: "manual", scope: { kind: "sector", id: 1 }, level: "reduce", why: "sector pause" },
  { id: "manual:strategy-4", reason: "manual", scope: { kind: "strategy", id: 4 }, level: "reduce", why: "dep 4 pause" },
  { id: "manual:tradespace", reason: "manual", scope: { kind: "tradespace" }, level: "flatten", why: "global stop" },
];

describe("filterRelevantKills (kill scope isolation)", () => {
  test("orb:2 (binance-testnet) kill does NOT leak onto Deployment #4 on orb:1 (paper-dex)", () => {
    const out = filterRelevantKills(KILLS, {
      sectorId: 1,
      deploymentId: 4,
      orbIds: [1],
      strategyTradeThreads: ["paper-dex"],
      orbs: ORBS,
    });
    expect(out.map((k) => k.id)).toEqual(["manual:sector-1", "manual:strategy-4", "manual:tradespace"]);
  });

  test("orb:2 kill DOES match an orb:2 deployment or an undeployed binance-testnet template", () => {
    const onOrb2 = filterRelevantKills([KILLS[0]!], {
      sectorId: 1,
      deploymentId: 9,
      orbIds: [2],
      strategyTradeThreads: ["binance-testnet"],
      orbs: ORBS,
    });
    expect(onOrb2.map((k) => k.id)).toEqual(["login_refused:orb-2:binance-testnet"]);

    const onTemplate = filterRelevantKills([KILLS[0]!], {
      sectorId: 1,
      deploymentId: null,
      orbIds: [],
      strategyTradeThreads: ["binance-testnet"],
      orbs: ORBS,
    });
    expect(onTemplate.map((k) => k.id)).toEqual(["login_refused:orb-2:binance-testnet"]);

    const onPaperTemplate = filterRelevantKills([KILLS[0]!], {
      sectorId: 1,
      deploymentId: null,
      orbIds: [],
      strategyTradeThreads: ["paper-dex"],
      orbs: ORBS,
    });
    expect(onPaperTemplate).toEqual([]);
  });

  test("strategy:4 kill only matches deployment 4, not deployment 5", () => {
    const dep5 = filterRelevantKills([KILLS[2]!], { sectorId: 1, deploymentId: 5, orbIds: [1], orbs: ORBS });
    expect(dep5).toEqual([]);
    const dep4 = filterRelevantKills([KILLS[2]!], { sectorId: 1, deploymentId: 4, orbIds: [1], orbs: ORBS });
    expect(dep4.map((k) => k.id)).toEqual(["manual:strategy-4"]);
  });
});
