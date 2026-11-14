/* Made by packages/spec/build.ts from schemas/tool.bars.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolBarsOutput {
  /**
   * Closed bars, oldest first. Each is an item of the bar room, with the same `id`.
   */
  items: {
    /**
     * Unique in its room, chosen by the thread. A closed bar's id is its open time.
     */
    id: string;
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
   * The `from` of the next page, when the range is too long for one answer. Left out on the last page.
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
   * The volume traded.
   */
  volume: number;
}
