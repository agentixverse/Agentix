import { describe, expect, test } from "bun:test";
import { MODES, modeProblem, readTrade, TradeRefused } from "../src/index";

describe("@agentix/modes spot mode", () => {
  test("registers spot mode cleanly and validates settings", () => {
    expect(MODES.spot).toBeDefined();
    expect(modeProblem("spot", { order_types: ["market", "limit", "stop_loss"] }, ["spot"])).toBeNull();
    expect(modeProblem("spot", { order_types: ["market"] }, [])).toContain("instruments.kinds");
  });

  test("parses valid spot market buy trade with quote_qty", () => {
    const parsed = readTrade({
      spot: {
        assets: ["spl:bonk", "spl:usdc"],
        side: "buy",
        type: "market",
        quote_qty: { asset: "spl:usdc", amount: "250000000", decimals: 6 },
      },
    });
    expect(parsed.mode.name).toBe("spot");
    expect(parsed.ticket.side).toBe("buy");
    expect(parsed.ticket.type).toBe("market");
  });

  test("rejects unknown or multi-mode trades", () => {
    expect(() => readTrade({ unknown: {} })).toThrow(TradeRefused);
    expect(() => readTrade({})).toThrow(TradeRefused);
  });
});
