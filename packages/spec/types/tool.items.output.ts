/* Made by packages/spec/build.ts from schemas/tool.items.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolItemsOutput {
  /**
   * Items, newest first.
   */
  items: AnItem[];
  /**
   * The exclusive to of the next page, when more items remain; omitted on the last page.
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
   * When it was true at its source, in epoch ms.
   */
  time: number;
  /**
   * When the thread could first know it. Left out when it is the same as `time`. A replay hands items over in this order.
   */
  visible_at?: number;
  body: unknown;
}
