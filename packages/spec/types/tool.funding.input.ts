/* Made by packages/spec/build.ts from schemas/tool.funding.input.schema.json. Don't edit: run `bun run build` there. */

/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets1 = readonly (string | AListOfAssets1)[];
/**
 * The list.
 */
export type AListOfAssets = readonly (string | AListOfAssets1)[];

export interface ToolFundingInput {
  assets: AListOfAssets;
  /**
   * The range's start.
   */
  from: number;
  /**
   * The range's end.
   */
  to: number;
}
