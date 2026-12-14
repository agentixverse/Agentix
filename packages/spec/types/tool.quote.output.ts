/* Made by packages/spec/build.ts from schemas/tool.quote.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolQuoteOutput {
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
