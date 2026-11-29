// The policy screen's functions (9.3 C2): recorded responses only, no host boot,
// no DOM. Locks the screen to the GET shapes: every field marked only-while-
// running, the venue-stop sentence once, and the PUT body is the loaded policy
// plus the edit — never a partial object.
import { describe, expect, test } from "bun:test";
import { OFFLINE_SENTENCE, POLICY_FIELDS, buildPolicyBody, fieldText } from "../../src/controls/policy";

// Recorded shapes of GET /sectors/:id and /orbs/:id after Q1 (check against
// the host: sectors.ts/orbs.ts decode — policy is the parsed object).
const SECTOR_POLICY = {
  max_open_missions: 3,
  max_trades_per_day: 10,
  max_out_per_day: { asset: "fiat:usd", amount: "50000000000" },
  modes: ["spot"],
  thresholds: [{ id: "t1", code: "true", effect: "reduce" }],
};
const ORB_POLICY = {
  max_per_trade: { asset: "fiat:usd", amount: "10000000000" },
  assets: [["x:ok-ok", "x:USDC"]],
};

describe("policy screen functions", () => {
  test("only-while-running is said once, in the page sentence, not on every field", () => {
    expect(OFFLINE_SENTENCE).toContain("while Agentix runs");
    for (const layer of ["sector", "orb"] as const) {
      expect(POLICY_FIELDS[layer].length).toBeGreaterThan(0);
      for (const field of POLICY_FIELDS[layer]) expect("mark" in field).toBe(false);
    }
  });

  test("the venue-stop sentence appears once, and says a resting order holds while Agentix is off", () => {
    // Grounded in spot/overview.mdx:68 rule 5 ("A resting order is held by the
    // venue, not by Agentix. It fires while Agentix is off, …").
    expect(OFFLINE_SENTENCE).toContain("resting");
    expect(OFFLINE_SENTENCE).toContain("while Agentix is off");
    expect(OFFLINE_SENTENCE).toBe("Limits are checked while Agentix runs. A stop resting at the venue holds while Agentix is off.");
  });

  test("a PUT body is the loaded policy plus the edit, not a partial object", () => {
    const body = buildPolicyBody(SECTOR_POLICY, { max_open_missions: "5" }, POLICY_FIELDS.sector);
    expect(body).toEqual({ ...SECTOR_POLICY, max_open_missions: 5 });
    expect(body.thresholds).toEqual(SECTOR_POLICY.thresholds);
    expect(body.modes).toEqual(SECTOR_POLICY.modes);
  });

  test("a USD edit goes back as a Limit object, a modes edit as a list", () => {
    const body = buildPolicyBody(
      SECTOR_POLICY,
      { max_out_per_day: "700", modes: "spot, short" },
      POLICY_FIELDS.sector,
    );
    expect(body).toEqual({
      ...SECTOR_POLICY,
      max_out_per_day: { asset: "fiat:usd", amount: "70000000000" },
      modes: ["spot", "short"],
    });
  });

  test("clearing a field drops the key, so the PUT carries no empty amount", () => {
    const body = buildPolicyBody(ORB_POLICY, { max_per_trade: "" }, POLICY_FIELDS.orb);
    expect("max_per_trade" in body).toBe(false);
    expect(body.assets).toEqual(ORB_POLICY.assets);
    expect(body).toEqual({ assets: [["x:ok-ok", "x:USDC"]] });
  });

  test("fieldText reads a count, a Limit amount, a modes list, and a missing key", () => {
    expect(fieldText(SECTOR_POLICY, "max_open_missions")).toBe("3");
    // Since 9f4ce62c the field shows dollars (policy.ts:52-75, USD_DECIMALS = 8): 50000000000 atomic is $500.
    expect(fieldText(SECTOR_POLICY, "max_out_per_day")).toBe("500");
    expect(fieldText(SECTOR_POLICY, "modes")).toBe("spot");
    expect(fieldText(SECTOR_POLICY, "max_trades_per_run")).toBe("");
  });
});
