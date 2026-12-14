/* Made by packages/spec/build.ts from schemas/tool.transfer.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolTransferOutput {
  /**
   * The same.
   */
  action_id: string;
  /**
   * `pending` while the venue or chain is still working.
   */
  state: "done" | "pending" | "rejected" | "not_found";
  moved?: AnAmount;
  /**
   * What the venue or network charged, or `null`.
   */
  fee?: AnAmount1 | null;
  /**
   * The venue's own id, or the transaction's hash.
   */
  reference?: string;
  /**
   * Whether it is made up.
   */
  simulated?: boolean;
  /**
   * When.
   */
  at?: number;
}
/**
 * What left the account.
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
