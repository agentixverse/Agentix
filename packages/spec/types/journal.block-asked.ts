/* Made by packages/spec/build.ts from schemas/journal.block-asked.schema.json. Don't edit: run `bun run build` there. */

export interface JournalBlockAsked {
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
  type: "block.asked";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    title?: string;
    directions?: string;
    values: {
      [k: string]: unknown;
    };
    /**
     * Epoch ms.
     */
    deadline: number;
    to: "scout" | "user";
    /**
     * The block's stable id.
     */
    id?: string;
  };
}
