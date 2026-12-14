/* Made by packages/spec/build.ts from schemas/journal.mission-started.schema.json. Don't edit: run `bun run build` there. */

export interface JournalMissionStarted {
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
  type: "mission.started";
  content: {
    deployment_id: number;
    /**
     * The strategy's version.
     */
    version: string;
    /**
     * Each trade connection's orb.
     */
    lane: {
      [k: string]: number;
    };
    /**
     * The deployment's approved wiring hash at mission start.
     */
    approval_hash?: string;
  };
}
