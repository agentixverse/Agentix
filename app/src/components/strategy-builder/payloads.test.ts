import { describe, expect, test } from "bun:test";
import { buildAnswerPayload, buildKillScope, buildTradePayload } from "./api-extra";

describe("strategy-builder host API payload builders", () => {
  test("buildTradePayload wraps trade under a single mode key matching host TradeJson", () => {
    const spot = buildTradePayload({ mode: "spot", assets: ["paper:ETH", "paper:USDC"] });
    expect(Object.keys(spot)).toEqual(["spot"]);
    expect(spot.spot).toEqual({
      assets: ["paper:ETH", "paper:USDC"],
      side: "buy",
      type: "market",
      qty: { asset: "paper:ETH", decimals: 8, amount: "10000000" },
    });

    const fallback = buildTradePayload(null);
    expect(Object.keys(fallback)).toEqual(["spot"]);
    expect(fallback.spot?.assets).toEqual(["x:ETH", "x:USDC"]);
  });

  test("buildKillScope emits spec-valid strategy/orb/sector scopes with required integer id", () => {
    expect(buildKillScope("strategy", { sectorId: 2, orbId: 5, deploymentId: 11 })).toEqual({ kind: "strategy", id: 11 });
    expect(buildKillScope("orb", { sectorId: 2, orbId: 5, deploymentId: 11 })).toEqual({ kind: "orb", id: 5 });
    expect(buildKillScope("sector", { sectorId: 2, orbId: 5, deploymentId: 11 })).toEqual({ kind: "sector", id: 2 });
    expect(buildKillScope("strategy", { sectorId: 2 })).toEqual({ kind: "sector", id: 2 });
  });

  test("buildAnswerPayload includes required block and yes|no answer", () => {
    expect(buildAnswerPayload("ask_entry", "yes")).toEqual({ block: "ask_entry", answer: "yes" });
    expect(buildAnswerPayload("ask_exit", "no")).toEqual({ block: "ask_exit", answer: "no" });
  });
});
