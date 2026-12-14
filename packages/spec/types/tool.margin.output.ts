/* Made by packages/spec/build.ts from schemas/tool.margin.output.schema.json. Don't edit: run `bun run build` there. */

export type ToolMarginOutput = BaseLots | Notional;

/**
 * Phoenix-style: tiers indexed by position size in base lots, with market risk factors deriving the thresholds.
 */
export interface BaseLots {
  /**
   * `base_lots`: tiers are indexed by base lots.
   */
  unit: "base_lots";
  /**
   * Decimal places of one base lot (the market's `baseLotsDecimals`).
   */
  base_lot_decimals: number;
  /**
   * Decimal places of the quote asset.
   */
  quote_decimals: number;
  /**
   * Market risk factors, in basis points of the notional.
   */
  risk_factors: {
    /**
     * Maintenance margin in basis points of the notional (the market's `f_maintenance`).
     */
    maintenance_bps: number;
    /**
     * Cancel margin in basis points, when the venue declares one.
     */
    cancel_bps?: number;
    /**
     * Backstop threshold in basis points, when the venue declares one.
     */
    backstop_bps?: number;
    /**
     * Discount applied to positive unrealized PnL in basis points, when the venue declares one.
     */
    upnl_discount_bps?: number;
  };
  /**
   * Leverage tiers by position size in base lots, smallest first.
   *
   * @minItems 1
   */
  tiers: [
    {
      /**
       * Upper bound of this tier in base lots, as a whole number in a string.
       */
      up_to_base_lots: string;
      /**
       * The most leverage allowed at this size.
       */
      max_leverage: number;
      /**
       * Maintenance margin rate at this tier, as a fraction of the notional.
       */
      maintenance_rate: number;
      /**
       * Deduction at this tier, when the venue's formula has one. Phoenix has none: the whole position re-margins on tier crossing.
       */
      deduction?: number;
    },
    ...{
      /**
       * Upper bound of this tier in base lots, as a whole number in a string.
       */
      up_to_base_lots: string;
      /**
       * The most leverage allowed at this size.
       */
      max_leverage: number;
      /**
       * Maintenance margin rate at this tier, as a fraction of the notional.
       */
      maintenance_rate: number;
      /**
       * Deduction at this tier, when the venue's formula has one. Phoenix has none: the whole position re-margins on tier crossing.
       */
      deduction?: number;
    }[]
  ];
}
/**
 * CEX-style: tiers indexed by position notional in USD.
 */
export interface Notional {
  /**
   * `notional`: tiers are indexed by USD notional.
   */
  unit: "notional";
  /**
   * Leverage tiers by USD notional, smallest first.
   *
   * @minItems 1
   */
  tiers: [
    {
      /**
       * Upper bound of this tier in USD notional.
       */
      up_to: number;
      /**
       * Maintenance margin rate at this tier, as a fraction of the notional.
       */
      maintenance_rate: number;
      /**
       * Deduction at this tier: subtracted in the liquidation formula.
       */
      deduction?: number;
      /**
       * The most leverage allowed at this size.
       */
      max_leverage: number;
    },
    ...{
      /**
       * Upper bound of this tier in USD notional.
       */
      up_to: number;
      /**
       * Maintenance margin rate at this tier, as a fraction of the notional.
       */
      maintenance_rate: number;
      /**
       * Deduction at this tier: subtracted in the liquidation formula.
       */
      deduction?: number;
      /**
       * The most leverage allowed at this size.
       */
      max_leverage: number;
    }[]
  ];
}
