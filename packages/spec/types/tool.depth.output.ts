/* Made by packages/spec/build.ts from schemas/tool.depth.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolDepthOutput {
  /**
   * A list of `[price, size]`, best price first. Decimal strings, as in a quote.
   */
  bids: [string, string][];
  /**
   * A list of `[price, size]`, best price first. Decimal strings, as in a quote.
   */
  asks: [string, string][];
  /**
   * The time this was true at the venue, in epoch ms.
   */
  as_of: number;
  /**
   * Marks made-up data.
   */
  simulated?: boolean;
}
