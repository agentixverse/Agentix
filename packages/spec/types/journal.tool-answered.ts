/* Made by packages/spec/build.ts from schemas/journal.tool-answered.schema.json. Don't edit: run `bun run build` there. */

export interface JournalToolAnswered {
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
  type: "tool.answered";
  content: {
    connection: string;
    tool: string;
    input: unknown;
    answer: unknown;
    /**
     * Execution provenance stamped at the host boundary with distinct outcome variants.
     */
    provenance?:
      | {
          authority: "door" | "bus";
          outcome: "host_refused";
          handle: string;
          operation: string;
          request_id: string;
        }
      | {
          authority: "bus";
          outcome: "dispatched";
          handle: string;
          operation: string;
          instance_id: number;
          release_hash: string;
          orb_id: number | null;
          request_id: string;
        }
      | {
          authority: "door";
          outcome: "paper_executed";
          handle: string;
          operation: string;
          instance_id: number;
          release_hash: string;
          orb_id: number | null;
          request_id: string;
        }
      | {
          authority: "door";
          outcome: "venue_dispatched";
          handle: string;
          operation: string;
          instance_id: number;
          release_hash: string;
          orb_id: number | null;
          request_id: string;
        };
  };
}
