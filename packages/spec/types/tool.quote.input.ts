/* Made by packages/spec/build.ts from schemas/tool.quote.input.schema.json. Don't edit: run `bun run build` there. */

/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets1 = readonly (string | AListOfAssets1)[];
/**
 * The list.
 */
export type AListOfAssets = readonly (string | AListOfAssets1)[];

export interface ToolQuoteInput {
  assets: AListOfAssets;
  /**
   * A past time, in epoch ms. Left out, it means now.
   */
  at?: number;
  /**
   * The quantity to price, for a venue where the price depends on it.
   */
  size?: string;
}
