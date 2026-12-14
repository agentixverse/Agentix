/* Made by packages/spec/build.ts from schemas/journal.block-failed.schema.json. Don't edit: run `bun run build` there. */

export interface JournalBlockFailed {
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
  type: "block.failed";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    error: {
      kind: string;
      code?: string;
      message: string;
    };
    /**
     * Who it went to: the scout, or `user` when the scout is down.
     */
    to: "scout" | "user";
    title?: string;
    directions?: string;
    /**
     * What it read, marked as evidence.
     */
    values: {
      [k: string]: unknown;
    };
    /**
     * The block's stable id.
     */
    id?: string;
  };
}
