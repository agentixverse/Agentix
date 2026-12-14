/* Made by packages/spec/build.ts from schemas/policy.schema.json. Don't edit: run `bun run build` there. */

export type Policy = TradespacePolicy | SectorPolicy | OrbPolicy;

/**
 * The rules across every live sector (docs/reference/laws/policy.mdx). Read as the first layer every decision passes.
 */
export interface TradespacePolicy {
  /**
   * Snippets of code over the live sectors, together. Paper sectors don't count (docs/reference/laws/policy.mdx).
   */
  thresholds?: AThreshold[];
  max_at_risk_usd?: ALimitInUSDWholeAt8Places;
}
/**
 * A snippet of code over the layer's facts. Violated is a breach: which kill it raises is its effect (docs/reference/laws/kill-switch.mdx).
 */
export interface AThreshold {
  /**
   * Its name; how it appears in refusals and kills.
   */
  id: string;
  /**
   * The CEL expression over the layer's facts.
   */
  code: string;
  /**
   * The level of kill a breach raises.
   */
  effect: "reduce" | "flatten";
}
/**
 * At most this much across every live sector may be at risk at once, in USD. Paper sectors don't count.
 */
export interface ALimitInUSDWholeAt8Places {
  /**
   * The unit; fiat:usd, the one unit every trade measures in.
   */
  asset: "fiat:usd";
  /**
   * Whole units of 1e-8 USD, never a fraction.
   */
  amount: string;
}
/**
 * The rules a sector keeps (docs/reference/laws/policy.mdx). Every layer the door reads must pass.
 */
export interface SectorPolicy {
  /**
   * The most missions open in this sector at once.
   */
  max_open_missions?: number;
  /**
   * The most trades in one run.
   */
  max_trades_per_run?: number;
  /**
   * The most trades started today, on the orb or the sector.
   */
  max_trades_per_day?: number;
  max_out_per_day?: ALimitInUSDWholeAt8Places1;
  reserve_floor_usd?: ALimitInUSDWholeAt8Places2;
  /**
   * The modes this sector may open. Unset, any built mode the thread declares. Shorting is a mode of its own, so this is also where a short is allowed.
   *
   * @minItems 1
   */
  modes?: [string, ...string[]];
  /**
   * Snippets of code over the sector's facts; the reflex enforces them, on each close and fill.
   */
  thresholds?: AThreshold[];
  /**
   * What posts without you, in USD at 8 places. Unset, everything comes to you.
   */
  auto_approve_usd?: string;
  /**
   * A difference this small is posted and blocks nothing. Unset, any difference goes to suspense.
   */
  dust_usd?: string;
  /**
   * Each agent role's model budget in this sector, 200 a day by default (docs/reference/laws/policy.mdx).
   */
  model_calls_per_day?: number;
  /**
   * How much each expectation measure may wander for orders in this policy. Unset measures take the host default; a sector's are overridden by an orb's, then by an order block's `expect`.
   */
  expectations?: {
    slippage_bps?: ARange;
    fill_seconds?: ARange;
    unfilled_pct?: ARange;
    stop_resting_seconds?: ARange;
    bar_late_seconds?: ARange;
  };
}
/**
 * The most money out today, in USD.
 */
export interface ALimitInUSDWholeAt8Places1 {
  /**
   * The unit; fiat:usd, the one unit every trade measures in.
   */
  asset: "fiat:usd";
  /**
   * Whole units of 1e-8 USD, never a fraction.
   */
  amount: string;
}
/**
 * The least free money the sector keeps, in USD at 8 places (docs/reference/laws/policy.mdx). An entry is refused when, with its cost counted at 1% above the price, the sector's free money in USD would fall below this floor.
 */
export interface ALimitInUSDWholeAt8Places2 {
  /**
   * The unit; fiat:usd, the one unit every trade measures in.
   */
  asset: "fiat:usd";
  /**
   * Whole units of 1e-8 USD, never a fraction.
   */
  amount: string;
}
/**
 * How much one expectation measure may wander: at most `normal` is met, then it drifts, and past `limit` it is missed. (composer/expectations.3)
 */
export interface ARange {
  /**
   * The most the measure may be and still be met, in the measure's unit.
   */
  normal: number;
  /**
   * The most it may be at all. Past it, the expectation is missed. `normal` ≤ `limit`.
   */
  limit: number;
  /**
   * What a miss does: `note` writes it in the journal only; `issue` also opens an issue; `wake` also wakes the mission's scout.
   */
  on_miss?: "note" | "issue" | "wake";
  runs?: {
    of: number;
    drifted: number;
  };
}
/**
 * The finer rules one orb keeps, on top of its sector's (docs/concepts/policy.mdx).
 */
export interface OrbPolicy {
  /**
   * The lists this orb may open, if you limit it.
   */
  assets?: [string, string][];
  max_per_trade?: ALimitInUSDWholeAt8Places3;
  max_position?: ALimitInUSDWholeAt8Places4;
  /**
   * The most trades started today on this orb.
   */
  max_trades_per_day?: number;
  max_out_per_day?: ALimitInUSDWholeAt8Places5;
  /**
   * How much each expectation measure may wander for orders in this policy. Unset measures take the host default; a sector's are overridden by an orb's, then by an order block's `expect`.
   */
  expectations?: {
    slippage_bps?: ARange;
    fill_seconds?: ARange;
    unfilled_pct?: ARange;
    stop_resting_seconds?: ARange;
    bar_late_seconds?: ARange;
  };
}
/**
 * The most one trade may cost, in USD.
 */
export interface ALimitInUSDWholeAt8Places3 {
  /**
   * The unit; fiat:usd, the one unit every trade measures in.
   */
  asset: "fiat:usd";
  /**
   * Whole units of 1e-8 USD, never a fraction.
   */
  amount: string;
}
/**
 * The most the orb's committed positions may cost, in USD.
 */
export interface ALimitInUSDWholeAt8Places4 {
  /**
   * The unit; fiat:usd, the one unit every trade measures in.
   */
  asset: "fiat:usd";
  /**
   * Whole units of 1e-8 USD, never a fraction.
   */
  amount: string;
}
/**
 * The most money out today on this orb, in USD.
 */
export interface ALimitInUSDWholeAt8Places5 {
  /**
   * The unit; fiat:usd, the one unit every trade measures in.
   */
  asset: "fiat:usd";
  /**
   * Whole units of 1e-8 USD, never a fraction.
   */
  amount: string;
}
