/* Made by packages/spec/build.ts from schemas/composer.threshold.schema.json. Don't edit: run `bun run build` there. */

/**
 * True, false, or can't say.
 */
export interface ComposerThreshold {
  /**
   * `true`, `false`, or `cant_say` when a fact is missing or the formula errs.
   */
  result: boolean | "cant_say";
  /**
   * Why it can't say.
   */
  reason?: string;
}
