// Step 0.1: money carries its asset, and amounts in different assets never meet.
import { describe, expect, test } from "bun:test";
import { Amounts, MixedAssets, Money, MoneyWire } from "../src/units/money";
import { newActionId } from "../src/trading/door";

const eth = (n: string | bigint) => Money.of(n, "paper:eth", 18);
const usdc = (n: string | bigint) => Money.of(n, "paper:usdc", 6);

describe("money", () => {
  test("adds and compares within one asset", () => {
    expect(eth("5").plus(eth("3")).amount).toBe(8n);
    expect(eth("5").minus(eth("8")).amount).toBe(-3n);
    expect(eth("5").gt(eth("3"))).toBe(true);
    expect(eth("0").isZero()).toBe(true);
  });

  test("refuses to add, subtract or compare two assets", () => {
    expect(() => eth("5").plus(usdc("5"))).toThrow(MixedAssets);
    expect(() => eth("5").minus(usdc("5"))).toThrow(MixedAssets);
    expect(() => eth("5").gt(usdc("5"))).toThrow(MixedAssets);
    // Same name, different decimals, is a different asset.
    expect(() => eth("5").plus(Money.of("5", "paper:eth", 6))).toThrow(MixedAssets);
  });

  test("the wire shape takes whole numbers in strings, and assets named type:address", () => {
    expect(MoneyWire.safeParse({ amount: "100", asset: "paper:usdc", decimals: 6 }).success).toBe(true);
    expect(MoneyWire.safeParse({ amount: "erc20:0xA0b8", asset: "x", decimals: 6 }).success).toBe(false);
    for (const amount of ["1e21", "1.5", " 1", "", "0x10"]) {
      expect(MoneyWire.safeParse({ amount, asset: "paper:usdc", decimals: 6 }).success).toBe(false);
    }
    for (const asset of ["usdc", "none", "", "paper:", ":eth", "paper eth"]) {
      expect(MoneyWire.safeParse({ amount: "1", asset, decimals: 6 }).success).toBe(false);
    }
    expect(MoneyWire.safeParse({ amount: "1", asset: "erc20:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 }).success).toBe(true);
    expect(MoneyWire.safeParse({ amount: "1", asset: "option:GOOG:CALL:2500:2024-12-15", decimals: 0 }).success).toBe(true);
  });

  test("round-trips through the wire shape", () => {
    const m = Money.from({ amount: "-42", asset: "paper:usdc", decimals: 6 });
    expect(m.toWire()).toEqual({ amount: "-42", asset: "paper:usdc", decimals: 6 });
  });
});

describe("amounts in several assets", () => {
  test("sum per asset, never across", () => {
    const a = new Amounts().add(eth("5")).add(usdc("100")).add(eth("-2"));
    expect(a.get("paper:eth")!.amount).toBe(3n);
    expect(a.get("paper:usdc")!.amount).toBe(100n);
    expect(a.assets().sort()).toEqual(["paper:eth", "paper:usdc"]);
  });

  test("the same asset at two decimals is refused, not quietly summed", () => {
    expect(() => new Amounts().add(eth("5")).add(Money.of("5", "paper:eth", 6))).toThrow(MixedAssets);
  });

  test("differences list every asset either side holds", () => {
    const want = new Amounts().add(eth("5")).add(usdc("100"));
    const got = new Amounts().add(eth("5")).add(usdc("90")).add(Money.of("1", "paper:btc", 8));
    expect(want.differences(got).map((d) => [d.asset, String(d.want), String(d.got)])).toEqual([
      ["paper:btc", "0", "1"],
      ["paper:usdc", "100", "90"],
    ]);
  });
});

describe("action ids", () => {
  test("fit every venue's client order id: 32 characters at most, from a safe alphabet", () => {
    const ids = new Set(Array.from({ length: 1000 }, newActionId));
    expect(ids.size).toBe(1000);
    for (const id of ids) expect(id).toMatch(/^act_[0-9a-f]{28}$/);
  });
});
