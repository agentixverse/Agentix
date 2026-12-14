/* Made by packages/spec/build.ts from schemas/tool.instruments.input.schema.json. Don't edit: run `bun run build` there. */

/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets1 = readonly (string | AListOfAssets1)[];
/**
 * Optional asset list to resolve a single instrument on demand.
 */
export type AListOfAssets = readonly (string | AListOfAssets1)[];

export interface ToolInstrumentsInput {
  assets?: AListOfAssets;
}
