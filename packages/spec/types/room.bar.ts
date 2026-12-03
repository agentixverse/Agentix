/* Made by packages/spec/build.ts from schemas/room.bar.schema.json. Don't edit: run `bun run build` there. */

/**
 * One candle over one interval, with its open time. Plain numbers. The room's body is a list of them, newest first.
 */
export interface RoomBar {
  /**
   * The bar's open time, in epoch ms.
   */
  time: number;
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
  /**
   * Marks made-up data.
   */
  simulated?: boolean;
}
