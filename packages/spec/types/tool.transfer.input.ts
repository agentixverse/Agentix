/* Made by packages/spec/build.ts from schemas/tool.transfer.input.schema.json. Don't edit: run `bun run build` there. */

export interface ToolTransferInput {
  /**
   * Its id. Asking again with the same id never acts twice. 32 characters or fewer.
   */
  action_id: string;
  amount: AnAmount;
  /**
   * A destination the user has allowed, by its name, with the address the door looked up. Whoever asks the door gives only the name.
   */
  to: {
    name: string;
    address: string;
  };
}
/**
 * What to move, with `amount` a whole number in a string. The asset is one the thread declared under `transfer.assets`.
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
