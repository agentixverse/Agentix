// The policy schema is the one source for the door's policies (build plan 8.1b): the TypeScript in types/policy.ts,
// and the zods in runtime/policy.ts, are both made from schemas/policy.schema.json by build.ts and committed.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { RUNTIME_POLICY, policyModule, typesOf } from "../build";
import { OrbPolicy, SectorPolicy, TradespacePolicy } from "../runtime/policy";

describe("runtime/policy.ts matches its generator", () => {
  test("the committed zods are what build.ts writes", () => {
    expect(existsSync(RUNTIME_POLICY) ? readFileSync(RUNTIME_POLICY, "utf8") : "missing: run `bun run build`").toBe(policyModule());
  });
});

describe("the policies as zods", () => {
  test("a sector policy takes the floor, and nothing beyond its fields", () => {
    expect(SectorPolicy.safeParse({ reserve_floor_usd: { asset: "fiat:usd", amount: "50000000000" } }).success).toBe(true);
    expect(SectorPolicy.safeParse({ nope: 1 }).success).toBe(false);
    expect(SectorPolicy.safeParse({ reserve_floor_usd: { asset: "eur", amount: "5" } }).success).toBe(false);
    expect(SectorPolicy.safeParse({ reserve_floor_usd: { asset: "fiat:usd", amount: "1.5" } }).success).toBe(false);
    expect(SectorPolicy.parse({ reserve_floor_usd: { asset: "fiat:usd", amount: "50000000000" } }).reserve_floor_usd?.amount).toBe("50000000000");
  });

  test("an orb policy and the tradespace's validate like the door reads them", () => {
    expect(OrbPolicy.parse({ max_per_trade: { asset: "fiat:usd", amount: "1" } }).max_per_trade?.amount).toBe("1");
    expect(TradespacePolicy.safeParse({ thresholds: [{ id: "x", code: "true", effect: "reduce" }], max_at_risk_usd: { asset: "fiat:usd", amount: "1" } }).success).toBe(true);
    expect(TradespacePolicy.safeParse({ thresholds: [{ id: "x", code: "true", effect: "freeze" }] }).success).toBe(false);
  });
});

test("the generated TypeScript names the defs", async () => {
  const text = await typesOf("policy");
  expect(text).toContain("SectorPolicy");
  expect(text).toContain("reserve_floor_usd");
  expect(text).toContain("TradespacePolicy");
});
