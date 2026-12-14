/* Made by packages/spec/build.ts from schemas/tool.cancel.output.schema.json. Don't edit: run `bun run build` there. */

/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets1 = readonly (string | AListOfAssets1)[];
/**
 * The list the venue says it traded. The door checks it against what it sent.
 */
export type AListOfAssets = readonly (string | AListOfAssets1)[];

/**
 * What a thread says about an action.
 */
export interface ToolCancelOutput {
  /**
   * The same.
   */
  action_id: string;
  /**
   * Where the order is.
   */
  state: "filled" | "cancelled" | "rejected" | "resting" | "not_found";
  filled?: AnAmount;
  /**
   * The fill's price.
   */
  price?: string;
  fee?: AnAmount1;
  pnl?: AnAmount2;
  /**
   * What it moved.
   */
  moved?: AnAmount3[];
  /**
   * Whether it is made up.
   */
  simulated?: boolean;
  /**
   * When.
   */
  at?: number;
  /**
   * Why, in the venue's words, for an order it rejected.
   */
  reason?: string;
  /**
   * The side the venue says it traded. The door checks it against what it sent.
   */
  side?: string;
  assets?: AListOfAssets;
  /**
   * What a simulated fill was priced from, such as the bar or the quote, for the record.
   */
  basis?: {
    [k: string]: unknown;
  };
  /**
   * A simulated stop that filled past its trigger, because the price gapped over it.
   */
  gap?: boolean;
}
/**
 * The running total.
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
/**
 * The fill's fee.
 */
export interface AnAmount1 {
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
/**
 * The fill's profit or loss.
 */
export interface AnAmount2 {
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
export interface AnAmount3 {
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
