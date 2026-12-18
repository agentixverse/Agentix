import type { ZodType } from "zod";

export type AgentRole = "studio" | "mission" | "sector";

export type RunKind = "chat" | "draft" | "strategy_ask";

export interface ConversationScope {
  workspaceId: string;
  principalId: string;
  sectorId: number;
  role: AgentRole;
  targetId: string;
}

export type SubmissionMode = "input" | "steer" | "followUp" | "continue";

export type SubmissionStatus = "queued" | "placed" | "done" | "unanswered";

export interface SubmissionPayload {
  text?: string;
  metadata?: Record<string, unknown>;
}

export interface SubmissionRecord {
  id: string;
  conversationId: string;
  requestId: string;
  payloadDigest: string;
  mode: SubmissionMode;
  payload: SubmissionPayload;
  orderSeq: number;
  status: SubmissionStatus;
  runId?: string;
  entryId?: number;
  answerEntryId?: number;
  failureReason?: RunFailureReason;
  failureDetail?: string;
  onAbort?: "withdraw" | "keep";
  createdAt: number;
  updatedAt: number;
}

export type TaskKind = "run" | "tool" | "compaction";

export type TaskStatus = "pending" | "running" | "waiting" | "sleeping" | "cancelling" | "terminal";

export type ReplayPolicy = "safe" | "unsafe";

export interface SignalKeyRef {
  signal: string;
  key: string;
}

export type SignalMemo =
  | { version: number; value: unknown; consumed?: boolean; expired?: false }
  | { expired: true };

export type SignalDeliveryResult = "delivered" | "duplicate" | "invalid" | "closed" | "not_found";

export type WakeReason =
  | { reason: "signal"; signal: string; key: string }
  | { reason: "time" }
  | { reason: "expired" };

export interface SleepPark {
  kind: "sleep";
  until?: number;
  signals?: SignalKeyRef[];
  checkpoint?: unknown;
}

export interface WaitPark {
  kind: "wait";
  signals: SignalKeyRef[];
  until?: number;
  checkpoint?: unknown;
}

export type Park = SleepPark | WaitPark;

export interface TaskRecord {
  id: string;
  conversationId: string;
  runId: string;
  kind: TaskKind;
  status: TaskStatus;
  epoch: number;
  attempt: number;
  restarts: number;
  turnCount: number;
  callIndex?: number;
  toolCallId?: string;
  toolName?: string;
  operationId?: string;
  replayPolicy?: ReplayPolicy;
  expectedDraftRevision?: string | null;
  argsJson?: string;
  checkpointJson?: string;
  wakeAt?: number;
  signalKeys?: SignalKeyRef[];
  signalMemos?: Record<string, SignalMemo>;
  wakeReason?: WakeReason;
  receiptJson?: string;
  resultEntryId?: number;
  abortRequested: boolean;
  runKind: RunKind;
  createdAt: number;
  updatedAt: number;
}

export type EntryKind = "user" | "assistant" | "tool-call" | "tool-result" | "system" | "compaction" | "reset";

export interface EntryRecord {
  id: number;
  conversationId: string;
  seq: number;
  kind: EntryKind;
  role?: "user" | "assistant" | "tool" | "system";
  contentJson: string;
  journalSeq?: number;
  systemFingerprint?: string;
  toolFingerprint?: string;
  headEntryId?: number;
  taskId?: string;
  runId?: string;
  createdAt: number;
}

export type EntryDraft = Omit<EntryRecord, "id" | "seq">;

export type RunFailureReason =
  | "no_model"
  | "model_error"
  | "turn_limit"
  | "aborted"
  | "interrupted"
  | "restart_limit"
  | "faulted"
  | "nothing_to_answer";

export interface RunFailure {
  runId: string;
  reason: RunFailureReason;
  detail?: string;
  retryable: boolean;
  correlationId?: string;
}

export interface ToolSlot {
  taskId: string;
  callId: string;
  toolName: string;
  status: "pending" | "running" | "parked" | "done" | "error" | "cancelled";
  output?: string;
  droppedBytes?: number;
  droppedLines?: number;
  details?: unknown;
  resultEntryId?: number;
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

export interface LiveRunState {
  runId: string;
  taskId: string;
  submissionIds: string[];
  turns: number;
  startedAt: number;
  firstEntryId?: number;
}

export interface LiveGenerationState {
  attempt: number;
  partialText: string;
  retryAt?: number;
  retryFrom?: number;
  aborted?: boolean;
}

export interface LiveState {
  run?: LiveRunState;
  generation?: LiveGenerationState;
  tools?: ToolSlot[];
  runFailure?: RunFailure;
  usage?: UsageSummary;
}

export interface ConversationRecord {
  id: string;
  key: string;
  scope: ConversationScope;
  role: AgentRole;
  activeRunId: string | null;
  contextHeadEntryId: number | null;
  streamVersion: number;
  liveState: LiveState;
  createdAt: number;
  updatedAt: number;
}

export interface DraftRevision {
  id: string;
  conversationId: string;
  parentId: string | null;
  operationId: string;
  sourceGroup: string | null;
  strategyJson: string;
  checkJson: string | null;
  createdAt: number;
}

export interface UserPreferenceDoc {
  key: string;
  scope: ConversationScope;
  version: number;
  updatedBy: string;
  provenance: string;
  data: Record<string, unknown>;
  updatedAt: number;
}

export interface OperationReceipt {
  conversationId?: string;
  operationId: string;
  payloadDigest?: string;
  result: ToolResult;
  createdAt: number;
}

export interface SignalToken<T = unknown> {
  readonly name: string;
  readonly version: number;
  key(key: string): SignalKeyRef;
}

export type SignalReadResult<T> =
  | { kind: "value"; value: T }
  | { kind: "expired" }
  | undefined;

export interface ToolResult<TStructured = unknown, TDetails = unknown> {
  output: string;
  structuredOutput?: TStructured;
  details?: TDetails;
  isError?: boolean;
}

export interface ToolExecuteContext {
  conversationId: string;
  runId: string;
  taskId: string;
  callId: string;
  operationId: string;
  scope: ConversationScope;
  abortSignal: AbortSignal;
  wake?: WakeReason;
  checkpoint?: unknown;
  readSignal<T>(token: SignalToken<T>, key: string): SignalReadResult<T>;
  reportProgress(update: { output?: string; details?: unknown }): void;
  commitReceipt?(result: ToolResult): void;
}

export interface ToolCancelContext {
  conversationId: string;
  runId: string;
  taskId: string;
  callId: string;
  operationId: string;
  scope: ConversationScope;
  checkpoint?: unknown;
}

export interface ToolDef<TInput = unknown, TStructured = unknown, TDetails = unknown> {
  name: string;
  version: number;
  description: string;
  inputSchema: ZodType<TInput>;
  replay: ReplayPolicy;
  roles: readonly AgentRole[];
  execute(args: TInput, ctx: ToolExecuteContext): Promise<ToolResult<TStructured, TDetails> | Park>;
  cancel?(ctx: ToolCancelContext): Promise<void>;
}

export type BeforeToolDecision =
  | { action: "allow" }
  | { action: "block"; reason: string }
  | { action: "rewrite"; args: unknown }
  | { action: "park"; park: Park };

export type OnYieldDecision =
  | { action: "finish" }
  | { action: "continue"; prompt?: string };

export interface HookDef {
  name: string;
  roles?: readonly AgentRole[];
  beforeTool?(ctx: {
    conversationId: string;
    runId: string;
    tool: ToolDef;
    args: unknown;
    scope: ConversationScope;
  }): Promise<BeforeToolDecision> | BeforeToolDecision;
  afterTool?(ctx: {
    conversationId: string;
    runId: string;
    tool: ToolDef;
    args: unknown;
    result: ToolResult;
    scope: ConversationScope;
  }): Promise<void> | void;
  onYield?(ctx: {
    conversationId: string;
    runId: string;
    assistantText: string;
    turns: number;
    maxTurns: number;
    scope: ConversationScope;
  }): Promise<OnYieldDecision> | OnYieldDecision;
}

export interface PromptRenderContext {
  role: AgentRole;
  scope: ConversationScope;
  abortSignal?: AbortSignal;
}

export interface PromptSection {
  key: string;
  tag?: boolean;
  roles?: readonly AgentRole[];
  render(ctx: PromptRenderContext): Promise<string | undefined> | string | undefined;
}

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface HarnessTransaction {
  getConversation(id: string): ConversationRecord | null;
  getConversationByKey(key: string): ConversationRecord | null;
  saveConversation(record: ConversationRecord): void;

  getSubmission(id: string): SubmissionRecord | null;
  findSubmissionByRequestId(conversationId: string, requestId: string): SubmissionRecord | null;
  listSubmissions(conversationId: string): SubmissionRecord[];
  nextSubmissionOrder(): number;
  saveSubmission(record: SubmissionRecord): void;

  getTask(id: string): TaskRecord | null;
  listTasksForRun(runId: string): TaskRecord[];
  listLiveTasks(): TaskRecord[];
  saveTask(record: TaskRecord): void;

  appendEntry(draft: EntryDraft): EntryRecord;
  listEntries(conversationId: string, afterEntryId?: number): EntryRecord[];

  getReceipt(operationId: string, conversationId?: string): OperationReceipt | null;
  saveReceipt(receipt: OperationReceipt): void;

  getDoc(key: string): UserPreferenceDoc | null;
  saveDoc(doc: UserPreferenceDoc): void;

  getDraftHead(conversationId: string): string | null;
  commitDraftRevision(revision: DraftRevision, expectedHead: string | null): boolean;
  listDraftRevisions(conversationId: string): DraftRevision[];
}

export interface HarnessStoragePort {
  transaction<T>(fn: (tx: HarnessTransaction) => T): T;
}

export interface JournalBridgePort {
  isMissionClosed?(scope: ConversationScope): boolean;
  recordUserChat?(scope: ConversationScope, text: string, cause?: string): number | null;
  recordAssistantReply?(scope: ConversationScope, text: string, cause?: string): number | null;
  recordToolEvidence?(
    scope: ConversationScope,
    toolName: string,
    input: unknown,
    answer: unknown,
    cause?: string,
  ): { ok: true; journalSeq: number | null } | { ok: false; reason: "mission_closed" };
}

export type HarnessEvent =
  | { type: "live"; conversationId: string; streamVersion: number; liveState: LiveState }
  | { type: "entry"; conversationId: string; entry: EntryRecord }
  | { type: "submission"; conversationId: string; submission: SubmissionRecord }
  | { type: "idle"; conversationId: string; runId?: string }
  | { type: "sleeping"; conversationId: string; taskId: string; wakeAt?: number };

export interface EventSink {
  emit(event: HarnessEvent): void;
}

export class SubmissionConflictError extends Error {
  readonly statusCode = 409;
  constructor(requestId: string) {
    super(`Submission conflict: requestId "${requestId}" already exists with a different payload or mode`);
    this.name = "SubmissionConflictError";
  }
}

export class ConversationBusyError extends Error {
  readonly statusCode = 409;
  constructor(conversationId: string) {
    super(`Conversation "${conversationId}" is busy`);
    this.name = "ConversationBusyError";
  }
}

export class NothingToAnswerError extends Error {
  readonly statusCode = 409;
  constructor(conversationId: string) {
    super(`Conversation "${conversationId}" has nothing to answer`);
    this.name = "NothingToAnswerError";
  }
}

export class HarnessScopeMismatchError extends Error {
  readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = "ScopeMismatchError";
  }
}
