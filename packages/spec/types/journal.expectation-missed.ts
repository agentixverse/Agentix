/* Made by packages/spec/build.ts from schemas/journal.expectation-missed.schema.json. Don't edit: run `bun run build` there. */

export interface JournalExpectationMissed {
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
  type: "expectation.missed";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    measure: "slippage_bps" | "fill_seconds" | "unfilled_pct" | "stop_resting_seconds" | "bar_late_seconds";
    /**
     * Null when a measure in seconds had no value by its limit (expectations rule 6).
     */
    value: number | null;
    normal: number;
    limit: number;
    by: "limit" | "runs";
    drifts?: number;
    on_miss: "note" | "issue" | "wake";
  };
}
