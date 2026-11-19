/* Made by packages/spec/build.ts from schemas/journal.expectation-drifted.schema.json. Don't edit: run `bun run build` there. */

export interface JournalExpectationDrifted {
  id: number;
  sector_id: number;
  /**
   * The mission it belongs to, or null.
   */
  mission_id: number | null;
  /**
   * The deployment it is about while fitting, or null.
   */
  deployment_id: number | null;
  /**
   * Its order in its sector.
   */
  seq: number;
  /**
   * Epoch ms.
   */
  at: number;
  /**
   * Epoch ms.
   */
  visible_at: number;
  /**
   * Who wrote it, as `{ kind }`, with `id` for a thread.
   */
  by: {
    kind: "thread" | "composer" | "scout" | "compliance" | "door" | "policy" | "user" | "host";
    id?: string;
  };
  /**
   * The id of what led to it, or null.
   */
  cause: string | null;
  type: "expectation.drifted";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    measure: "slippage_bps" | "fill_seconds" | "unfilled_pct" | "stop_resting_seconds" | "bar_late_seconds";
    value: number;
    normal: number;
    limit: number;
  };
}
