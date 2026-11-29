/* Made by packages/spec/build.ts from schemas/composer.cancel-result.schema.json. Don't edit: run `bun run build` there. */

/**
 * Standardized output of `<orb>.cancel`.
 */
export interface ComposerCancelResult {
  handle: string;
  state: "cancelled" | "filled";
  filled_qty: number;
  at: number;
}
