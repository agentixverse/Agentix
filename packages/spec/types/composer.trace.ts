/* Made by packages/spec/build.ts from schemas/composer.trace.schema.json. Don't edit: run `bun run build` there. */

/**
 * Its state when the cycle began.
 */
export type BlockState = "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";
/**
 * Its state when the cycle committed.
 */
export type BlockState1 = "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";

/**
 * The blocks that moved, and what the runtime said, for one event.
 */
export interface ComposerTrace {
  /**
   * The event this cycle took.
   */
  event: string;
  /**
   * One line for each block that moved in this cycle, in mission order and then tree order.
   */
  lines: {
    /**
     * The mission the block is in.
     */
    mission: number;
    /**
     * The block's number.
     */
    block: string;
    from: BlockState;
    to: BlockState1;
    /**
     * The block's stable id.
     */
    id?: string;
    /**
     * The coin word when the block is in a copy.
     */
    coin?: string;
  }[];
  /**
   * What the runtime said this cycle: a block that held and why, a group that ended, an answer that came too late, a connection that can't say.
   */
  notes: string[];
}
