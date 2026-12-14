/* Made by packages/spec/build.ts from schemas/composer.answer.schema.json. Don't edit: run `bun run build` there. */

/**
 * Idle, gather these tool answers, save this and then send that, or refuse a commit too large to save.
 */
export type ComposerAnswer = Idle | Gather | Commit | Refused;
/**
 * Its state when the cycle began.
 */
export type BlockState = "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";
/**
 * Its state when the cycle committed.
 */
export type BlockState1 = "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";

export interface Idle {
  /**
   * Nothing is waiting: the host waits for the next event.
   */
  answer: "idle";
}
export interface Gather {
  /**
   * It needs these tool answers: the host calls the tools, then calls `answer`.
   */
  answer: "gather";
  /**
   * The id of the event this cycle is taking, the same id its asks are made from. The host writes each answer it gathered against it, so a replay can find it.
   */
  event: string;
  /**
   * The calls to make.
   *
   * @minItems 1
   */
  calls?: [
    {
      /**
       * The function connection asking.
       */
      connection: string;
      /**
       * The tool's name, such as `indicators.sma`.
       */
      tool: string;
      input: unknown;
      /**
       * How long to wait for the answer.
       */
      deadline_ms: number;
    },
    ...{
      /**
       * The function connection asking.
       */
      connection: string;
      /**
       * The tool's name, such as `indicators.sma`.
       */
      tool: string;
      input: unknown;
      /**
       * How long to wait for the answer.
       */
      deadline_ms: number;
    }[]
  ];
  /**
   * Cap'n Web Phase 1 pure-gather DAG plan.
   */
  plan?: {
    [k: string]: Call | Map;
  };
}
export interface Call {
  scope: string;
  tool: string;
  input: unknown;
}
export interface Map {
  $map: {
    items: unknown;
    scope: string;
    tool: string;
    template: unknown;
  };
}
/**
 * Save this, then send that.
 */
export interface Commit {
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
    body: unknown;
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
  }[];
  /**
   * What the runtime said this cycle: a block that held and why, a group that ended, an answer that came too late, a connection that can't say.
   */
  notes: string[];
}
export interface Refused {
  /**
   * The commit is over the host's limit on one write, so nothing is saved or sent. The host stops the strategy with the error named here; a restart resumes from the last save.
   */
  answer: "refused";
  /**
   * The named error.
   */
  error: "commit_too_large";
  /**
   * What is over, in words.
   */
  reason: string;
  /**
   * The save's size, in bytes, as the host counts a write.
   */
  bytes: number;
  /**
   * The most one write holds, in bytes: 134,217,728 (128 MiB).
   */
  limit: number;
}
