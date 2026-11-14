/* Made by packages/spec/build.ts from schemas/tool.items.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolItemsOutput {
  /**
   * A list of `{ id, time, visible_at, body }`.
   */
  items: AnItem[];
  /**
   * When present, the `from` of the next page.
   */
  next?: number;
  /**
   * Marks made-up data.
   */
  simulated?: boolean;
}
/**
 * One entry in a room's list.
 */
export interface AnItem {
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
  body: unknown;
}
