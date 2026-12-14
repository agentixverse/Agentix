/* Made by packages/spec/build.ts from schemas/journal.policy-changed.schema.json. Don't edit: run `bun run build` there. */

export interface JournalPolicyChanged {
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
  type: "policy.changed";
  content: {
    scope:
      | {
          kind: "tradespace";
        }
      | {
          kind: "sector" | "orb";
          id: number;
        };
    policy: unknown;
  };
}
