import { describe, expect, test } from "bun:test";

import { formatUsd } from "../src/components/organisms/dashboard-widgets";
import { figureUsd, type Figures } from "../src/api/hooks/use-figures";

/**
 * W1-S3b: the dashboard Portfolio Value must read the host's own total,
 * `figures.deployed.view.usd` — never a client-side sum, and never the figure
 * object itself. Fixture is in the host's shape (what `GET /sectors/1/figures`
 * actually returns on sector 1): `deployed.view.usd.amount = "1100000000000"`
 * at 8 decimals = $11,000.00.
 */
const AS_OF = 1_700_000_000_000;

const view = {
  usd: { amount: "1100000000000", asset: "fiat:usd", decimals: 8 },
  as_of: AS_OF,
  source: "paper-dex",
  coverage: { priced: ["fiat:usd", "paper:usdc"], unpriced: [] as { asset: string; why: string }[] },
};

const figures: Figures = {
  against_inflation: {
    windows: [
      { view, as_of: AS_OF, window_days: 30, why: "no starting equity is recorded", annual_pct: 3, source: "default constant (3.0% annual) — no live index wired", proration: "simple", inflation_pct: 0.2465753424657534, realized_usd: { amount: "0", asset: "fiat:usd", decimals: 8 } },
      { view, as_of: AS_OF, window_days: 90, why: "no starting equity is recorded", annual_pct: 3, source: "default constant (3.0% annual) — no live index wired", proration: "simple", inflation_pct: 0.7397260273972602, realized_usd: { amount: "0", asset: "fiat:usd", decimals: 8 } },
    ],
    annual_pct: 3,
    source: "default constant (3.0% annual) — no live index wired",
    proration: "simple",
    as_of: AS_OF,
    window_days: 30,
  },
  win_rate: { view, as_of: AS_OF, window_days: 90, wins: 0, losses: 0, breakeven: 29, decided: 0, rate: null, why: "no decided missions in the window" },
  deepest_loss: { windows: [{ view, as_of: AS_OF, window_days: 7 }, { view, as_of: AS_OF, window_days: 30 }], why: "no value history is recorded", as_of: AS_OF, window_days: 30 },
  results_per_coin: { coins: {}, as_of: AS_OF, window_days: 90, why: "no per-asset result is recorded in the books" },
  at_risk: { view, as_of: AS_OF, window_days: 0, why: "no resting-stop prices are in the books" },
  deployed: { view, as_of: AS_OF, window_days: 0 },
};

const shown = (usd: number | null): string => (usd !== null ? formatUsd(usd) : "$0.00");

describe("figures money wiring (W1-S3b)", () => {
  test("host-shaped fixture gives the Portfolio Value $11,000.00", () => {
    expect(shown(figureUsd(figures, "deployed"))).toBe("$11,000.00");
  });

  test("the same host total reaches Open Risk through at_risk", () => {
    expect(shown(figureUsd(figures, "at_risk"))).toBe("$11,000.00");
  });

  test("missing figures still fall back to $0.00", () => {
    expect(shown(figureUsd(null, "deployed"))).toBe("$0.00");
  });
});
