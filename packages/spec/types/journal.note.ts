/* Made by packages/spec/build.ts from schemas/journal.note.schema.json. Don't edit: run `bun run build` there. */

export interface JournalNote {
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
  type: "note";
  /**
   * A note a strategy wrote with `sys.journal.note`: plain words, and the values it wants kept beside them.
   */
  content: {
    /**
     * The number of the block that wrote it, such as `1.3a`.
     */
    block: string;
    /**
     * That block's stable id.
     */
    id?: string;
    /**
     * What it says.
     */
    text: string;
    /**
     * Values kept with it, such as a price or a level.
     */
    fields?: {
      [k: string]: unknown;
    };
  };
}
