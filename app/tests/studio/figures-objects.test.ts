// Final review OBJECT 2 (six figures): no "(CPI-U reference)" fabrication,
// no holdings USD presented as a value for an uncomputable figure (the host's
// `why` rules), and formatted inflation numbers instead of raw floats/atoms.
import { describe, expect, test } from "bun:test";
import { figureCards } from "@/components/organisms/six-figures";

const figs = {
  against_inflation: {
    windows: [
      { realized_usd: "120000000", annual_pct: 3.0, source: "no live index wired", inflation_pct: 0.24, window_days: 30 },
      { realized_usd: "200000000", annual_pct: 3.0, source: "no live index wired", inflation_pct: 0.73, window_days: 90 },
    ],
    annual_pct: 3.0,
    source: "default constant (3.0% annual) — no live index wired",
    proration: "simple",
    window_days: 30,
  },
  win_rate: { wins: 7, losses: 3, breakeven: 1, decided: 10, rate: 0.7, window_days: 90 },
  deepest_loss: { windows: [{ window_days: 7 }, { window_days: 30 }], why: "no value history is recorded, so a fall from a peak can't be worked out", window_days: 30 },
  results_per_coin: { coins: {}, why: "no per-asset result is recorded in the books", window_days: 90 },
  at_risk: { view: { usd: { amount: "9900000", asset: "fiat:usd", decimals: 6 }, source: "paper-dex" }, why: "no resting-stop prices are in the books, so at-risk can't be worked out" },
  deployed: { view: { usd: { amount: "9900000", asset: "fiat:usd", decimals: 6 }, source: "paper-dex" }, window_days: 0 },
} as never;

describe("figureCards objects", () => {
  test("no CPI-U label is claimed — the source is the host's constant and rate", () => {
    const card = figureCards(figs).find((c) => c.key === "against_inflation")!;
    expect(card.source).toContain("no live index wired");
    expect(card.inflationAnnualPct).toBe(3.0);
  });

  test("at_risk and deepest_loss show the why, never the holdings", () => {
    const risk = figureCards(figs).find((c) => c.key === "at_risk")!;
    const loss = figureCards(figs).find((c) => c.key === "deepest_loss")!;
    expect(risk.why).toContain("no resting-stop prices");
    expect(risk.value).toContain("no resting-stop prices");
    expect(risk.value).not.toContain("9.90");
    expect(loss.why).toContain("no value history");
    expect(loss.value).toContain("no value history");
    expect(loss.value).not.toContain("9.90");
  });

  test("inflation numbers formatted, not raw floats or atoms", () => {
    const card = figureCards(figs).find((c) => c.key === "against_inflation")!;
    expect(card.value).not.toContain("120000000");
    expect(card.value).toContain("0.24%");
  });
});
