// The price-source screen's functions (9.3 C6): recorded responses only, no
// host boot, no DOM. Prices come from your price source (valuation.mdx:34
// rule 4); only releases whose capabilities include quotes can be it
// (manifest.ts:130 `servesQuotes`).
import { describe, expect, test } from "bun:test";
import { isChoice, noneText, putBody } from "../../src/controls/price-source";

// Recorded shapes from GET /threads (publicRelease carries `capabilities`)
const QUOTER = { name: "paper-venue", capabilities: { market_data: { quotes: true } } };
const PLAIN = { name: "paper-dex", capabilities: {} };
const NO_QUOTES = { name: "fetcher", capabilities: { market_data: { quotes: false } } };

describe("price-source screen functions", () => {
  test("the choices are releases whose capabilities include quotes", () => {
    expect(isChoice(QUOTER)).toBe(true);
    expect(isChoice(PLAIN)).toBe(false);
    expect(isChoice(NO_QUOTES)).toBe(false);
  });

  test("the PUT posts the thread's workspace name", () => {
    expect(putBody("paper-venue")).toEqual({ thread: "paper-venue" });
  });

  test("a null source shows the docs' line (valuation.ts:61)", () => {
    expect(noneText()).toBe("No price source is chosen.");
  });
});
