import { describe, expect, test } from "bun:test";
import { adoptPreviewText, isPositiveAtoms } from "./adopt";

const fmt = (digits: string, decimals: number) => {
  const n = BigInt(digits);
  if (decimals === 0) return n.toString();
  const scale = 10n ** BigInt(decimals);
  return `${n / scale}.${(n % scale).toString().padStart(decimals, "0").replace(/0+$/, "") || "0"}`;
};

describe("9.2f adopt-position amount validation", () => {
  test("rejects non-integer, zero, negative, scientific notation, and empty inputs without throwing", () => {
    for (const bad of ["", "0", "00", "0.5", "-", "-10", "1e8", "abc", "12 34"]) {
      expect(isPositiveAtoms(bad)).toBe(false);
      expect(() => adoptPreviewText(bad, 8, "binance:ETH", ["binance:ETH", "binance:USDT"], 1, fmt)).not.toThrow();
    }
    const decimalPreview = adoptPreviewText("0.5", 8, "binance:ETH", ["binance:ETH", "binance:USDT"], 1, fmt);
    expect(decimalPreview.valid).toBe(false);
    expect(decimalPreview.text).toContain("positive whole number");
  });

  test("accepts positive integer atom strings and formats them cleanly", () => {
    expect(isPositiveAtoms("100000000")).toBe(true);
    const ok = adoptPreviewText("100000000", 8, "binance:ETH", ["binance:ETH", "binance:USDT"], 1, fmt);
    expect(ok.valid).toBe(true);
    expect(ok.text).toContain("1.0 binance:ETH");
  });
});
