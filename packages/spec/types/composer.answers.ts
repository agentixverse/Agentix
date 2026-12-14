/* Made by packages/spec/build.ts from schemas/composer.answers.schema.json. Don't edit: run `bun run build` there. */

/**
 * The answers to a gather answer's calls.
 */
export interface ComposerAnswers {
  /**
   * One answer for each call of the gather answer. A call with no answer is one that gave none.
   */
  answers: (
    | {
        /**
         * The function connection that asked.
         */
        connection: string;
        /**
         * Milliseconds since the epoch: when the answer arrived, in the same clock as an item's time.
         */
        answered_at: number;
        output: unknown;
      }
    | {
        /**
         * The function connection that asked.
         */
        connection: string;
        /**
         * Milliseconds since the epoch: when the answer arrived, in the same clock as an item's time.
         */
        answered_at: number;
        /**
         * The tool's error, in place of an output.
         */
        error: {
          kind: string;
          message: string;
        };
      }
  )[];
}
