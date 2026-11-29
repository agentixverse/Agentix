/* Made by packages/spec/build.ts from schemas/composer.order-handle.schema.json. Don't edit: run `bun run build` there. */

/**
 * Live Door logical order handle returned by `<orb>.trade`.
 */
export interface ComposerOrderHandle {
  /**
   * Door logical order handle, stable across atomic cancel+replace.
   */
  handle: string;
  /**
   * Mission trade identifier.
   */
  trade_id: string;
  state: "filled" | "resting" | "cancelled" | "rejected";
  /**
   * Average fill price, or null while resting.
   */
  price: number | null;
  /**
   * Net filled base quantity (0 while resting).
   */
  qty: number;
  /**
   * Active resting stop or take-profit trigger price, or null for market orders.
   */
  trigger_price: number | null;
  /**
   * Fractional adverse slippage versus signal reference price.
   */
  slippage: number | null;
  /**
   * Fee valued in USD, or null if unpriced.
   */
  fee_usd: number | null;
  /**
   * Epoch milliseconds of fill or venue acceptance.
   */
  at: number;
}
