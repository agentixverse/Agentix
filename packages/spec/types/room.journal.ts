/* Made by packages/spec/build.ts from schemas/room.journal.schema.json. Don't edit: run `bun run build` there. */

/**
 * One entry of a sector's journal, as written.
 */
export type RoomJournal =
  | ActionWrittenOff
  | AdjustmentPosted
  | AdjustmentProposed
  | AdjustmentRefused
  | AdjustmentRejected
  | AgentRead
  | BlockAsked
  | BlockCantSay
  | BlockFailed
  | BlockMoved
  | BlockNotified
  | BlockUnknown
  | Blocked
  | Chat
  | CheckinDue
  | ConnectionMissed
  | DeploymentFitted
  | DeploymentFitting
  | DeploymentRefused
  | Drill
  | EntryLevels
  | ExpectationDrifted
  | ExpectationMissed
  | ExpectationReport
  | Fill
  | FillNotApplied
  | IssueChat
  | IssueFailed
  | IssueOpened
  | IssueResolved
  | IssueSaid
  | Kill
  | KillLifted
  | MissionClosed
  | MissionClosing
  | MissionLive
  | MissionStarted
  | Note
  | OrderModified
  | PolicyChanged
  | PositionDust
  | ReconcileAccepted
  | ReconcileBaseline
  | ReconcileDayClosed
  | ReconcileDisputed
  | ReconcileDust
  | ReconcilePosition
  | ReconcilePosted
  | ReconcileUnexplained
  | Refused
  | ReviewDone
  | ScoutAnswered
  | ScoutFailed
  | ScoutSaid
  | SecretStored
  | TemplateApproved
  | TemplateProposed
  | TemplateRejected
  | ToolAnswered
  | UserAnswered
  | UserFeedback
  | AThreadSOwnType;
/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets = readonly (string | AListOfAssets)[];
/**
 * Passed, or every refusal with its block's number and the reason.
 */
export type WhatCheckGivesBack = Passed | Refused1;

export interface ActionWrittenOff {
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
  type: "action.written_off";
  content: {
    action_id: string;
    note: string;
  };
}
export interface AdjustmentPosted {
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
  type: "adjustment.posted";
  content: {
    adjustment_id: number;
    issue_id: number;
    moved?: AnAmount;
    approved_by: string;
  };
}
export interface AnAmount {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface AdjustmentProposed {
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
  type: "adjustment.proposed";
  content: {
    adjustment_id: number;
    issue_id: number;
    kind: string;
    asset?: string;
    amount?: string;
    account?: string;
    explanation: string;
    cites: string[];
  };
}
export interface AdjustmentRefused {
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
  type: "adjustment.refused";
  content: {
    issue_id: number;
    reason: string;
  };
}
export interface AdjustmentRejected {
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
  type: "adjustment.rejected";
  content: {
    adjustment_id: number;
    issue_id: number;
    note?: string;
  };
}
export interface AgentRead {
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
  type: "agent.read";
  content: {
    tool: string;
    input: unknown;
    answer: unknown;
  };
}
export interface BlockAsked {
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
  type: "block.asked";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    title?: string;
    directions?: string;
    values: {
      [k: string]: unknown;
    };
    /**
     * Epoch ms.
     */
    deadline: number;
    to: "scout" | "user";
    /**
     * The block's stable id.
     */
    id?: string;
  };
}
export interface BlockCantSay {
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
  type: "block.cant_say";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    /**
     * The formula that gave no answer, as written.
     */
    formula: string;
    /**
     * Why it gave no answer: a missing connection (`missing`), a deadline (`deadline`), a gap (`gap`), or an error (`error`).
     */
    why: "missing" | "deadline" | "gap" | "error";
    /**
     * A stable code for the cause, beside `why`.
     */
    code?: string;
    /**
     * The block's stable id.
     */
    id?: string;
  };
}
export interface BlockFailed {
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
  type: "block.failed";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    error: {
      kind: string;
      code?: string;
      message: string;
    };
    /**
     * Who it went to: the scout, or `user` when the scout is down.
     */
    to: "scout" | "user";
    title?: string;
    directions?: string;
    /**
     * What it read, marked as evidence.
     */
    values: {
      [k: string]: unknown;
    };
    /**
     * The block's stable id.
     */
    id?: string;
  };
}
export interface BlockMoved {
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
  content: BlockMoved1;
}
export interface BlockMoved1 {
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
export interface BlockNotified {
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
  type: "block.notified";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    title?: string;
    directions?: string;
    /**
     * What it read, marked as evidence.
     */
    values: {
      [k: string]: unknown;
    };
    /**
     * The block's stable id.
     */
    id?: string;
  };
}
export interface BlockUnknown {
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
  type: "block.unknown";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    type: string;
  };
}
export interface Blocked {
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
  type: "blocked";
  content: {
    orb_id: number;
    assets?: AListOfAssets;
    reason: string;
  };
}
export interface Chat {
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
  type: "chat";
  /**
   * Its mission is the entry's own column (journal rule 2), never its content.
   */
  content: {
    text: string;
  };
}
export interface CheckinDue {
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
  type: "checkin.due";
  content: {
    every_ms: number;
  };
}
export interface ConnectionMissed {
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
  type: "connection.missed";
  content: {
    connection: string;
    coins: AListOfAssets[];
  };
}
export interface DeploymentFitted {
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
  type: "deployment.fitted";
  /**
   * Build plan 7.2a.
   */
  content: {
    [k: string]: unknown;
  };
}
export interface DeploymentFitting {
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
  type: "deployment.fitting";
  /**
   * Build plan 7.2a.
   */
  content: {
    [k: string]: unknown;
  };
}
export interface DeploymentRefused {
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
  type: "deployment.refused";
  /**
   * Build plan 7.2a.
   */
  content: {
    [k: string]: unknown;
  };
}
export interface Drill {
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
  type: "drill";
  content: {
    orb_id: number;
    drill: unknown;
  };
}
export interface EntryLevels {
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
  type: "entry.levels";
  content: {
    mission_id: number;
    stop?: string;
    target?: string;
  };
}
export interface ExpectationDrifted {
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
  type: "expectation.drifted";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    measure: "slippage_bps" | "fill_seconds" | "unfilled_pct" | "stop_resting_seconds" | "bar_late_seconds";
    value: number;
    normal: number;
    limit: number;
  };
}
export interface ExpectationMissed {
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
  type: "expectation.missed";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    measure: "slippage_bps" | "fill_seconds" | "unfilled_pct" | "stop_resting_seconds" | "bar_late_seconds";
    /**
     * Null when a measure in seconds had no value by its limit (expectations rule 6).
     */
    value: number | null;
    normal: number;
    limit: number;
    by: "limit" | "runs";
    drifts?: number;
    on_miss: "note" | "issue" | "wake";
  };
}
export interface ExpectationReport {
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
  type: "expectation.report";
  content: {
    deployment_id: number;
    day: string;
    measures: {
      [k: string]: {
        met: number;
        drifted: number;
        missed: number;
        middle: number | null;
        worst: number | null;
      };
    };
  };
}
export interface Fill {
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
  type: "fill";
  content: {
    action_id: string;
    mission_id: number;
    assets: AListOfAssets;
    /**
     * A trade, as its mode's own JSON.
     */
    trade: {
      [k: string]: unknown;
    };
    qty: AnAmount1;
    price: string;
    fee?: AnAmount2;
    pnl?: AnAmount3;
    moved?: AnAmount4[];
    simulated: boolean;
    /**
     * What a simulated fill was priced from.
     */
    basis?: {
      [k: string]: unknown;
    };
    /**
     * A resting order decided across a gap in the bars.
     */
    gap?: boolean;
  };
}
/**
 * What filled, in the units the books keep the position in.
 */
export interface AnAmount1 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface AnAmount2 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface AnAmount3 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface AnAmount4 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface FillNotApplied {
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
  type: "fill.not_applied";
  content: {
    action_id: string;
    reason: string;
    said: unknown;
  };
}
export interface IssueChat {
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
  type: "issue.chat";
  content: {
    issue_id: number;
    text: string;
  };
}
export interface IssueFailed {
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
  type: "issue.failed";
  content: {
    issue_id: number;
    reason: string;
    through_seq: number;
  };
}
export interface IssueOpened {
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
  type: "issue.opened";
  content: {
    issue_id: number;
    kind: string;
    summary: string;
  };
}
export interface IssueResolved {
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
  type: "issue.resolved";
  content: {
    issue_id: number;
    why: string;
  };
}
export interface IssueSaid {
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
  type: "issue.said";
  content: {
    issue_id: number;
    text: string;
    through_seq: number;
  };
}
export interface Kill {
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
  type: "kill";
  content: {
    id: string;
    reason: string;
    scope:
      | {
          kind: "tradespace";
        }
      | {
          kind: "sector" | "orb" | "strategy" | "mission";
          id: number;
        }
      | {
          kind: "release";
          hash: string;
        };
    level: "reduce" | "flatten" | "freeze";
    why: string;
  };
}
export interface KillLifted {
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
  type: "kill.lifted";
  content: {
    id: string;
    why: string;
  };
}
export interface MissionClosed {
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
  type: "mission.closed";
  content: {
    /**
     * One amount per quote asset, or null when the venue hasn't said.
     */
    realized: AnAmount5[] | null;
    by: "block" | "scout" | "user" | "kill" | "venue_order" | "host";
  };
}
export interface AnAmount5 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface MissionClosing {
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
  type: "mission.closing";
  content: {
    by: "block" | "scout" | "user" | "kill";
    /**
     * The block's number, such as `1.3a`.
     */
    block?: string;
    kill?: string;
  };
}
export interface MissionLive {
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
  type: "mission.live";
  content: {
    /**
     * The seq of the first `fill` entry.
     */
    fill: number;
  };
}
export interface MissionStarted {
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
export interface Note {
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
export interface OrderModified {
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
export interface PolicyChanged {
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
export interface PositionDust {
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
  type: "position.dust";
  content: {
    mission_id: number;
    moved: AnAmount6;
    why: string;
  };
}
export interface AnAmount6 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface ReconcileAccepted {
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
  type: "reconcile.accepted";
  content: {
    orb_id: number;
    moved: AnAmount7[];
  };
}
export interface AnAmount7 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface ReconcileBaseline {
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
  type: "reconcile.baseline";
  content: {
    orb_id: number;
    balances: AnAmount8[];
    lines?: string[];
    as_of: number;
  };
}
export interface AnAmount8 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface ReconcileDayClosed {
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
  type: "reconcile.day_closed";
  content: {
    date: string;
    agrees: boolean;
    adjustments: number;
    open: {
      issue_id: number;
      summary: string;
      open_days: number;
    }[];
  };
}
export interface ReconcileDisputed {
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
  type: "reconcile.disputed";
  content: {
    mission_id: number;
    ours: string;
    venue: string;
    as_of: number;
    orb_id?: number;
  };
}
export interface ReconcileDust {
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
  type: "reconcile.dust";
  content: {
    orb_id: number;
    moved: AnAmount9;
    usd: string;
  };
}
export interface AnAmount9 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface ReconcilePosition {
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
  type: "reconcile.position";
  content: {
    mission_id: number;
    moved: AnAmount10;
    why: string;
  };
}
export interface AnAmount10 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface ReconcilePosted {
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
  type: "reconcile.posted";
  content: {
    orb_id: number;
    line: unknown;
  };
}
export interface ReconcileUnexplained {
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
  type: "reconcile.unexplained";
  content: {
    orb_id: number;
    asset: string;
    expected: string;
    reported: string;
    as_of: number;
  };
}
export interface Refused {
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
  type: "refused";
  content: {
    [k: string]: unknown;
  } & {
    mission_id: number | null;
    side?: "buy" | "sell";
    effect?: "open" | "close" | "stop" | "cancel";
    step: string;
    reason: string;
  };
}
export interface ReviewDone {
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
  type: "review.done";
  content: {
    text: string;
    through_seq: number;
  };
}
export interface ScoutAnswered {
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
  type: "scout.answered";
  content: {
    tool: string;
    input: unknown;
    /**
     * Items: The block's number, such as `1.3a`.
     */
    changed: string[];
    refused: {
      /**
       * The block's number, such as `1.3a`.
       */
      block: string;
      reason: string;
    }[];
  };
}
export interface ScoutFailed {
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
  type: "scout.failed";
  /**
   * Build plan 6.7b.
   */
  content: {
    [k: string]: unknown;
  };
}
export interface ScoutSaid {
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
  type: "scout.said";
  content: {
    kind: "analysis" | "confidence" | "reflection" | "reply";
    text: string;
    confidence?: number;
  };
}
export interface SecretStored {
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
  type: "secret.stored";
  content: {
    instance_id: number;
    orb_id?: number | null;
    thread: string;
    name: string;
  };
}
export interface TemplateApproved {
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
export interface TemplateProposed {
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
  type: "template.proposed";
  content: {
    base_version: string;
    /**
     * A JSON Patch.
     */
    patch: {
      [k: string]: unknown;
    }[];
    hash: string;
    check: WhatCheckGivesBack;
    /**
     * The seqs of the entries it rests on.
     */
    evidence?: number[];
  };
}
export interface Passed {
  /**
   * The file passed every check.
   */
  passed: true;
  /**
   * Every name a formula in this file can read, by its path, such as `sol.latest.body.close`, each with its JSON Schema from the surface: each connection's `latest`, `range`, `as_of` and `age`, `self`, `event`, what each `$()` reads, and each block's store. What an editor and the scout complete and type-check from ([connections](/reference/composer/connections#the-type-of-every-name)).
   */
  names: {
    [k: string]: {
      [k: string]: unknown;
    };
  };
}
export interface Refused1 {
  /**
   * Refused.
   */
  passed: false;
  /**
   * Every refusal, each with its block's number and the reason.
   *
   * @minItems 1
   */
  refusals: [
    {
      /**
       * The node's id or tree number (such as `entry_buy` or `1.2`), or null for the file's top.
       */
      block: string | null;
      /**
       * A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`.
       */
      pointer: string;
      /**
       * Why, in plain words.
       */
      reason: string;
    },
    ...{
      /**
       * The node's id or tree number (such as `entry_buy` or `1.2`), or null for the file's top.
       */
      block: string | null;
      /**
       * A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`.
       */
      pointer: string;
      /**
       * Why, in plain words.
       */
      reason: string;
    }[]
  ];
}
export interface TemplateRejected {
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
  type: "template.rejected";
  /**
   * A proposal that was turned down. Nothing is saved.
   */
  content: {
    /**
     * The id of the `template.proposed` entry that was turned down.
     */
    proposal_id: number;
  };
}
export interface ToolAnswered {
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
export interface UserAnswered {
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
  type: "user.answered";
  content: {
    /**
     * The block's number, such as `1.3a`.
     */
    block: string;
    answer: "yes" | "no";
  };
}
export interface UserFeedback {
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
  type: "user.feedback";
  content: {
    about: number;
    rating: ("up" | "down") | null;
    comment: string | null;
  };
}
export interface AThreadSOwnType {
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
  by: {
    kind: "thread";
    id: string;
  };
  /**
   * The id of what led to it, or null.
   */
  cause: string | null;
  /**
   * `<thread>.<name>`, a type the thread declares in `contributes.journal_types`.
   */
  type: string;
  content: {
    [k: string]: unknown;
  };
}
