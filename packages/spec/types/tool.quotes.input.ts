/* Made by packages/spec/build.ts from schemas/tool.quotes.input.schema.json. Don't edit: run `bun run build` there. */

/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets1 = readonly (string | AListOfAssets1)[];
/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets = readonly (string | AListOfAssets1)[];

export interface ToolQuotesInput {
  /**
   * The asset pairs to price in one batch.
   */
  lists: AListOfAssets[];
  /**
   * A past time, in epoch ms. Left out, it means now.
   */
  at?: number;
  /**
   * Optional thread-side ticker cache TTL hint, in ms.
   */
  ttl_ms?: number;
}
