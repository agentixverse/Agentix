/* Made by packages/spec/build.ts from schemas/tool.instruments.output.schema.json. Don't edit: run `bun run build` there. */

export type ToolInstrumentsOutput = InstrumentList | AnInstrument | NotFound;
/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets1 = readonly (string | AListOfAssets1)[];
/**
 * The list.
 */
export type AListOfAssets = readonly (string | AListOfAssets1)[];
export type InstrumentList = AnInstrument[];
export type NotFound = null;

export interface AnInstrument {
  assets: AListOfAssets;
  /**
   * Its shown name. Nothing reads it.
   */
  display: string;
  /**
   * What it is.
   */
  kind: "spot" | "perp" | "future" | "option" | "pool" | "outcome";
  /**
   * The list's first part.
   */
  base: string;
  /**
   * The list's second part.
   */
  quote: string;
  /**
   * The decimals the venue writes `quote` in: what it is paid and charged in, and a `quote_qty`.
   */
  quote_decimals: number;
  /**
   * What profit and loss are paid in. For spot and a pool, the quote.
   */
  settle: string;
  /**
   * What its prices are in. Usually the quote. A Deribit option is `ETH/USD`, with a strike in dollars and a price in ETH.
   */
  price_asset: string;
  /**
   * The asset `qty` counts. For spot and a pool, the base. For a contract, `contract:<assets>`.
   */
  qty_asset: string;
  /**
   * The decimals the venue writes `qty_asset` in: its fills, its balances, and the amount the door sends.
   */
  qty_decimals: number;
  /**
   * What one unit of `qty` is. On Binance's ETH perpetual, one contract is `"1"` ETH; on Deribit's, settled in the coin, `"1"` US dollar. For spot, `"1"` of the base.
   */
  contract_size: string;
  /**
   * The asset `contract_size` is counted in.
   */
  contract_asset: string;
  /**
   * When a future or option expires, or an outcome resolves, in epoch ms.
   */
  expiry?: number;
  /**
   * An option's strike.
   */
  strike?: string;
  /**
   * An option's right.
   */
  right?: "call" | "put";
  /**
   * The venue's own limit: the smallest step of a quantity.
   */
  lot_step: string;
  /**
   * The venue's own limit: the smallest quantity.
   */
  min_qty: string;
  /**
   * The venue's own limit: the smallest value of an order.
   */
  min_notional?: string;
  /**
   * The venue's own limit: the smallest step of a price.
   */
  tick_size: string;
  /**
   * The venue's own limit: the most leverage.
   */
  max_leverage?: number;
}
