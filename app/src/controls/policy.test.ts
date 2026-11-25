import { describe, expect, test } from "bun:test";
import {
  POLICY_FIELDS,
  atomicToDollars,
  buildPolicyBody,
  buildTradespacePolicyBody,
  dollarsToAtomic,
  fieldText,
  policyThresholds,
} from "./policy";

describe("9.2f tradespace & sector policy helpers", () => {
  test("tradespace layer exposes max_at_risk_usd and sector layer exposes reserve_floor_usd", () => {
    expect(POLICY_FIELDS.tradespace.map((f) => f.key)).toEqual(["max_at_risk_usd"]);
    expect(POLICY_FIELDS.sector.some((f) => f.key === "reserve_floor_usd")).toBe(true);
  });

  test("atomicToDollars and dollarsToAtomic round-trip human USD values to 1e-8 atomic units", () => {
    expect(atomicToDollars("50000000000")).toBe("500");
    expect(atomicToDollars("50025000000")).toBe("500.25");
    expect(atomicToDollars("0")).toBe("0");

    expect(dollarsToAtomic("500")).toBe("50000000000");
    expect(dollarsToAtomic("$500.25")).toBe("50025000000");
    expect(dollarsToAtomic("1,000")).toBe("100000000000");
    expect(dollarsToAtomic("0")).toBe("0");
  });

  test("buildTradespacePolicyBody writes max_at_risk_usd in 1e-8 units from human dollars and drops cleared fields", () => {
    const loaded = {
      max_at_risk_usd: { asset: "fiat:usd", amount: "500000000000" },
      thresholds: [{ id: "dd", code: "open_missions > 2", effect: "reduce" as const }],
    };
    expect(fieldText(loaded, "max_at_risk_usd")).toBe("5000");
    expect(policyThresholds(loaded)).toEqual([
      { id: "dd", code: "open_missions > 2", effect: "reduce" },
    ]);

    const updated = buildTradespacePolicyBody(loaded, "10000", [
      { id: "dd", code: "open_missions > 3", effect: "flatten" },
    ]);
    expect(updated).toEqual({
      max_at_risk_usd: { asset: "fiat:usd", amount: "1000000000000" },
      thresholds: [{ id: "dd", code: "open_missions > 3", effect: "flatten" }],
    });

    const cleared = buildTradespacePolicyBody(loaded, "", []);
    expect(cleared).toEqual({});
  });

  test("buildPolicyBody encodes sector reserve_floor_usd from human dollars as fiat:usd 1e-8 Limit", () => {
    const body = buildPolicyBody({}, { reserve_floor_usd: "250.50" }, POLICY_FIELDS.sector);
    expect(body).toEqual({
      reserve_floor_usd: { asset: "fiat:usd", amount: "25050000000" },
    });
  });
});
