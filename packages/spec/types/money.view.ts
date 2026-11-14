/* Made by packages/spec/build.ts from schemas/money.view.schema.json. Don't edit: run `bun run build` there. */

export interface MoneyView {
  usd: AnAmount;
  /**
   * The oldest price it used.
   */
  as_of: number;
  /**
   * Your price source.
   */
  source: string;
  coverage: {
    /**
     * The assets it priced.
     */
    priced: string[];
    /**
     * Each asset it couldn't price, with the reason.
     */
    unpriced: {
      asset: string;
      why: string;
    }[];
  };
  /**
   * The market is closed, so an older price stands.
   */
  closed?: true;
}
/**
 * The sum of what was priced only. Nothing unpriced is counted.
 */
export interface AnAmount {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
