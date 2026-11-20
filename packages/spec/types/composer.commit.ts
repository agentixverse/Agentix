/* Made by packages/spec/build.ts from schemas/composer.commit.schema.json. Don't edit: run `bun run build` there. */

/**
 * Its state when the cycle began.
 */
export type BlockState = "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";
/**
 * Its state when the cycle committed.
 */
export type BlockState1 = "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";

/**
 * Save this, then send that.
 */
export interface ComposerCommit {
  /**
   * Save this, then send that: the host saves, sends, then calls `next`.
   */
  answer: "commit";
  save: unknown;
  /**
   * What to send once it is saved.
   */
  outbox: {
    /**
     * A hash of the mission, the block's address, the event's id and the try.
     */
    id: string;
    /**
     * The mission that asked.
     */
    mission: number;
    /**
     * The block's number, or `-` for a journal entry no block made.
     */
    block: string;
    /**
     * The connection that carries this ask (a trade connection, `scout`, or `journal`).
     */
    to: string;
    /**
     * The order, the message, or the entry. An `if`'s close (if rule 4) has the shape `close`.
     */
    body:
      | Close
      | {
          [k: string]: unknown;
        };
    /**
     * The block's stable id, when a block made this entry.
     */
    block_id?: string;
  }[];
  trace: TheTraceOfACycle;
  /**
   * The closes that failed three times in this cycle, for the host to raise as the kill `close_failed`. Left out when none failed.
   */
  close_failed?: {
    /**
     * The mission whose close failed.
     */
    mission: number;
    /**
     * The `if` that asked for the close.
     */
    block: string;
    /**
     * The id of the third try that failed. The close stays open in the mission's save.
     */
    ask: string;
    /**
     * How many tries were made: three.
     */
    tries: number;
    /**
     * The door's reason for the last failure, or its status.
     */
    reason: string;
  }[];
}
/**
 * A close an `if` asks the door for when its branch switches while the old branch holds a trade (if rule 4): one per coin the branch holds.
 */
export interface Close {
  /**
   * The number of the branch whose trades it closes.
   */
  close: string;
  /**
   * It sells everything those trades hold.
   */
  sell: "everything it holds";
  /**
   * The trades it closes: the ids the door gave the branch's order blocks on this coin, still open. Empty when the door gave no id.
   */
  trades: string[];
  coin?: unknown;
}
/**
 * The cycle's trace.
 */
export interface TheTraceOfACycle {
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
