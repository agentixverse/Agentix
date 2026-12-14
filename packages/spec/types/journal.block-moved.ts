/* Made by packages/spec/build.ts from schemas/journal.block-moved.schema.json. Don't edit: run `bun run build` there. */

export interface JournalBlockMoved {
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
  type: "block.moved";
  content: BlockMoved;
}
export interface BlockMoved {
  /**
   * The block's number, such as `1.3a`.
   */
  block: string;
  /**
   * The block's stable id.
   */
  id?: string;
  /**
   * The node's state before this change.
   */
  from: "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";
  /**
   * The node's state after this change.
   */
  to: "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";
}
