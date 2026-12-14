/* Made by packages/spec/build.ts from schemas/room.clock.schema.json. Don't edit: run `bun run build` there. */

export interface RoomClock {
  /**
   * The interval, as in the room's name: a whole number followed by `s`, `m`, `h`, `d` or `w`, such as `5s` or `15m`. Months aren't allowed, since a month has no one length.
   */
  interval: string;
  /**
   * The tick's time, in epoch ms.
   */
  time: number;
}
