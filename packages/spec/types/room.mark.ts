/* Made by packages/spec/build.ts from schemas/room.mark.schema.json. Don't edit: run `bun run build` there. */

export interface RoomMark {
  /**
   * The mark price, a decimal string.
   */
  mark: string;
  /**
   * The index price. `null` if the venue has none.
   */
  index: string | null;
  /**
   * The time this was true at the venue, in epoch ms.
   */
  as_of: number;
  /**
   * Marks made-up data.
   */
  simulated?: boolean;
}
