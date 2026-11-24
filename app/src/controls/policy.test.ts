import { describe, expect, test } from "bun:test";
import {
  POLICY_FIELDS,
  buildPolicyBody,
  buildTradespacePolicyBody,
  fieldText,
  policyThresholds,
} from "./policy";

describe("9.2f tradespace & sector policy helpers", () => {
  test("tradespace layer exposes max_at_risk_usd and sector layer exposes reserve_floor_usd", () => {
    expect(POLICY_FIELDS.tradespace.map((f) => f.key)).toEqual(["max_at_risk_usd"]);
    expect(POLICY_FIELDS.sector.some((f) => f.key === "reserve_floor_usd")).toBe(true);
  });

  test("buildTradespacePolicyBody writes max_at_risk_usd and thresholds, and drops cleared fields", () => {
    const loaded = {
      max_at_risk_usd: { asset: "fiat:usd", amount: "500000000000" },
      thresholds: [{ id: "dd", code: "open_missions > 2", effect: "reduce" as const }],
    };
    expect(fieldText(loaded, "max_at_risk_usd")).toBe("500000000000");
    expect(policyThresholds(loaded)).toEqual([
      { id: "dd", code: "open_missions > 2", effect: "reduce" },
    ]);

    const updated = buildTradespacePolicyBody(loaded, "1000000000000", [
      { id: "dd", code: "open_missions > 3", effect: "flatten" },
    ]);
    expect(updated).toEqual({
      max_at_risk_usd: { asset: "fiat:usd", amount: "1000000000000" },
      thresholds: [{ id: "dd", code: "open_missions > 3", effect: "flatten" }],
    });

    const cleared = buildTradespacePolicyBody(loaded, "", []);
    expect(cleared).toEqual({});
  });

  test("buildPolicyBody encodes sector reserve_floor_usd as fiat:usd Limit", () => {
    const body = buildPolicyBody({}, { reserve_floor_usd: "25000000000" }, POLICY_FIELDS.sector);
    expect(body).toEqual({
      reserve_floor_usd: { asset: "fiat:usd", amount: "25000000000" },
    });
  });
});
