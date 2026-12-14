/* Made by packages/spec/build.ts from schemas/tool.mark.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolMarkOutput {
  /**
   * The mark price, a decimal string.
   */
  mark: string;
  /**
   * The index price. `null` if the venue has none.
   */
  index: string | null;
  /**
   * The time this was true.
   */
  as_of: number;
}
