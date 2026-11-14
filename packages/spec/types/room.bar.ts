/* Made by packages/spec/build.ts from schemas/room.bar.schema.json. Don't edit: run `bun run build` there. */

/**
 * One candle over one interval. Plain numbers.
 */
export interface RoomBar {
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
