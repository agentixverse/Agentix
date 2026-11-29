/* Made by packages/spec/build.ts from schemas/tool.quotes.output.schema.json. Don't edit: run `bun run build` there. */

/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets1 = readonly (string | AListOfAssets1)[];
/**
 * The requested list.
 */
export type AListOfAssets = readonly (string | AListOfAssets1)[];

export interface ToolQuotesOutput {
  /**
   * One entry per requested asset list, in order.
   */
  items: {
    assets: AListOfAssets;
    quote?: Quote;
    /**
     * Why this list could not be priced.
     */
    error?: string;
  }[];
}
/**
 * The quote when available.
 */
export interface Quote {
  /**
   * A decimal string. `null` for an empty side.
   */
  bid: string | null;
  /**
   * A decimal string. `null` if unknown.
   */
  bid_size?: string | null;
  /**
   * A decimal string. `null` for an empty side.
   */
  ask: string | null;
  /**
   * A decimal string. `null` if unknown.
   */
  ask_size?: string | null;
  /**
   * Required. The time this was true at the venue, in epoch ms.
   */
  as_of: number;
  /**
   * Echoed when asked.
   */
  size?: string;
  /**
   * `true` when the market isn't trading.
   */
  closed?: boolean;
  /**
   * Marks made-up data.
   */
  simulated?: boolean;
}
