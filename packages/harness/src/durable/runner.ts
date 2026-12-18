import { createHash, randomUUID } from "node:crypto";
import { generateText, streamText, tool, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import {
  createSummaryEntry,
  deriveActiveContext,
  estimateContextTokens,
  findLatestHeadMarker,
  isStaleHead,
  selectCut,
} from "./compaction";
import { attachBaseParkTracker, isPark, parkError } from "./parks";
import { composeSystemPrompt, planSystemEntry, renderSections, replaySections } from "./prompt";
import type { HarnessRegistry } from "./registry";
import { checkSleep, deliverSignal as deliverSignalPure, readSignal, sleepDue, sleepWake } from "./signals";
import {
  DEFAULT_TOOL_OUTPUT_MAX_BYTES,
  DEFAULT_TOOL_OUTPUT_MAX_LINES,
  truncateToolOutput,
} from "./truncate";
import {
  ConversationBusyError,
  HarnessScopeMismatchError,
  NothingToAnswerError,
  SubmissionConflictError,
  systemClock,
  type Clock,
  type ConversationRecord,
  type ConversationScope,
  type EntryRecord,
  type EventSink,
  type HarnessEvent,
  type HarnessStoragePort,
  type HarnessTransaction,
  type JournalBridgePort,
  type RunFailureReason,
  type RunKind,
  type SignalDeliveryResult,
  type SignalToken,
  type SubmissionMode,
  type SubmissionPayload,
  type SubmissionRecord,
  type TaskRecord,
  type ToolDef,
  type ToolResult,
  type UsageSummary,
} from "./types";

export const MISSING_RESULT_TEXT =
  "Tool result unavailable: history ends before this call completed.";

const DEFAULT_MAX_CONTEXT_TOKENS = 80_000;
const DEFAULT_KEEP_RECENT_TOKENS = 20_000;

export interface CompactionConfig {
  maxContextTokens?: number;
  keepRecentTokens?: number;
  summarize?: (
    entries: readonly EntryRecord[],
    model: LanguageModel,
    abortSignal?: AbortSignal,
  ) => Promise<string>;
}

export interface RunnerConfig {
  maxTurns?: number;
  restartLimit?: number;
  retryBackoffMs?: number[];
  partialThrottleMs?: number;
  steeringMode?: "one" | "all";
  followUpMode?: "one" | "all";
  toolOutputMaxBytes?: number;
  toolOutputMaxLines?: number;
  compaction?: CompactionConfig;
}

async function defaultSummarizeEntries(
  entries: readonly EntryRecord[],
  model: LanguageModel,
  abortSignal?: AbortSignal,
): Promise<string> {
  const transcript = entries
    .filter((entry) => entry.kind !== "system" && entry.kind !== "reset")
    .map((entry) => `[${entry.kind}] ${entry.contentJson}`)
    .join("\n");
  const result = await generateText({
    model,
    system:
      "Summarize the following conversation history concisely, preserving key facts, decisions, tool outcomes, and open tasks so the assistant can continue seamlessly.",
    prompt: transcript,
    maxRetries: 0,
    abortSignal,
  });
  return result.text.trim();
}

export interface DurableHarnessRunnerOptions {
  storage: HarnessStoragePort;
  registry: HarnessRegistry;
  modelProvider: (scope: ConversationScope) => LanguageModel | null;
  clock?: Clock;
  events?: EventSink;
  journal?: JournalBridgePort;
  config?: RunnerConfig;
  onPromptError?: (err: unknown, sectionKey: string) => void;
}

export interface SubmitRequest {
  conversationId: string;
  requestId: string;
  mode: SubmissionMode;
  payload: SubmissionPayload;
  onAbort?: "withdraw" | "keep";
  runKind?: RunKind;
}

export interface SubmitResult {
  submission: SubmissionRecord;
  deduplicated: boolean;
  runId: string | null;
}

interface ParsedAssistantEntry {
  text?: string;
  toolCalls?: Array<{ id: string; name: string; args: unknown }>;
}

interface ParsedToolResultEntry {
  toolCallId: string;
  toolName: string;
  output: string;
  isError?: boolean;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function digestPayload(mode: SubmissionMode, payload: SubmissionPayload): string {
  return createHash("sha256")
    .update(`${mode}:${canonicalJson(payload)}`)
    .digest("hex");
}

export function sanitizeErrorDetail(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unknown provider error";
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[REDACTED_KEY]")
    .replace(/(api[_-]?key|authorization|token)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .slice(0, 500);
}

function mergeUsage(existing: UsageSummary | undefined, delta: UsageSummary): UsageSummary {
  return {
    inputTokens: (existing?.inputTokens ?? 0) + delta.inputTokens,
    outputTokens: (existing?.outputTokens ?? 0) + delta.outputTokens,
    totalTokens: (existing?.totalTokens ?? 0) + delta.totalTokens,
    cacheReadTokens: (existing?.cacheReadTokens ?? 0) + (delta.cacheReadTokens ?? 0),
    cacheWriteTokens: (existing?.cacheWriteTokens ?? 0) + (delta.cacheWriteTokens ?? 0),
    reasoningTokens: (existing?.reasoningTokens ?? 0) + (delta.reasoningTokens ?? 0),
  };
}

export class DurableHarnessRunner {
  private readonly storage: HarnessStoragePort;
  private readonly registry: HarnessRegistry;
  private readonly modelProvider: (scope: ConversationScope) => LanguageModel | null;
  private readonly clock: Clock;
  private readonly events?: EventSink;
  private readonly journal?: JournalBridgePort;
  private readonly maxTurns: number;
  private readonly restartLimit: number;
  private readonly retryBackoffMs: number[];
  private readonly partialThrottleMs: number;
  private readonly steeringMode: "one" | "all";
  private readonly followUpMode: "one" | "all";
  private readonly toolOutputMaxBytes: number;
  private readonly toolOutputMaxLines: number;
  private readonly compactionMaxContextTokens: number;
  private readonly compactionKeepRecentTokens: number;
  private readonly compactionSummarize: (
    entries: readonly EntryRecord[],
    model: LanguageModel,
    abortSignal?: AbortSignal,
  ) => Promise<string>;
  private readonly onPromptError?: (err: unknown, sectionKey: string) => void;

  private readonly activeLoops = new Set<string>();
  private readonly activeLoopPromises = new Map<string, Promise<void>>();
  private readonly rescheduleRequested = new Set<string>();
  private readonly lastRunIdByConv = new Map<string, string>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly timers = new Map<string, unknown>();
  private readonly idleWaiters = new Map<string, Array<() => void>>();
  private readonly pauseWaiters = new Map<string, Array<() => void>>();
  private shuttingDown = false;

  constructor(options: DurableHarnessRunnerOptions) {
    this.storage = options.storage;
    this.registry = options.registry;
    this.modelProvider = options.modelProvider;
    this.clock = options.clock ?? systemClock;
    this.events = options.events;
    this.journal = options.journal;
    this.onPromptError = options.onPromptError;
    this.maxTurns = options.config?.maxTurns ?? 12;
    this.restartLimit = options.config?.restartLimit ?? 3;
    this.retryBackoffMs = options.config?.retryBackoffMs ?? [500, 2000, 5000];
    this.partialThrottleMs = options.config?.partialThrottleMs ?? 150;
    this.steeringMode = options.config?.steeringMode ?? "all";
    this.followUpMode = options.config?.followUpMode ?? "all";
    this.toolOutputMaxBytes = options.config?.toolOutputMaxBytes ?? DEFAULT_TOOL_OUTPUT_MAX_BYTES;
    this.toolOutputMaxLines = options.config?.toolOutputMaxLines ?? DEFAULT_TOOL_OUTPUT_MAX_LINES;
    this.compactionMaxContextTokens =
      options.config?.compaction?.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS;
    this.compactionKeepRecentTokens =
      options.config?.compaction?.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS;
    this.compactionSummarize = options.config?.compaction?.summarize ?? defaultSummarizeEntries;
  }

  ensureConversation(key: string, scope: ConversationScope): ConversationRecord {
    return this.storage.transaction((tx) => {
      const existing = tx.getConversationByKey(key);
      if (existing) {
        if (
          existing.scope.workspaceId !== scope.workspaceId ||
          existing.scope.principalId !== scope.principalId ||
          existing.scope.sectorId !== scope.sectorId ||
          existing.scope.role !== scope.role ||
          existing.scope.targetId !== scope.targetId
        ) {
          throw new HarnessScopeMismatchError(
            `Conversation key "${key}" belongs to a different scope (sector=${existing.scope.sectorId}, role=${existing.scope.role}, target=${existing.scope.targetId})`,
          );
        }
        return existing;
      }
      const now = this.clock.now();
      const record: ConversationRecord = {
        id: `conv-${randomUUID()}`,
        key,
        scope,
        role: scope.role,
        activeRunId: null,
        contextHeadEntryId: null,
        streamVersion: 0,
        liveState: {},
        createdAt: now,
        updatedAt: now,
      };
      tx.saveConversation(record);
      return record;
    });
  }

  submit(req: SubmitRequest): SubmitResult {
    const digest = digestPayload(req.mode, req.payload);
    const pendingEvents: HarnessEvent[] = [];

    const outcome = this.storage.transaction((tx) => {
      const conv = tx.getConversation(req.conversationId);
      if (!conv) {
        throw new Error(`Conversation "${req.conversationId}" not found`);
      }

      const existing = tx.findSubmissionByRequestId(req.conversationId, req.requestId);
      if (existing) {
        if (existing.payloadDigest !== digest || existing.mode !== req.mode) {
          throw new SubmissionConflictError(req.requestId);
        }
        return {
          submission: existing,
          deduplicated: true,
          runId: existing.runId ?? conv.activeRunId,
          shouldSchedule: false,
        };
      }

      const now = this.clock.now();
      const busy = conv.activeRunId !== null;
      const runKind: RunKind = req.runKind ?? (conv.role === "studio" ? "draft" : "chat");

      if (req.mode === "continue") {
        if (busy) {
          throw new ConversationBusyError(req.conversationId);
        }
        const queued = tx
          .listSubmissions(req.conversationId)
          .filter((s) => s.status === "queued");
        const entries = deriveActiveContext(
          tx.listEntries(req.conversationId, conv.contextHeadEntryId ?? undefined),
          conv.contextHeadEntryId,
        );
        const lastNonSystem = [...entries].reverse().find((e) => e.kind !== "system");
        const answerable =
          queued.length > 0 ||
          conv.liveState.runFailure !== undefined ||
          lastNonSystem?.kind === "user" ||
          lastNonSystem?.kind === "tool-result";
        if (!answerable) {
          throw new NothingToAnswerError(req.conversationId);
        }

        const sub: SubmissionRecord = {
          id: `sub-${randomUUID()}`,
          conversationId: req.conversationId,
          requestId: req.requestId,
          payloadDigest: digest,
          mode: "continue",
          payload: req.payload,
          orderSeq: tx.nextSubmissionOrder(),
          status: "placed",
          onAbort: req.onAbort,
          createdAt: now,
          updatedAt: now,
        };
        tx.saveSubmission(sub);
        pendingEvents.push({ type: "submission", conversationId: conv.id, submission: sub });

        const placedIds: string[] = [];
        for (const q of queued) {
          const placedEntry = this.appendUserEntry(tx, conv, q, now, pendingEvents);
          q.status = "placed";
          q.entryId = placedEntry.id;
          q.updatedAt = now;
          tx.saveSubmission(q);
          placedIds.push(q.id);
        }
        placedIds.push(sub.id);

        const runId = this.startNewRun(tx, conv, placedIds, runKind, now, pendingEvents);
        return { submission: sub, deduplicated: false, runId, shouldSchedule: true };
      }

      if (busy) {
        const sub: SubmissionRecord = {
          id: `sub-${randomUUID()}`,
          conversationId: req.conversationId,
          requestId: req.requestId,
          payloadDigest: digest,
          mode: req.mode,
          payload: req.payload,
          orderSeq: tx.nextSubmissionOrder(),
          status: "queued",
          onAbort: req.onAbort,
          createdAt: now,
          updatedAt: now,
        };
        tx.saveSubmission(sub);
        pendingEvents.push({ type: "submission", conversationId: conv.id, submission: sub });
        return { submission: sub, deduplicated: false, runId: conv.activeRunId, shouldSchedule: false };
      }

      // Idle conversation: drain any previously kept queued submissions in orderSeq order,
      // then place the new submission and start a run.
      const keptQueued = tx
        .listSubmissions(req.conversationId)
        .filter((s) => s.status === "queued");
      const placedIds: string[] = [];
      let firstEntryId: number | undefined;
      for (const q of keptQueued) {
        const qEntry = this.appendUserEntry(tx, conv, q, now, pendingEvents);
        firstEntryId ??= qEntry.id;
        q.status = "placed";
        q.entryId = qEntry.id;
        q.updatedAt = now;
        tx.saveSubmission(q);
        pendingEvents.push({ type: "submission", conversationId: conv.id, submission: q });
        placedIds.push(q.id);
      }

      const sub: SubmissionRecord = {
        id: `sub-${randomUUID()}`,
        conversationId: req.conversationId,
        requestId: req.requestId,
        payloadDigest: digest,
        mode: req.mode,
        payload: req.payload,
        orderSeq: tx.nextSubmissionOrder(),
        status: "placed",
        onAbort: req.onAbort,
        createdAt: now,
        updatedAt: now,
      };
      const entry = this.appendUserEntry(tx, conv, sub, now, pendingEvents);
      firstEntryId ??= entry.id;
      sub.entryId = entry.id;
      tx.saveSubmission(sub);
      pendingEvents.push({ type: "submission", conversationId: conv.id, submission: sub });
      placedIds.push(sub.id);

      const runId = this.startNewRun(tx, conv, placedIds, runKind, now, pendingEvents, firstEntryId);
      sub.runId = runId;
      return { submission: sub, deduplicated: false, runId, shouldSchedule: true };
    });

    this.emitAll(pendingEvents);
    if (outcome.shouldSchedule) {
      this.scheduleConversation(req.conversationId);
    }
    return {
      submission: outcome.submission,
      deduplicated: outcome.deduplicated,
      runId: outcome.runId,
    };
  }

  async abort(conversationId: string, runId: string): Promise<boolean> {
    const pendingEvents: HarnessEvent[] = [];
    const parkedToCancel: Array<{ task: TaskRecord; tool: ToolDef<any, any, any>; scope: ConversationScope }> = [];
    const childTaskIds: string[] = [];

    const initiated = this.storage.transaction((tx) => {
      const conv = tx.getConversation(conversationId);
      if (!conv || conv.activeRunId !== runId) {
        return false;
      }
      const runTask = tx.getTask(runId);
      if (!runTask || runTask.status === "terminal") {
        return false;
      }

      const now = this.clock.now();
      // Persist cancellation & fence epoch BEFORE signalling abort controller
      runTask.epoch += 1;
      runTask.abortRequested = true;
      runTask.status = "cancelling";
      runTask.updatedAt = now;
      tx.saveTask(runTask);

      const childTasks = tx.listTasksForRun(runId);
      for (const task of childTasks) {
        if (task.id === runId || task.status === "terminal") continue;
        childTaskIds.push(task.id);
        const wasParked = task.status === "sleeping" || task.status === "waiting";
        task.epoch += 1;
        task.abortRequested = true;
        task.status = "cancelling";
        task.updatedAt = now;
        tx.saveTask(task);
        if (wasParked && task.toolName) {
          const def = this.registry.resolveTool(conv.role, task.toolName);
          if (def?.cancel) {
            parkedToCancel.push({ task, tool: def, scope: conv.scope });
          }
        }
      }

      // Withdraw queued inputs unless explicitly marked onAbort: "keep"
      const queued = tx
        .listSubmissions(conversationId)
        .filter((s) => s.status === "queued" && s.onAbort !== "keep");
      for (const q of queued) {
        q.status = "unanswered";
        q.failureReason = "aborted";
        q.updatedAt = now;
        tx.saveSubmission(q);
        pendingEvents.push({ type: "submission", conversationId, submission: q });
      }

      return true;
    });

    if (!initiated) return false;
    this.emitAll(pendingEvents);

    // Cancel timers and signal abort controllers (run + active child tools) AFTER durable fence
    this.clearTimer(runId);
    const controller = this.abortControllers.get(runId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(runId);
    }
    for (const childId of childTaskIds) {
      this.clearTimer(childId);
      const childCtrl = this.abortControllers.get(childId);
      if (childCtrl) {
        childCtrl.abort();
        this.abortControllers.delete(childId);
      }
    }

    // Run bounded cancel() hooks for parked tools (outside transaction)
    for (const { task, tool: def, scope } of parkedToCancel) {
      this.clearTimer(task.id);
      try {
        await def.cancel?.({
          conversationId,
          runId,
          taskId: task.id,
          callId: task.toolCallId ?? task.id,
          operationId: task.operationId ?? task.id,
          scope,
          checkpoint: task.checkpointJson ? JSON.parse(task.checkpointJson) : undefined,
        });
      } catch {
        // Cancel hook failures are bounded and do not prevent abort settlement
      }
    }

    // Finalize abort settlement atomically
    const settleEvents: HarnessEvent[] = [];
    this.storage.transaction((tx) => {
      const conv = tx.getConversation(conversationId);
      if (!conv || conv.activeRunId !== runId) return;
      const now = this.clock.now();
      for (const task of tx.listTasksForRun(runId)) {
        if (task.status !== "terminal") {
          task.status = "terminal";
          task.updatedAt = now;
          tx.saveTask(task);
        }
      }
      this.endRunWithFailure(tx, conv, runId, "aborted", "Run aborted by user", true, now, settleEvents);
    });
    this.emitAll(settleEvents);
    this.notifyIdleIfIdle(conversationId);
    return true;
  }

  async deliverSignal<T>(
    taskId: string,
    token: SignalToken<T>,
    key: string,
    value: unknown,
  ): Promise<SignalDeliveryResult> {
    let conversationToSchedule: string | null = null;
    const now = this.clock.now();

    const result = this.storage.transaction((tx) => {
      const task = tx.getTask(taskId);
      const delivery = deliverSignalPure(task, token, key, value, now);
      if (!task || !delivery.nextMemos) {
        return delivery.result;
      }
      task.signalMemos = delivery.nextMemos;
      task.updatedAt = now;

      if (
        (task.status === "sleeping" || task.status === "waiting") &&
        sleepDue({ until: task.wakeAt, signals: task.signalKeys }, task.signalMemos, now)
      ) {
        const woken = sleepWake({ until: task.wakeAt, signals: task.signalKeys }, task.signalMemos, now);
        if (woken) {
          task.signalMemos = woken.nextMemos;
          task.wakeReason = woken.wake;
          task.status = "pending";
          task.wakeAt = undefined;
          conversationToSchedule = task.conversationId;
        }
      }
      tx.saveTask(task);
      return delivery.result;
    });

    if (conversationToSchedule) {
      this.clearTimer(taskId);
      this.scheduleConversation(conversationToSchedule);
    }
    return result;
  }

  /**
   * Boot recovery: scans all live tasks, enforces Safety Rule S11 on pre-restart
   * strategy asks, reconciles interrupted runs/tools against operation receipts
   * and replay policies, enforces restartLimit, and re-arms sleeping timers.
   */
  async bootRecover(): Promise<void> {
    this.shuttingDown = false;
    this.rescheduleRequested.clear();
    // Clear any in-memory handles as if starting fresh after a crash/restart
    for (const [id] of this.timers) {
      this.clearTimer(id);
    }
    for (const [, ctrl] of this.abortControllers) {
      ctrl.abort();
    }
    this.abortControllers.clear();
    this.activeLoops.clear();
    this.activeLoopPromises.clear();

    const pendingEvents: HarnessEvent[] = [];
    const toSchedule = new Set<string>();
    const toArmTimers: Array<{ taskId: string; conversationId: string; wakeAt: number }> = [];
    const now = this.clock.now();

    this.storage.transaction((tx) => {
      const liveTasks = tx.listLiveTasks();
      const byRun = new Map<string, TaskRecord[]>();
      for (const t of liveTasks) {
        const arr = byRun.get(t.runId) ?? [];
        arr.push(t);
        byRun.set(t.runId, arr);
      }

      for (const [runId, tasks] of byRun) {
        const runTask = tasks.find((t) => t.kind === "run") ?? tx.getTask(runId);
        if (!runTask) continue;
        const conv = tx.getConversation(runTask.conversationId);
        if (!conv) continue;

        // Safety Rule S11: pre-restart strategy judgment asks fail closed immediately!
        if (runTask.runKind === "strategy_ask") {
          for (const t of tasks) {
            t.status = "terminal";
            t.abortRequested = true;
            t.epoch += 1;
            t.updatedAt = now;
            tx.saveTask(t);
          }
          this.endRunWithFailure(
            tx,
            conv,
            runId,
            "interrupted",
            "Pre-restart strategy ask expired (Safety Rule S11)",
            false,
            now,
            pendingEvents,
          );
          continue;
        }

        // Reconcile cancelling runs
        if (runTask.status === "cancelling" || runTask.abortRequested) {
          for (const t of tasks) {
            t.status = "terminal";
            t.updatedAt = now;
            tx.saveTask(t);
          }
          this.endRunWithFailure(tx, conv, runId, "aborted", "Aborted before restart", true, now, pendingEvents);
          continue;
        }

        // Reconcile tool tasks in this run first
        const toolTasks = tasks.filter((t) => t.kind === "tool");
        for (const toolTask of toolTasks) {
          if (toolTask.status === "running") {
            toolTask.restarts += 1;
            toolTask.epoch += 1;
            toolTask.updatedAt = now;

            // 1. Check operation receipt first (prevents duplicate local mutation!)
            const receipt = toolTask.operationId
              ? tx.getReceipt(toolTask.operationId, conv.id)
              : null;
            if (receipt) {
              this.commitToolResultInTx(tx, conv, toolTask, receipt.result, now, pendingEvents);
              continue;
            }

            // 2. Check restartLimit
            if (toolTask.restarts >= this.restartLimit) {
              this.commitToolResultInTx(
                tx,
                conv,
                toolTask,
                { output: `Tool "${toolTask.toolName}" exceeded restart limit (${this.restartLimit}).`, isError: true },
                now,
                pendingEvents,
              );
              continue;
            }

            // 3. Check BOTH stored and current replay policy
            const currentDef = toolTask.toolName
              ? this.registry.resolveTool(conv.role, toolTask.toolName)
              : undefined;
            const bothSafe = toolTask.replayPolicy === "safe" && currentDef?.replay === "safe";

            if (bothSafe) {
              toolTask.status = "pending";
              tx.saveTask(toolTask);
            } else {
              this.commitToolResultInTx(
                tx,
                conv,
                toolTask,
                {
                  output: `Tool "${toolTask.toolName}" was interrupted mid-execution and is marked unsafe to replay.`,
                  isError: true,
                },
                now,
                pendingEvents,
              );
            }
          } else if (toolTask.status === "sleeping" || toolTask.status === "waiting") {
            if (sleepDue({ until: toolTask.wakeAt, signals: toolTask.signalKeys }, toolTask.signalMemos, now)) {
              const woken = sleepWake(
                { until: toolTask.wakeAt, signals: toolTask.signalKeys },
                toolTask.signalMemos,
                now,
              );
              if (woken) {
                toolTask.signalMemos = woken.nextMemos;
                toolTask.wakeReason = woken.wake;
                toolTask.status = "pending";
                toolTask.wakeAt = undefined;
                toolTask.updatedAt = now;
                tx.saveTask(toolTask);
              }
            } else if (toolTask.wakeAt !== undefined) {
              toArmTimers.push({ taskId: toolTask.id, conversationId: conv.id, wakeAt: toolTask.wakeAt });
            }
          }
        }

        // Now reconcile the run task itself
        if (runTask.status === "running") {
          runTask.restarts += 1;
          runTask.epoch += 1;
          runTask.updatedAt = now;
          if (runTask.restarts >= this.restartLimit) {
            runTask.status = "terminal";
            tx.saveTask(runTask);
            this.endRunWithFailure(
              tx,
              conv,
              runId,
              "restart_limit",
              `Run interrupted ${runTask.restarts} times (limit ${this.restartLimit})`,
              true,
              now,
              pendingEvents,
            );
            continue;
          }
          if (conv.liveState.generation) {
            conv.liveState.generation.aborted = true;
          }
          runTask.status = "pending";
          tx.saveTask(runTask);
          tx.saveConversation(conv);
          toSchedule.add(conv.id);
        } else if (runTask.status === "pending") {
          toSchedule.add(conv.id);
        } else if (runTask.status === "waiting") {
          const remainingTools = tx
            .listTasksForRun(runId)
            .filter((t) => t.kind === "tool" && t.status !== "terminal");
          if (remainingTools.length === 0) {
            this.applyPostToolsBoundary(tx, conv, runTask, pendingEvents);
            runTask.status = "pending";
            runTask.updatedAt = now;
            tx.saveTask(runTask);
            toSchedule.add(conv.id);
          } else if (remainingTools.some((t) => t.status === "pending")) {
            toSchedule.add(conv.id);
          }
        } else if (runTask.status === "sleeping") {
          if (runTask.wakeAt !== undefined && runTask.wakeAt <= now) {
            runTask.status = "pending";
            runTask.wakeAt = undefined;
            runTask.updatedAt = now;
            tx.saveTask(runTask);
            toSchedule.add(conv.id);
          } else if (runTask.wakeAt !== undefined) {
            toArmTimers.push({ taskId: runTask.id, conversationId: conv.id, wakeAt: runTask.wakeAt });
          }
        }
      }
    });

    this.emitAll(pendingEvents);

    for (const item of toArmTimers) {
      this.armTimer(item.taskId, item.conversationId, item.wakeAt);
    }
    for (const convId of toSchedule) {
      this.scheduleConversation(convId);
    }
  }

  /**
   * Non-destructively stop in-memory loops, timers, and active AbortControllers
   * without marking durable tasks aborted or submissions unanswered, so a
   * subsequent `bootRecover()` resumes every interrupted run cleanly.
   */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const [, handle] of this.timers) {
      this.clock.clearTimeout(handle);
    }
    this.timers.clear();
    for (const [, ac] of this.abortControllers) {
      ac.abort();
    }
    this.abortControllers.clear();
    this.rescheduleRequested.clear();
    const pendingLoops = [...this.activeLoopPromises.values()];
    if (pendingLoops.length > 0) {
      await Promise.allSettled(pendingLoops);
    }
  }

  /**
   * Compact older active context entries into a durable summary entry and advance
   * `conversation.contextHeadEntryId` to `firstKeptEntryId` atomically.
   */
  async compact(conversationId: string, abortSignal?: AbortSignal): Promise<EntryRecord | null> {
    return this.compactInternal(conversationId, null, { abortSignal });
  }

  private async compactInternal(
    conversationId: string,
    providedModel: LanguageModel | null,
    options?: { runTask?: TaskRecord; abortSignal?: AbortSignal },
  ): Promise<EntryRecord | null> {
    const plan = this.storage.transaction((tx) => {
      const conv = tx.getConversation(conversationId);
      if (!conv) {
        if (!options?.runTask) {
          throw new Error(`Conversation "${conversationId}" not found`);
        }
        return null;
      }
      if (options?.runTask) {
        const runTask = tx.getTask(options.runTask.id);
        if (!runTask || runTask.epoch !== options.runTask.epoch || runTask.abortRequested) {
          return null;
        }
      }
      const rawEntries = tx.listEntries(conv.id, conv.contextHeadEntryId ?? undefined);
      const latestHead = findLatestHeadMarker(rawEntries);
      const activeEntries = deriveActiveContext(rawEntries, conv.contextHeadEntryId);
      const cut = selectCut(
        activeEntries,
        this.compactionKeepRecentTokens,
        latestHead ? latestHead.id : null,
      );
      if (cut === undefined) return null;
      const firstKept = activeEntries[cut];
      if (!firstKept) return null;
      if (isStaleHead(conv.contextHeadEntryId, firstKept.id)) return null;
      return {
        scope: conv.scope,
        toSummarize: activeEntries.slice(0, cut),
        firstKeptEntryId: firstKept.id,
      };
    });

    if (!plan) return null;
    const model = providedModel ?? this.modelProvider(plan.scope);
    if (!model) return null;

    const summaryText = await this.compactionSummarize(
      plan.toSummarize,
      model,
      options?.abortSignal,
    );

    const events: HarnessEvent[] = [];
    const committed = this.storage.transaction((tx) => {
      const conv = tx.getConversation(conversationId);
      if (!conv) return null;
      if (options?.runTask) {
        const runTask = tx.getTask(options.runTask.id);
        if (!runTask || runTask.epoch !== options.runTask.epoch || runTask.abortRequested) {
          return null;
        }
      }
      if (isStaleHead(conv.contextHeadEntryId, plan.firstKeptEntryId)) {
        return null;
      }
      const now = this.clock.now();
      const summaryEntry = tx.appendEntry(
        createSummaryEntry(conv.id, plan.firstKeptEntryId, summaryText, now, {
          compactedCount: plan.toSummarize.length,
        }),
      );
      conv.contextHeadEntryId = plan.firstKeptEntryId;
      conv.updatedAt = now;
      tx.saveConversation(conv);
      events.push({ type: "entry", conversationId: conv.id, entry: summaryEntry });
      return summaryEntry;
    });

    this.emitAll(events);
    return committed;
  }

  /** Wait deterministically until a conversation has no active run and no active loop. */
  waitForIdle(conversationId: string): Promise<void> {
    const isIdle = this.storage.transaction((tx) => {
      const conv = tx.getConversation(conversationId);
      return (!conv || conv.activeRunId === null) && !this.activeLoops.has(conversationId);
    });
    if (isIdle) return Promise.resolve();
    return new Promise((resolve) => {
      const list = this.idleWaiters.get(conversationId) ?? [];
      list.push(resolve);
      this.idleWaiters.set(conversationId, list);
    });
  }

  /** Wait deterministically until a conversation becomes idle OR pauses on a sleeping/parked task. */
  waitForSettledOrSleeping(conversationId: string): Promise<void> {
    const isPaused = this.storage.transaction((tx) => {
      const conv = tx.getConversation(conversationId);
      if (!conv || conv.activeRunId === null) return !this.activeLoops.has(conversationId);
      const tasks = tx.listTasksForRun(conv.activeRunId);
      return !this.activeLoops.has(conversationId) && tasks.some((t) => t.status === "sleeping" || t.status === "waiting");
    });
    if (isPaused) return Promise.resolve();
    return new Promise((resolve) => {
      const list = this.pauseWaiters.get(conversationId) ?? [];
      list.push(resolve);
      this.pauseWaiters.set(conversationId, list);
    });
  }

  private hasRunnableWork(conversationId: string): boolean {
    return this.storage.transaction((tx) => {
      const conv = tx.getConversation(conversationId);
      if (!conv || !conv.activeRunId) return false;
      const runTask = tx.getTask(conv.activeRunId);
      if (!runTask || runTask.status === "terminal" || runTask.abortRequested) return false;
      const now = this.clock.now();
      if (runTask.status === "pending") return true;
      if (runTask.status === "sleeping") {
        return runTask.wakeAt !== undefined && runTask.wakeAt <= now;
      }
      if (runTask.status === "waiting") {
        const tools = tx
          .listTasksForRun(runTask.runId)
          .filter((t) => t.kind === "tool" && t.status !== "terminal");
        if (tools.length === 0) return true;
        const nextTool = tools[0]!;
        if (nextTool.status === "pending") return true;
        if (nextTool.status === "sleeping" || nextTool.status === "waiting") {
          return sleepDue(
            { until: nextTool.wakeAt, signals: nextTool.signalKeys },
            nextTool.signalMemos,
            now,
          );
        }
      }
      return false;
    });
  }

  private scheduleConversation(conversationId: string): void {
    if (this.shuttingDown) return;
    if (this.activeLoops.has(conversationId)) {
      this.rescheduleRequested.add(conversationId);
      return;
    }
    this.activeLoops.add(conversationId);
    const loop = this.driveConversation(conversationId)
      .catch((err) => {
        if (this.shuttingDown) return;
        // Fault the active run visibly rather than leaking an unhandled rejection
        const events: HarnessEvent[] = [];
        this.storage.transaction((tx) => {
          const conv = tx.getConversation(conversationId);
          if (!conv || !conv.activeRunId) return;
          const runId = conv.activeRunId;
          const now = this.clock.now();
          for (const task of tx.listTasksForRun(runId)) {
            if (task.status !== "terminal") {
              task.status = "terminal";
              task.updatedAt = now;
              tx.saveTask(task);
            }
          }
          this.endRunWithFailure(
            tx,
            conv,
            runId,
            "faulted",
            sanitizeErrorDetail(err),
            false,
            now,
            events,
          );
        });
        this.emitAll(events);
      })
      .finally(() => {
        this.activeLoops.delete(conversationId);
        this.activeLoopPromises.delete(conversationId);
        const hadReschedule = this.rescheduleRequested.delete(conversationId);
        if (!this.shuttingDown && (hadReschedule || this.hasRunnableWork(conversationId))) {
          if (this.hasRunnableWork(conversationId)) {
            this.scheduleConversation(conversationId);
            return;
          }
        }
        this.notifyPauseWaiters(conversationId);
        this.notifyIdleIfIdle(conversationId);
      });
    this.activeLoopPromises.set(conversationId, loop);
  }

  private async driveConversation(conversationId: string): Promise<void> {
    while (!this.shuttingDown) {
      const nextStep = this.storage.transaction((tx) => {
        const conv = tx.getConversation(conversationId);
        if (!conv || !conv.activeRunId) {
          return { action: "done" as const };
        }
        const runTask = tx.getTask(conv.activeRunId);
        if (!runTask || runTask.status === "terminal" || runTask.abortRequested) {
          return { action: "done" as const };
        }
        if (runTask.status === "sleeping") {
          if (runTask.wakeAt !== undefined && runTask.wakeAt <= this.clock.now()) {
            runTask.status = "pending";
            runTask.wakeAt = undefined;
            runTask.updatedAt = this.clock.now();
            tx.saveTask(runTask);
            return { action: "generate" as const, conv, runTask };
          }
          return { action: "sleep" as const, taskId: runTask.id, wakeAt: runTask.wakeAt };
        }
        if (runTask.status === "waiting") {
          const tools = tx
            .listTasksForRun(runTask.runId)
            .filter((t) => t.kind === "tool" && t.status !== "terminal");
          if (tools.length === 0) {
            // All tools finished: apply postTools boundary (steers) and move to next turn
            const events: HarnessEvent[] = [];
            this.applyPostToolsBoundary(tx, conv, runTask, events);
            runTask.status = "pending";
            runTask.updatedAt = this.clock.now();
            tx.saveTask(runTask);
            return { action: "generate" as const, conv, runTask, events };
          }
          const nextTool = tools[0]!;
          if (nextTool.status === "sleeping" || nextTool.status === "waiting") {
            const now = this.clock.now();
            if (sleepDue({ until: nextTool.wakeAt, signals: nextTool.signalKeys }, nextTool.signalMemos, now)) {
              const woken = sleepWake(
                { until: nextTool.wakeAt, signals: nextTool.signalKeys },
                nextTool.signalMemos,
                now,
              );
              if (woken) {
                nextTool.signalMemos = woken.nextMemos;
                nextTool.wakeReason = woken.wake;
                nextTool.status = "pending";
                nextTool.wakeAt = undefined;
                nextTool.updatedAt = now;
                tx.saveTask(nextTool);
                return { action: "tool" as const, conv, runTask, toolTask: nextTool };
              }
            }
            return { action: "sleep" as const, taskId: nextTool.id, wakeAt: nextTool.wakeAt };
          }
          return { action: "tool" as const, conv, runTask, toolTask: nextTool };
        }
        return { action: "generate" as const, conv, runTask };
      });

      if (nextStep.action === "done") return;

      if (nextStep.action === "sleep") {
        if (nextStep.wakeAt !== undefined) {
          this.armTimer(nextStep.taskId, conversationId, nextStep.wakeAt);
        }
        this.emitAll([
          { type: "sleeping", conversationId, taskId: nextStep.taskId, wakeAt: nextStep.wakeAt },
        ]);
        return;
      }

      if (nextStep.action === "tool") {
        await this.executeToolTask(nextStep.conv, nextStep.runTask, nextStep.toolTask);
        continue;
      }

      if (nextStep.events && nextStep.events.length > 0) {
        this.emitAll(nextStep.events);
      }

      await this.executeGenerationStep(nextStep.conv, nextStep.runTask);
    }
  }

  private async executeGenerationStep(conv: ConversationRecord, runTask: TaskRecord): Promise<void> {
    const model = this.modelProvider(conv.scope);
    if (!model) {
      const events: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const r = tx.getTask(runTask.id);
        if (!c || !r || r.epoch !== runTask.epoch || r.abortRequested) return;
        const now = this.clock.now();
        r.status = "terminal";
        r.updatedAt = now;
        tx.saveTask(r);
        this.endRunWithFailure(
          tx,
          c,
          runTask.runId,
          "no_model",
          "No language model is configured for this scope",
          false,
          now,
          events,
        );
      });
      this.emitAll(events);
      return;
    }

    if (runTask.turnCount >= this.maxTurns) {
      const events: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const r = tx.getTask(runTask.id);
        if (!c || !r || r.epoch !== runTask.epoch || r.abortRequested) return;
        const now = this.clock.now();
        r.status = "terminal";
        r.updatedAt = now;
        tx.saveTask(r);
        this.endRunWithFailure(
          tx,
          c,
          runTask.runId,
          "turn_limit",
          `Reached maximum turns (${this.maxTurns})`,
          true,
          now,
          events,
        );
      });
      this.emitAll(events);
      return;
    }

    // Auto-compact before generation when active context exceeds maxContextTokens
    const preCompact = this.storage.transaction((tx) => {
      const c = tx.getConversation(conv.id);
      const r = tx.getTask(runTask.id);
      if (!c || !r || r.epoch !== runTask.epoch || r.abortRequested) return null;
      const raw = tx.listEntries(c.id, c.contextHeadEntryId ?? undefined);
      return { headEntryId: c.contextHeadEntryId, raw };
    });
    if (!preCompact) return;
    const preActive = deriveActiveContext(preCompact.raw, preCompact.headEntryId);
    if (estimateContextTokens(preActive) > this.compactionMaxContextTokens) {
      const compactAc = new AbortController();
      this.abortControllers.set(runTask.runId, compactAc);
      try {
        await this.compactInternal(conv.id, model, { runTask, abortSignal: compactAc.signal });
      } catch (err) {
        if (this.shuttingDown || compactAc.signal.aborted) return;
        this.onPromptError?.(err, "compaction");
      } finally {
        this.abortControllers.delete(runTask.runId);
      }
      if (this.shuttingDown) return;
    }

    // Prepare system prompt & offered tools (positive role allowlist + closed-mission gate!)
    const missionClosed =
      conv.role === "mission" && this.journal?.isMissionClosed?.(conv.scope) === true;
    const offeredTools = missionClosed ? [] : this.registry.getToolsForRole(conv.role);
    const sections = this.registry.getSectionsForRole(conv.role);
    const contextSnapshot = this.storage.transaction((tx) => {
      const c = tx.getConversation(conv.id);
      if (!c) return null;
      const raw = tx.listEntries(c.id, c.contextHeadEntryId ?? undefined);
      return { headEntryId: c.contextHeadEntryId, raw };
    });
    if (!contextSnapshot) return;
    const latestHead = findLatestHeadMarker(contextSnapshot.raw);
    const activeEntries = deriveActiveContext(contextSnapshot.raw, contextSnapshot.headEntryId);
    const shown = replaySections(activeEntries);
    const desired = await renderSections(
      sections,
      { role: conv.role, scope: conv.scope },
      shown,
      (err, section) => {
        if (this.onPromptError) {
          this.onPromptError(err, section.key);
        } else {
          console.error(`[harness] prompt section "${section.key}" failed:`, err);
        }
      },
    );
    const sysPlan = planSystemEntry(
      {
        entries: activeEntries,
        headEntryId: latestHead ? latestHead.id : contextSnapshot.headEntryId,
      },
      desired,
      offeredTools,
      this.clock.now(),
    );

    const startEvents: HarnessEvent[] = [];
    const prepared = this.storage.transaction((tx) => {
      const c = tx.getConversation(conv.id);
      const r = tx.getTask(runTask.id);
      if (!c || !r || r.epoch !== runTask.epoch || r.abortRequested) {
        return null;
      }
      const now = this.clock.now();
      if (sysPlan) {
        const sysEntry = tx.appendEntry({
          conversationId: c.id,
          kind: "system",
          role: "system",
          contentJson: JSON.stringify({ sections: sysPlan.sections, tools: sysPlan.tools }),
          systemFingerprint: sysPlan.systemFingerprint,
          toolFingerprint: sysPlan.toolFingerprint,
          taskId: r.id,
          runId: r.runId,
          createdAt: now,
        });
        startEvents.push({ type: "entry", conversationId: c.id, entry: sysEntry });
      }
      r.status = "running";
      r.attempt += 1;
      r.updatedAt = now;
      tx.saveTask(r);

      c.liveState.generation = { attempt: r.attempt, partialText: "" };
      c.streamVersion += 1;
      c.updatedAt = now;
      tx.saveConversation(c);
      startEvents.push({
        type: "live",
        conversationId: c.id,
        streamVersion: c.streamVersion,
        liveState: c.liveState,
      });

      const rawEntries = tx.listEntries(c.id, c.contextHeadEntryId ?? undefined);
      const entries = deriveActiveContext(rawEntries, c.contextHeadEntryId);
      return { attempt: r.attempt, epoch: r.epoch, entries };
    });

    if (!prepared) return;
    this.emitAll(startEvents);

    const systemPrompt = composeSystemPrompt(desired);
    const messages = buildModelMessages(prepared.entries);
    const sdkTools: ToolSet = {};
    for (const def of offeredTools) {
      sdkTools[def.name] = tool({
        description: def.description,
        inputSchema: def.inputSchema,
      });
    }

    const abortController = new AbortController();
    this.abortControllers.set(runTask.runId, abortController);

    // Throttled partial-delta publisher that drains/invalidates before final settlement
    let partialText = "";
    let throttleTimer: unknown = undefined;
    let throttleClosed = false;

    const flushPartial = () => {
      throttleTimer = undefined;
      if (throttleClosed) return;
      const evs: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const r = tx.getTask(runTask.id);
        if (!c || !r || r.epoch !== prepared.epoch || r.abortRequested || !c.liveState.generation) {
          return;
        }
        c.liveState.generation.partialText = partialText;
        c.streamVersion += 1;
        c.updatedAt = this.clock.now();
        tx.saveConversation(c);
        evs.push({
          type: "live",
          conversationId: c.id,
          streamVersion: c.streamVersion,
          liveState: c.liveState,
        });
      });
      this.emitAll(evs);
    };

    const schedulePartialFlush = () => {
      if (throttleClosed || throttleTimer !== undefined) return;
      throttleTimer = this.clock.setTimeout(flushPartial, this.partialThrottleMs);
    };

    const stopThrottle = () => {
      throttleClosed = true;
      if (throttleTimer !== undefined) {
        this.clock.clearTimeout(throttleTimer);
        throttleTimer = undefined;
      }
    };

    const collectedToolCalls: Array<{
      id: string;
      name: string;
      args: unknown;
      invalid?: boolean;
      errorDetail?: string;
    }> = [];
    let streamError: unknown = null;
    let streamAborted = false;
    let usageDelta: UsageSummary | null = null;

    try {
      const result = streamText({
        model,
        ...(systemPrompt.length > 0 ? { system: systemPrompt } : {}),
        messages,
        ...(Object.keys(sdkTools).length > 0 ? { tools: sdkTools } : {}),
        maxRetries: 0,
        abortSignal: abortController.signal,
        onError: () => {
          // Handled durably via `part.type === "error"` on `result.stream`
        },
      });

      for await (const part of result.stream) {
        if (part.type === "text-delta") {
          partialText += part.text;
          schedulePartialFlush();
        } else if (part.type === "tool-call") {
          const invalid = "invalid" in part && part.invalid === true;
          const errDetail =
            "error" in part && part.error !== undefined
              ? sanitizeErrorDetail(part.error)
              : undefined;
          collectedToolCalls.push({
            id: part.toolCallId,
            name: part.toolName,
            args: part.input,
            invalid,
            errorDetail: errDetail,
          });
        } else if (part.type === "error") {
          streamError = part.error;
        } else if (part.type === "abort") {
          streamAborted = true;
        } else if (part.type === "finish") {
          usageDelta = {
            inputTokens: part.totalUsage.inputTokens ?? 0,
            outputTokens: part.totalUsage.outputTokens ?? 0,
            totalTokens: part.totalUsage.totalTokens ?? 0,
            cacheReadTokens: part.totalUsage.inputTokenDetails?.cacheReadTokens,
            cacheWriteTokens: part.totalUsage.inputTokenDetails?.cacheWriteTokens,
            reasoningTokens: part.totalUsage.outputTokenDetails?.reasoningTokens,
          };
        }
      }
    } catch (err) {
      if (abortController.signal.aborted) {
        streamAborted = true;
      } else {
        streamError = err;
      }
    } finally {
      stopThrottle();
      this.abortControllers.delete(runTask.runId);
    }

    // Handle abort (or epoch mismatch from concurrent abort)
    if (streamAborted) {
      if (this.shuttingDown) return;
      const evs: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const r = tx.getTask(runTask.id);
        if (!c || !r || r.epoch !== prepared.epoch) return;
        const now = this.clock.now();
        r.status = "terminal";
        r.updatedAt = now;
        tx.saveTask(r);
        this.endRunWithFailure(tx, c, runTask.runId, "aborted", "Stream aborted", true, now, evs);
      });
      this.emitAll(evs);
      return;
    }

    // Handle stream error -> durable retry backoff or terminal model_error
    if (streamError !== null) {
      const detail = sanitizeErrorDetail(streamError);
      const retryIndex = prepared.attempt - 1;
      const evs: HarnessEvent[] = [];
      const backoffMs = this.retryBackoffMs[retryIndex];

      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const r = tx.getTask(runTask.id);
        if (!c || !r || r.epoch !== prepared.epoch || r.abortRequested) return;
        const now = this.clock.now();

        if (backoffMs !== undefined) {
          const wakeAt = now + backoffMs;
          r.status = "sleeping";
          r.wakeAt = wakeAt;
          r.updatedAt = now;
          tx.saveTask(r);
          c.liveState.generation = {
            attempt: r.attempt,
            partialText,
            aborted: true,
            retryFrom: now,
            retryAt: wakeAt,
          };
          c.streamVersion += 1;
          c.updatedAt = now;
          tx.saveConversation(c);
          evs.push({
            type: "live",
            conversationId: c.id,
            streamVersion: c.streamVersion,
            liveState: c.liveState,
          });
        } else {
          r.status = "terminal";
          r.updatedAt = now;
          tx.saveTask(r);
          this.endRunWithFailure(tx, c, runTask.runId, "model_error", detail, true, now, evs);
        }
      });
      this.emitAll(evs);
      return;
    }

    // Successful generation step!
    if (collectedToolCalls.length > 0) {
      const evs: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const r = tx.getTask(runTask.id);
        if (!c || !r || r.epoch !== prepared.epoch || r.abortRequested) return;
        const now = this.clock.now();

        if (usageDelta) {
          c.liveState.usage = mergeUsage(c.liveState.usage, usageDelta);
        }
        r.attempt = 0;
        r.turnCount += 1;
        if (c.liveState.run) {
          c.liveState.run.turns = r.turnCount;
        }

        const assistantEntry = tx.appendEntry({
          conversationId: c.id,
          kind: "assistant",
          role: "assistant",
          contentJson: JSON.stringify({
            text: partialText,
            toolCalls: collectedToolCalls.map((tc) => ({
              id: tc.id,
              name: tc.name,
              args: tc.args,
            })),
          }),
          taskId: r.id,
          runId: r.runId,
          createdAt: now,
        });
        evs.push({ type: "entry", conversationId: c.id, entry: assistantEntry });

        const slots = [];
        for (let callIndex = 0; callIndex < collectedToolCalls.length; callIndex++) {
          const tc = collectedToolCalls[callIndex]!;
          const toolDef = this.registry.resolveTool(c.role, tc.name);
          const taskId = `tool-${randomUUID()}`;
          const operationId = `${r.runId}:t${r.turnCount}:${tc.id}`;
          const toolTask: TaskRecord = {
            id: taskId,
            conversationId: c.id,
            runId: r.runId,
            kind: "tool",
            status: "pending",
            epoch: 1,
            attempt: 0,
            restarts: 0,
            turnCount: r.turnCount,
            callIndex,
            toolCallId: tc.id,
            toolName: tc.name,
            operationId,
            replayPolicy: toolDef?.replay ?? "unsafe",
            argsJson: tc.invalid ? undefined : JSON.stringify(tc.args ?? {}),
            checkpointJson: tc.invalid
              ? JSON.stringify({ invalidToolCall: true, errorDetail: tc.errorDetail })
              : undefined,
            abortRequested: false,
            runKind: r.runKind,
            createdAt: now,
            updatedAt: now,
          };
          tx.saveTask(toolTask);
          slots.push({
            taskId,
            callId: tc.id,
            toolName: tc.name,
            status: "pending" as const,
          });
        }

        r.status = "waiting";
        r.updatedAt = now;
        tx.saveTask(r);

        delete c.liveState.generation;
        c.liveState.tools = slots;
        c.streamVersion += 1;
        c.updatedAt = now;
        tx.saveConversation(c);
        evs.push({
          type: "live",
          conversationId: c.id,
          streamVersion: c.streamVersion,
          liveState: c.liveState,
        });
      });
      this.emitAll(evs);
      return;
    }

    // Final assistant response (no tool calls)
    const hooks = this.registry.getHooksForRole(conv.role);
    let yieldContinue = false;
    let yieldPrompt: string | undefined;

    for (const hook of hooks) {
      if (!hook.onYield) continue;
      const decision = await hook.onYield({
        conversationId: conv.id,
        runId: runTask.runId,
        assistantText: partialText,
        turns: runTask.turnCount + 1,
        maxTurns: this.maxTurns,
        scope: conv.scope,
      });
      if (decision.action === "continue") {
        yieldContinue = true;
        yieldPrompt = decision.prompt;
        break;
      }
    }

    const evs: HarnessEvent[] = [];
    this.storage.transaction((tx) => {
      const c = tx.getConversation(conv.id);
      const r = tx.getTask(runTask.id);
      if (!c || !r || r.epoch !== prepared.epoch || r.abortRequested) return;
      const now = this.clock.now();

      if (usageDelta) {
        c.liveState.usage = mergeUsage(c.liveState.usage, usageDelta);
      }
      r.attempt = 0;
      r.turnCount += 1;
      if (c.liveState.run) {
        c.liveState.run.turns = r.turnCount;
      }

      const journalSeq =
        partialText.trim().length > 0
          ? (this.journal?.recordAssistantReply?.(c.scope, partialText, r.runId) ?? undefined)
          : undefined;
      const assistantEntry = tx.appendEntry({
        conversationId: c.id,
        kind: "assistant",
        role: "assistant",
        contentJson: JSON.stringify({ text: partialText }),
        ...(journalSeq !== undefined ? { journalSeq } : {}),
        taskId: r.id,
        runId: r.runId,
        createdAt: now,
      });
      evs.push({ type: "entry", conversationId: c.id, entry: assistantEntry });

      if (yieldContinue && r.turnCount < this.maxTurns) {
        if (yieldPrompt) {
          const contEntry = tx.appendEntry({
            conversationId: c.id,
            kind: "user",
            role: "user",
            contentJson: JSON.stringify({ text: yieldPrompt }),
            taskId: r.id,
            runId: r.runId,
            createdAt: now,
          });
          evs.push({ type: "entry", conversationId: c.id, entry: contEntry });
        }
        r.status = "pending";
        r.updatedAt = now;
        tx.saveTask(r);
        delete c.liveState.generation;
        c.streamVersion += 1;
        c.updatedAt = now;
        tx.saveConversation(c);
        evs.push({
          type: "live",
          conversationId: c.id,
          streamVersion: c.streamVersion,
          liveState: c.liveState,
        });
        return;
      }

      // Settle current run as done
      r.status = "terminal";
      r.updatedAt = now;
      tx.saveTask(r);

      const subIds = c.liveState.run?.submissionIds ?? [];
      for (const subId of subIds) {
        const sub = tx.getSubmission(subId);
        if (sub && sub.status === "placed") {
          sub.status = "done";
          sub.answerEntryId = assistantEntry.id;
          sub.updatedAt = now;
          tx.saveSubmission(sub);
          evs.push({ type: "submission", conversationId: c.id, submission: sub });
        }
      }

      c.activeRunId = null;
      this.lastRunIdByConv.set(c.id, r.runId);
      delete c.liveState.run;
      delete c.liveState.generation;
      delete c.liveState.tools;
      delete c.liveState.runFailure;
      c.streamVersion += 1;
      c.updatedAt = now;
      tx.saveConversation(c);
      evs.push({
        type: "live",
        conversationId: c.id,
        streamVersion: c.streamVersion,
        liveState: c.liveState,
      });

      // Final boundary: check if queued followUp (or steer) submissions exist!
      const queued = tx.listSubmissions(c.id).filter((s) => s.status === "queued");
      if (queued.length > 0) {
        const picked = this.followUpMode === "all" ? queued : queued.slice(0, 1);
        const placedIds: string[] = [];
        let firstEntryId: number | undefined;
        for (const q of picked) {
          const placedEntry = this.appendUserEntry(tx, c, q, now, evs);
          firstEntryId ??= placedEntry.id;
          q.status = "placed";
          q.entryId = placedEntry.id;
          q.updatedAt = now;
          tx.saveSubmission(q);
          evs.push({ type: "submission", conversationId: c.id, submission: q });
          placedIds.push(q.id);
        }
        this.startNewRun(tx, c, placedIds, r.runKind, now, evs, firstEntryId);
      }
    });
    this.emitAll(evs);
  }

  private async executeToolTask(
    conv: ConversationRecord,
    runTask: TaskRecord,
    toolTask: TaskRecord,
  ): Promise<void> {
    const toolName = toolTask.toolName ?? "";

    // Closed-mission gate: refuse any tool invocation BEFORE def.execute() or side effects run
    if (conv.role === "mission" && this.journal?.isMissionClosed?.(conv.scope) === true) {
      const evs: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const t = tx.getTask(toolTask.id);
        if (!c || !t || t.epoch !== toolTask.epoch || t.abortRequested) return;
        this.commitToolResultInTx(
          tx,
          c,
          t,
          { output: "Tools are disabled because this mission is closed.", isError: true },
          this.clock.now(),
          evs,
        );
      });
      this.emitAll(evs);
      return;
    }

    const def = this.registry.resolveTool(conv.role, toolName);

    // Check malformed/invalid tool-call JSON from streamText
    if (toolTask.argsJson === undefined) {
      const evs: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const t = tx.getTask(toolTask.id);
        if (!c || !t || t.epoch !== toolTask.epoch || t.abortRequested) return;
        this.commitToolResultInTx(
          tx,
          c,
          t,
          { output: `Malformed arguments for tool "${toolName}".`, isError: true },
          this.clock.now(),
          evs,
        );
      });
      this.emitAll(evs);
      return;
    }

    // Positive allowlist check on invocation
    if (!def) {
      const evs: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const t = tx.getTask(toolTask.id);
        if (!c || !t || t.epoch !== toolTask.epoch || t.abortRequested) return;
        this.commitToolResultInTx(
          tx,
          c,
          t,
          { output: `Tool "${toolName}" is not permitted for role "${conv.role}".`, isError: true },
          this.clock.now(),
          evs,
        );
      });
      this.emitAll(evs);
      return;
    }

    // Check operation receipt before executing anything
    if (toolTask.operationId) {
      const existingReceipt = this.storage.transaction((tx) =>
        tx.getReceipt(toolTask.operationId!, conv.id),
      );
      if (existingReceipt) {
        const evs: HarnessEvent[] = [];
        this.storage.transaction((tx) => {
          const c = tx.getConversation(conv.id);
          const t = tx.getTask(toolTask.id);
          if (!c || !t || t.epoch !== toolTask.epoch || t.abortRequested) return;
          this.commitToolResultInTx(tx, c, t, existingReceipt.result, this.clock.now(), evs);
        });
        this.emitAll(evs);
        return;
      }
    }

    // Parse & validate arguments with Zod
    let rawArgs: unknown;
    try {
      rawArgs = JSON.parse(toolTask.argsJson);
    } catch {
      const evs: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const t = tx.getTask(toolTask.id);
        if (!c || !t || t.epoch !== toolTask.epoch || t.abortRequested) return;
        this.commitToolResultInTx(
          tx,
          c,
          t,
          { output: `Invalid JSON arguments for tool "${toolName}".`, isError: true },
          this.clock.now(),
          evs,
        );
      });
      this.emitAll(evs);
      return;
    }

    let validated = def.inputSchema.safeParse(rawArgs);
    if (!validated.success) {
      const validationMsg = validated.error.message;
      const evs: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const t = tx.getTask(toolTask.id);
        if (!c || !t || t.epoch !== toolTask.epoch || t.abortRequested) return;
        this.commitToolResultInTx(
          tx,
          c,
          t,
          { output: `Invalid arguments for tool "${toolName}": ${validationMsg}`, isError: true },
          this.clock.now(),
          evs,
        );
      });
      this.emitAll(evs);
      return;
    }

    // Run beforeTool hooks on initial execution (not post-wake)
    const hooks = this.registry.getHooksForRole(conv.role);
    if (!toolTask.wakeReason) {
      for (const hook of hooks) {
        if (!hook.beforeTool) continue;
        const decision = await hook.beforeTool({
          conversationId: conv.id,
          runId: runTask.runId,
          tool: def,
          args: validated.data,
          scope: conv.scope,
        });
        if (decision.action === "block") {
          const evs: HarnessEvent[] = [];
          this.storage.transaction((tx) => {
            const c = tx.getConversation(conv.id);
            const t = tx.getTask(toolTask.id);
            if (!c || !t || t.epoch !== toolTask.epoch || t.abortRequested) return;
            this.commitToolResultInTx(
              tx,
              c,
              t,
              { output: `Blocked by policy: ${decision.reason}`, isError: true },
              this.clock.now(),
              evs,
            );
          });
          this.emitAll(evs);
          return;
        }
        if (decision.action === "rewrite") {
          validated = def.inputSchema.safeParse(decision.args);
          if (!validated.success) {
            const rewriteErrMsg = validated.error.message;
            const evs: HarnessEvent[] = [];
            this.storage.transaction((tx) => {
              const c = tx.getConversation(conv.id);
              const t = tx.getTask(toolTask.id);
              if (!c || !t || t.epoch !== toolTask.epoch || t.abortRequested) return;
              this.commitToolResultInTx(
                tx,
                c,
                t,
                { output: `Rewritten arguments failed validation: ${rewriteErrMsg}`, isError: true },
                this.clock.now(),
                evs,
              );
            });
            this.emitAll(evs);
            return;
          }
        }
        if (decision.action === "park") {
          const err = parkError(def, decision.park);
          if (err) {
            throw new Error(`Invalid hook park for tool "${toolName}": ${err}`);
          }
          checkSleep(decision.park, toolTask.signalMemos, toolTask.id);
          const evs: HarnessEvent[] = [];
          this.storage.transaction((tx) => {
            const c = tx.getConversation(conv.id);
            const t = tx.getTask(toolTask.id);
            if (!c || !t || t.epoch !== toolTask.epoch || t.abortRequested) return;
            const now = this.clock.now();
            t.status = "sleeping";
            t.wakeAt = decision.park.until;
            t.signalKeys = decision.park.signals;
            t.checkpointJson =
              decision.park.checkpoint !== undefined ? JSON.stringify(decision.park.checkpoint) : undefined;
            t.updatedAt = now;
            tx.saveTask(t);
            const slot = c.liveState.tools?.find((s) => s.taskId === t.id);
            if (slot) slot.status = "parked";
            c.streamVersion += 1;
            c.updatedAt = now;
            tx.saveConversation(c);
            evs.push({
              type: "live",
              conversationId: c.id,
              streamVersion: c.streamVersion,
              liveState: c.liveState,
            });
          });
          this.emitAll(evs);
          return;
        }
      }
    }

    // Commit durable execution intent BEFORE calling execute()
    const intentEvents: HarnessEvent[] = [];
    const intentEpoch = this.storage.transaction((tx) => {
      const c = tx.getConversation(conv.id);
      const t = tx.getTask(toolTask.id);
      if (!c || !t || t.epoch !== toolTask.epoch || t.abortRequested) return null;
      const now = this.clock.now();
      t.status = "running";
      t.attempt += 1;
      t.replayPolicy = def.replay;
      t.argsJson = JSON.stringify(validated.data);
      t.updatedAt = now;
      tx.saveTask(t);
      const slot = c.liveState.tools?.find((s) => s.taskId === t.id);
      if (slot) slot.status = "running";
      c.streamVersion += 1;
      c.updatedAt = now;
      tx.saveConversation(c);
      intentEvents.push({
        type: "live",
        conversationId: c.id,
        streamVersion: c.streamVersion,
        liveState: c.liveState,
      });
      return t.epoch;
    });

    if (intentEpoch === null) return;
    this.emitAll(intentEvents);

    const abortController = new AbortController();
    this.abortControllers.set(toolTask.id, abortController);
    const operationId = toolTask.operationId ?? toolTask.id;

    const ctx = attachBaseParkTracker({
      conversationId: conv.id,
      runId: runTask.runId,
      taskId: toolTask.id,
      callId: toolTask.toolCallId ?? toolTask.id,
      operationId,
      scope: conv.scope,
      abortSignal: abortController.signal,
      wake: toolTask.wakeReason,
      checkpoint: toolTask.checkpointJson ? JSON.parse(toolTask.checkpointJson) : undefined,
      readSignal: <T,>(token: SignalToken<T>, key: string) => {
        const latest = this.storage.transaction((tx) => tx.getTask(toolTask.id));
        return readSignal(latest?.signalMemos, token, key);
      },
      reportProgress: (update) => {
        const evs: HarnessEvent[] = [];
        this.storage.transaction((tx) => {
          const c = tx.getConversation(conv.id);
          const t = tx.getTask(toolTask.id);
          if (!c || !t || t.epoch !== intentEpoch || t.abortRequested) return;
          const slot = c.liveState.tools?.find((s) => s.taskId === t.id);
          if (!slot) return;
          if (update.output !== undefined) slot.output = update.output;
          if (update.details !== undefined) slot.details = update.details;
          c.streamVersion += 1;
          c.updatedAt = this.clock.now();
          tx.saveConversation(c);
          evs.push({
            type: "live",
            conversationId: c.id,
            streamVersion: c.streamVersion,
            liveState: c.liveState,
          });
        });
        this.emitAll(evs);
      },
      commitReceipt: (res) => {
        this.storage.transaction((tx) => {
          const t = tx.getTask(toolTask.id);
          if (!t || t.epoch !== intentEpoch || t.abortRequested) return;
          tx.saveReceipt({
            operationId,
            conversationId: conv.id,
            result: res,
            createdAt: this.clock.now(),
          });
        });
      },
    });

    let returned: ToolResult | import("./types").Park;
    try {
      returned = await def.execute(validated.data, ctx);
    } catch (err) {
      if (this.shuttingDown) return;
      returned = {
        output: `Tool "${toolName}" failed: ${sanitizeErrorDetail(err)}`,
        isError: true,
      };
    } finally {
      this.abortControllers.delete(toolTask.id);
    }
    if (this.shuttingDown) return;

    // Handle Park return
    if (isPark(returned)) {
      const pErr = parkError(def, returned, ctx);
      if (pErr) {
        const evs: HarnessEvent[] = [];
        this.storage.transaction((tx) => {
          const c = tx.getConversation(conv.id);
          const t = tx.getTask(toolTask.id);
          if (!c || !t || t.epoch !== intentEpoch || t.abortRequested) return;
          this.commitToolResultInTx(
            tx,
            c,
            t,
            { output: `Invalid park from tool "${toolName}": ${pErr}`, isError: true },
            this.clock.now(),
            evs,
          );
        });
        this.emitAll(evs);
        return;
      }

      const evs: HarnessEvent[] = [];
      this.storage.transaction((tx) => {
        const c = tx.getConversation(conv.id);
        const t = tx.getTask(toolTask.id);
        if (!c || !t || t.epoch !== intentEpoch || t.abortRequested) return;
        try {
          checkSleep(returned, t.signalMemos, t.id);
        } catch (err) {
          this.commitToolResultInTx(
            tx,
            c,
            t,
            { output: `Invalid sleep from tool "${toolName}": ${sanitizeErrorDetail(err)}`, isError: true },
            this.clock.now(),
            evs,
          );
          return;
        }
        const now = this.clock.now();
        t.status = "sleeping";
        t.wakeAt = returned.until;
        t.signalKeys = returned.signals;
        t.wakeReason = undefined;
        t.checkpointJson =
          returned.checkpoint !== undefined ? JSON.stringify(returned.checkpoint) : undefined;
        t.updatedAt = now;
        tx.saveTask(t);
        const slot = c.liveState.tools?.find((s) => s.taskId === t.id);
        if (slot) slot.status = "parked";
        c.streamVersion += 1;
        c.updatedAt = now;
        tx.saveConversation(c);
        evs.push({
          type: "live",
          conversationId: c.id,
          streamVersion: c.streamVersion,
          liveState: c.liveState,
        });
      });
      this.emitAll(evs);
      return;
    }

    // Truncate model-facing output cleanly
    const truncated = truncateToolOutput(returned.output, {
      maxBytes: this.toolOutputMaxBytes,
      maxLines: this.toolOutputMaxLines,
    });
    const boundedResult: ToolResult = {
      ...returned,
      output: truncated.text,
    };

    // Commit tool result atomically — fencing BOTH recordToolEvidence and tool settlement
    // inside the same transaction AFTER verifying epoch & abortRequested!
    const settleEvents: HarnessEvent[] = [];
    const committed = this.storage.transaction((tx) => {
      const c = tx.getConversation(conv.id);
      const t = tx.getTask(toolTask.id);
      if (!c || !t || t.epoch !== intentEpoch || t.abortRequested) return false;

      let journalSeq: number | undefined;
      if (this.journal?.recordToolEvidence) {
        const jRes = this.journal.recordToolEvidence(
          conv.scope,
          toolName,
          validated.data,
          boundedResult.output,
          runTask.runId,
        );
        if (!jRes.ok) {
          this.commitToolResultInTx(
            tx,
            c,
            t,
            { output: "Evidence discarded: mission closed before tool settlement.", isError: true },
            this.clock.now(),
            settleEvents,
          );
          return false;
        }
        if (jRes.journalSeq !== null) {
          journalSeq = jRes.journalSeq;
        }
      }

      this.commitToolResultInTx(
        tx,
        c,
        t,
        boundedResult,
        this.clock.now(),
        settleEvents,
        {
          droppedBytes: truncated.droppedBytes,
          droppedLines: truncated.droppedLines,
          journalSeq,
        },
      );
      return true;
    });

    if (settleEvents.length > 0) {
      this.emitAll(settleEvents);
    }
    if (!committed) return;

    // Run afterTool hooks with structuredOutput
    for (const hook of hooks) {
      if (!hook.afterTool) continue;
      await hook.afterTool({
        conversationId: conv.id,
        runId: runTask.runId,
        tool: def,
        args: validated.data,
        result: boundedResult,
        scope: conv.scope,
      });
    }
  }

  private commitToolResultInTx(
    tx: HarnessTransaction,
    conv: ConversationRecord,
    toolTask: TaskRecord,
    result: ToolResult,
    now: number,
    events: HarnessEvent[],
    meta?: { droppedBytes?: number; droppedLines?: number; journalSeq?: number },
  ): void {
    const entry = tx.appendEntry({
      conversationId: conv.id,
      kind: "tool-result",
      role: "tool",
      contentJson: JSON.stringify({
        toolCallId: toolTask.toolCallId ?? toolTask.id,
        toolName: toolTask.toolName ?? "",
        output: result.output,
        ...(result.structuredOutput !== undefined ? { structuredOutput: result.structuredOutput } : {}),
        ...(result.details !== undefined ? { details: result.details } : {}),
        ...(result.isError ? { isError: true } : {}),
      }),
      ...(meta?.journalSeq !== undefined ? { journalSeq: meta.journalSeq } : {}),
      taskId: toolTask.id,
      runId: toolTask.runId,
      createdAt: now,
    });
    events.push({ type: "entry", conversationId: conv.id, entry });

    toolTask.status = "terminal";
    toolTask.resultEntryId = entry.id;
    toolTask.updatedAt = now;
    tx.saveTask(toolTask);

    const slot = conv.liveState.tools?.find((s) => s.taskId === toolTask.id);
    if (slot) {
      slot.status = result.isError ? "error" : "done";
      slot.resultEntryId = entry.id;
      slot.output = undefined;
      slot.details = result.details;
      slot.droppedBytes = meta?.droppedBytes;
      slot.droppedLines = meta?.droppedLines;
    }
    conv.streamVersion += 1;
    conv.updatedAt = now;
    tx.saveConversation(conv);
    events.push({
      type: "live",
      conversationId: conv.id,
      streamVersion: conv.streamVersion,
      liveState: conv.liveState,
    });
  }

  private applyPostToolsBoundary(
    tx: HarnessTransaction,
    conv: ConversationRecord,
    runTask: TaskRecord,
    events: HarnessEvent[],
  ): void {
    const steers = tx
      .listSubmissions(conv.id)
      .filter((s) => s.status === "queued" && s.mode === "steer");
    if (steers.length === 0) return;

    const picked = this.steeringMode === "all" ? steers : steers.slice(0, 1);
    const now = this.clock.now();
    for (const s of picked) {
      const entry = this.appendUserEntry(tx, conv, s, now, events);
      s.status = "placed";
      s.entryId = entry.id;
      s.runId = runTask.runId;
      s.updatedAt = now;
      tx.saveSubmission(s);
      events.push({ type: "submission", conversationId: conv.id, submission: s });
      if (conv.liveState.run) {
        conv.liveState.run.submissionIds.push(s.id);
      }
    }
    conv.streamVersion += 1;
    conv.updatedAt = now;
    tx.saveConversation(conv);
    events.push({
      type: "live",
      conversationId: conv.id,
      streamVersion: conv.streamVersion,
      liveState: conv.liveState,
    });
  }

  private appendUserEntry(
    tx: HarnessTransaction,
    conv: ConversationRecord,
    sub: SubmissionRecord,
    now: number,
    events: HarnessEvent[],
  ): EntryRecord {
    const text = sub.payload.text ?? "";
    const journalSeq = this.journal?.recordUserChat?.(conv.scope, text, sub.requestId) ?? undefined;
    const entry = tx.appendEntry({
      conversationId: conv.id,
      kind: "user",
      role: "user",
      contentJson: JSON.stringify({
        text,
        ...(sub.payload.metadata ? { metadata: sub.payload.metadata } : {}),
      }),
      ...(journalSeq !== undefined ? { journalSeq } : {}),
      createdAt: now,
    });
    events.push({ type: "entry", conversationId: conv.id, entry });
    return entry;
  }

  private startNewRun(
    tx: HarnessTransaction,
    conv: ConversationRecord,
    submissionIds: string[],
    runKind: RunKind,
    now: number,
    events: HarnessEvent[],
    firstEntryId?: number,
  ): string {
    const runId = `run-${randomUUID()}`;
    const runTask: TaskRecord = {
      id: runId,
      conversationId: conv.id,
      runId,
      kind: "run",
      status: "pending",
      epoch: 1,
      attempt: 0,
      restarts: 0,
      turnCount: 0,
      abortRequested: false,
      runKind,
      createdAt: now,
      updatedAt: now,
    };
    tx.saveTask(runTask);

    for (const subId of submissionIds) {
      const sub = tx.getSubmission(subId);
      if (sub && sub.runId !== runId) {
        sub.runId = runId;
        sub.updatedAt = now;
        tx.saveSubmission(sub);
      }
    }

    conv.activeRunId = runId;
    delete conv.liveState.runFailure;
    delete conv.liveState.generation;
    delete conv.liveState.tools;
    conv.liveState.run = {
      runId,
      taskId: runId,
      submissionIds: [...submissionIds],
      turns: 0,
      startedAt: now,
      ...(firstEntryId !== undefined ? { firstEntryId } : {}),
    };
    conv.streamVersion += 1;
    conv.updatedAt = now;
    tx.saveConversation(conv);
    events.push({
      type: "live",
      conversationId: conv.id,
      streamVersion: conv.streamVersion,
      liveState: conv.liveState,
    });
    return runId;
  }

  private endRunWithFailure(
    tx: HarnessTransaction,
    conv: ConversationRecord,
    runId: string,
    reason: RunFailureReason,
    detail: string,
    retryable: boolean,
    now: number,
    events: HarnessEvent[],
  ): void {
    const subIds = conv.liveState.run?.submissionIds ?? [];
    for (const subId of subIds) {
      const sub = tx.getSubmission(subId);
      if (sub && sub.status === "placed") {
        sub.status = "unanswered";
        sub.failureReason = reason;
        sub.failureDetail = detail;
        sub.updatedAt = now;
        tx.saveSubmission(sub);
        events.push({ type: "submission", conversationId: conv.id, submission: sub });
      }
    }

    conv.activeRunId = null;
    this.lastRunIdByConv.set(conv.id, runId);
    delete conv.liveState.run;
    delete conv.liveState.generation;
    delete conv.liveState.tools;
    conv.liveState.runFailure = {
      runId,
      reason,
      detail,
      retryable,
    };
    conv.streamVersion += 1;
    conv.updatedAt = now;
    tx.saveConversation(conv);
    events.push({
      type: "live",
      conversationId: conv.id,
      streamVersion: conv.streamVersion,
      liveState: conv.liveState,
    });
  }

  private armTimer(taskId: string, conversationId: string, wakeAt: number): void {
    this.clearTimer(taskId);
    const delay = Math.max(0, wakeAt - this.clock.now());
    const handle = this.clock.setTimeout(() => {
      this.timers.delete(taskId);
      this.scheduleConversation(conversationId);
    }, delay);
    this.timers.set(taskId, handle);
  }

  private clearTimer(taskId: string): void {
    const existing = this.timers.get(taskId);
    if (existing !== undefined) {
      this.clock.clearTimeout(existing);
      this.timers.delete(taskId);
    }
  }

  private emitAll(events: readonly HarnessEvent[]): void {
    if (!this.events) return;
    for (const ev of events) {
      try {
        this.events.emit(ev);
      } catch {
        // Isolate observer failures so a bad subscriber never disrupts committed state
      }
    }
  }

  private notifyPauseWaiters(conversationId: string): void {
    const waiters = this.pauseWaiters.get(conversationId);
    if (!waiters || waiters.length === 0) return;
    this.pauseWaiters.delete(conversationId);
    for (const resolve of waiters) resolve();
  }

  private notifyIdleIfIdle(conversationId: string): void {
    const isIdle = this.storage.transaction((tx) => {
      const conv = tx.getConversation(conversationId);
      return (!conv || conv.activeRunId === null) && !this.activeLoops.has(conversationId);
    });
    if (!isIdle) return;
    this.emitAll([{ type: "idle", conversationId, runId: this.lastRunIdByConv.get(conversationId) }]);
    const waiters = this.idleWaiters.get(conversationId);
    if (!waiters || waiters.length === 0) return;
    this.idleWaiters.delete(conversationId);
    for (const resolve of waiters) resolve();
  }
}

function buildModelMessages(entries: readonly EntryRecord[]): ModelMessage[] {
  const messages: ModelMessage[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!entry) continue;
    if (entry.kind === "system" || entry.kind === "reset" || entry.kind === "tool-result") {
      continue;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(entry.contentJson) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (entry.kind === "user" || entry.kind === "compaction") {
      const text = typeof parsed.text === "string" ? parsed.text : "";
      messages.push({ role: "user", content: text });
    } else if (entry.kind === "assistant") {
      const a = parsed as ParsedAssistantEntry;
      const parts: Array<
        | { type: "text"; text: string }
        | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }
      > = [];
      if (a.text && a.text.length > 0) {
        parts.push({ type: "text", text: a.text });
      }
      const toolCalls = Array.isArray(a.toolCalls) ? a.toolCalls : [];
      for (const tc of toolCalls) {
        parts.push({
          type: "tool-call",
          toolCallId: tc.id,
          toolName: tc.name,
          input: tc.args ?? {},
        });
      }
      if (parts.length > 0) {
        messages.push({ role: "assistant", content: parts });
      }

      if (toolCalls.length > 0) {
        // Place each assistant's tool results directly after it in call order;
        // synthesize MISSING_RESULT_TEXT for any dangling tool call (pi-durable context.js:264-299).
        const resultsByCallId = new Map<string, ParsedToolResultEntry>();
        for (let next = index + 1; next < entries.length; next++) {
          const candidate = entries[next];
          if (!candidate) continue;
          if (candidate.kind === "assistant") break;
          if (candidate.kind !== "tool-result") continue;
          try {
            const tr = JSON.parse(candidate.contentJson) as ParsedToolResultEntry;
            if (typeof tr.toolCallId === "string" && !resultsByCallId.has(tr.toolCallId)) {
              resultsByCallId.set(tr.toolCallId, tr);
            }
          } catch {
            // Skip malformed tool-result entries; missing calls get synthesized error-text below
          }
        }

        for (const tc of toolCalls) {
          const tr = resultsByCallId.get(tc.id);
          if (tr) {
            messages.push({
              role: "tool",
              content: [
                {
                  type: "tool-result",
                  toolCallId: tr.toolCallId,
                  toolName: tr.toolName,
                  output: tr.isError
                    ? { type: "error-text", value: tr.output }
                    : { type: "text", value: tr.output },
                },
              ],
            });
          } else {
            messages.push({
              role: "tool",
              content: [
                {
                  type: "tool-result",
                  toolCallId: tc.id,
                  toolName: tc.name,
                  output: { type: "error-text", value: MISSING_RESULT_TEXT },
                },
              ],
            });
          }
        }
      }
    }
  }
  return messages;
}
