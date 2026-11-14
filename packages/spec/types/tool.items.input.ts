/* Made by packages/spec/build.ts from schemas/tool.items.input.schema.json. Don't edit: run `bun run build` there. */

export interface ToolItemsInput {
  /**
   * One of the thread's topics.
   */
  topic: string;
  /**
   * The range's start. Required. It applies to `visible_at`.
   */
  from: number;
  /**
   * The range's end. Required. It applies to `visible_at`.
   */
  to: number;
}
