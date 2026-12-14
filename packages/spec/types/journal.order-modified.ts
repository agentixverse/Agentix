/* Made by packages/spec/build.ts from schemas/journal.order-modified.schema.json. Don't edit: run `bun run build` there. */

export interface JournalOrderModified {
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
  type: "order.modified";
  content: {
    /**
     * The block's number, such as `1.2`.
     */
    block: string;
    /**
     * The block's stable id.
     */
    id?: string;
    /**
     * The trade connection whose `out` modifiers changed the order.
     */
    connection: string;
    /**
     * The ask id sent to the door.
     */
    ask: string;
    asked: unknown;
    sent: unknown;
  };
}
