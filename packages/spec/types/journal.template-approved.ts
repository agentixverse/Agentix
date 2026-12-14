/* Made by packages/spec/build.ts from schemas/journal.template-approved.schema.json. Don't edit: run `bun run build` there. */

export interface JournalTemplateApproved {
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
  type: "template.approved";
  /**
   * A proposal that was approved, and the version it saved.
   */
  content: {
    /**
     * The id of the `template.proposed` entry that was approved.
     */
    proposal_id: number;
    /**
     * The new template version, which is the saved file's hash.
     */
    version: string;
    /**
     * The saved file's hash.
     */
    hash: string;
  };
}
