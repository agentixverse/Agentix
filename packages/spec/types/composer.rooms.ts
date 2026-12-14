/* Made by packages/spec/build.ts from schemas/composer.rooms.schema.json. Don't edit: run `bun run build` there. */

/**
 * What load gives back.
 */
export interface ComposerRooms {
  /**
   * Every room to join. `clock.1s` is always among them.
   */
  rooms: {
    /**
     * The room's full name, its assets joined in, such as `market.binance.binance:SOL-binance:USDT.bar.1h`.
     */
    room: string;
    /**
     * How many items to ask for: the longest any connection on it wants.
     */
    last: number;
  }[];
  /**
   * Why the file can't run here, when it can't: a group that runs `each` (6.6b's copies, after spike 3) or a connection that waits `all`. Its rooms are not joined.
   */
  refused?: string[];
}
