/* Made by packages/spec/build.ts from schemas/assets.schema.json. Don't edit: run `bun run build` there. */

/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets = readonly (string | AListOfAssets)[];
/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type Assets = readonly (string | AListOfAssets)[];
