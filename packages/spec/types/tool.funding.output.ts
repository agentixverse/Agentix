/* Made by packages/spec/build.ts from schemas/tool.funding.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolFundingOutput {
  /**
   * The next rate: `rate`, `at`, `interval_ms`.
   */
  next: {
    rate: string;
    /**
     * `null` where funding accrues all the time.
     */
    at: number | null;
    /**
     * Epoch ms.
     */
    interval_ms: number;
  };
  /**
   * A list of `{ rate, at }`.
   */
  past: {
    rate: string;
    /**
     * Epoch ms.
     */
    at: number;
  }[];
}
