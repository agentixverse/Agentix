// The dashboard's six figures (9.2e M3): each displayed with its value, its
// source, and the configured inflation rate (decision 36). Pure shaping over
// GET /sectors/:id/figures; the host's answer is what it is, no invention.
import { describe, expect, test } from "bun:test";
import { figureCards } from "@/components/organisms/six-figures";

const figs = {
  against_inflation: {
    windows: [
      { realized_usd: { amount: "12000000000", asset: "fiat:usd", decimals: 8 }, annual_pct: 3.0, source: "default constant (3.0% annual) — no live index wired", inflation_pct: 0.246575342465754, window_days: 30, as_of: 1800000000000 },
      { realized_usd: { amount: "20000000000", asset: "fiat:usd", decimals: 8 }, annual_pct: 3.0, source: "default constant (3.0% annual) — no live index wired", inflation_pct: 0.74, window_days: 90, as_of: 1800000000000 },
    ],
    annual_pct: 3.0,
    source: "default constant (3.0% annual) — no live index wired",
    proration: "simple",
    window_days: 30,
    as_of: 1800000000000,
  },
  win_rate: { wins: 7, losses: 3, breakeven: 1, decided: 10, rate: 0.7, window_days: 90, as_of: 1800000000000, view: { usd: { amount: "5000000000000", asset: "fiat:usd", decimals: 8 }, source: "paper-dex" } },
  deepest_loss: { windows: [{ window_days: 7 }, { window_days: 30 }], why: "no value history is recorded, so a fall from a peak can't be worked out", window_days: 30, as_of: 1800000000000 },
  results_per_coin: { coins: {}, why: "no per-asset result is recorded in the books", window_days: 90, as_of: 1800000000000 },
  at_risk: { why: "no resting-stop prices are in the books, so at-risk can't be worked out", as_of: 1800000000000 },
  deployed: { view: { usd: { amount: "99000000000", asset: "fiat:usd", decimals: 8 }, source: "paper-dex" }, window_days: 0, as_of: 1800000000000 },
} as never;

describe("figureCards", () => {
  test("six figures, each with a value line and its source", () => {
    const cards = figureCards(figs);
    expect(cards).toHaveLength(6);
    expect(cards.map((c) => c.key)).toEqual(["against_inflation", "win_rate", "deepest_loss", "results_per_coin", "at_risk", "deployed"]);
    for (const card of cards) {
      expect(card.source).toBeTruthy();
      expect(card.value).toBeTruthy();
    }
  });

  test("against_inflation carries the configured inflation rate and realized per window, scaled by the wire's own decimals", () => {
    const card = figureCards(figs).find((c) => c.key === "against_inflation")!;
    expect(card.inflationAnnualPct).toBe(3.0);
    expect(card.source).toContain("3.0% annual");
    expect(card.value).toContain("$120.00");
    expect(card.value).toContain("$200.00");
    expect(card.value).toContain("0.25%");
    expect(card.value).not.toContain("0.246575342465754");
  });

  test("every card carries the figure's as_of (never a hardcoded scale)", () => {
    const cards = figureCards(figs);
    for (const card of cards) expect(card.asOf).toBe(1800000000000);
  });

  test("win_rate carries the decided count and the rate", () => {
    const card = figureCards(figs).find((c) => c.key === "win_rate")!;
    expect(card.value).toContain("70.0%");
    expect(card.value).toContain("7");
  });

  test("a figure the books cannot work out says why, never a value", () => {
    const card = figureCards(figs).find((c) => c.key === "results_per_coin")!;
    expect(card.why).toContain("no per-asset result");
    const deployed = figureCards(figs).find((c) => c.key === "deployed")!;
    expect(deployed.value).toContain("990.00 fiat:usd");
    expect(deployed.source).toBe("paper-dex");
  });
});
