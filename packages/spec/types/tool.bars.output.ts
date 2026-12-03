/* Made by packages/spec/build.ts from schemas/tool.bars.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolBarsOutput {
  /**
   * Items, newest first.
   */
  items: {
    /**
     * When it was true at its source, in epoch ms.
     */
    time: number;
    /**
     * When the thread could first know it. Left out when it is the same as `time`. A replay hands items over in this order.
     */
    visible_at?: number;
    body: ABar;
  }[];
  /**
   * The exclusive to of the next page, when more items remain; omitted on the last page.
   */
  next?: number;
  /**
   * `true` when the bars are made up.
   */
  simulated?: boolean;
}
/**
 * One candle over one interval. Plain numbers.
 */
export interface ABar {
  /**
   * The first price over the interval.
   */
  open: number;
  /**
   * The highest price.
   */
  high: number;
  /**
   * The lowest price.
   */
  low: number;
  /**
   * The last price.
   */
  close: number;
  /**
   * The volume traded. `null` when the venue reports no trade sizes; a test then doesn't cap fills by volume, and says so.
   */
  volume: number | null;
}
