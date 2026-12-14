/* Made by packages/spec/build.ts from schemas/composer.refusal.schema.json. Don't edit: run `bun run build` there. */

/**
 * One reason the composer's check refuses a strategy file: the block it names, the JSON Pointer to the part refused, and why. Each entry of composer.check's `refusals` is one of these. Written by hand as JSON Schema, not generated from a zod shape.
 */
export interface ComposerRefusal {
  /**
   * The node's id or tree number (such as `entry_buy` or `1.2`), or null for the file's top.
   */
  block: string | null;
  /**
   * A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`. Empty for a file that isn't JSON.
   */
  pointer: string;
  /**
   * A stable code for the cause, listed on /reference/composer/codes.
   */
  code: string;
  /**
   * Why, in plain words.
   */
  reason: string;
}
