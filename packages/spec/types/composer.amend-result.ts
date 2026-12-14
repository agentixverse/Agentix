/* Made by packages/spec/build.ts from schemas/composer.amend-result.schema.json. Don't edit: run `bun run build` there. */

/**
 * Standardized output of `<orb>.amend` (native amend or atomic cancel+replace).
 */
export interface ComposerAmendResult {
  handle: string;
  state: "resting" | "filled";
  trigger_price: number | null;
  price: number | null;
  at: number;
}
