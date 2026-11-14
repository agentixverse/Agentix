/* Made by packages/spec/build.ts from schemas/tool.bars.input.schema.json. Don't edit: run `bun run build` there. */

/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets1 = readonly (string | AListOfAssets1)[];
/**
 * The list.
 */
export type AListOfAssets = readonly (string | AListOfAssets1)[];

export interface ToolBarsInput {
  assets: AListOfAssets;
  /**
   * One of the thread's `intervals`.
   */
  interval: string;
  /**
   * The range's start. Required.
   */
  from: number;
  /**
   * The range's end. Required.
   */
  to: number;
}
