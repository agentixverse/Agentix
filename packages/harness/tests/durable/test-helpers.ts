import type { LanguageModel } from "ai";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import type {
  AgentRole,
  Clock,
  ConversationRecord,
  ConversationScope,
  DraftRevision,
  EntryRecord,
  EventSink,
  HarnessEvent,
  HarnessStoragePort,
  HarnessTransaction,
  OperationReceipt,
  SubmissionRecord,
  TaskRecord,
  UserPreferenceDoc,
} from "../../src/durable";

interface ScheduledTimer {
  id: number;
  fireAt: number;
  fn: () => void;
  cancelled: boolean;
}

export class FakeClock implements Clock {
  private currentTime: number;
  private nextTimerId = 1;
  private timers: ScheduledTimer[] = [];

  constructor(initialMs = 1_700_000_000_000) {
    this.currentTime = initialMs;
  }

  now(): number {
    return this.currentTime;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextTimerId++;
    this.timers.push({
      id,
      fireAt: this.currentTime + Math.max(0, ms),
      fn,
      cancelled: false,
    });
    return id;
  }

  clearTimeout(handle: unknown): void {
    const timer = this.timers.find((t) => t.id === handle);
    if (timer) timer.cancelled = true;
  }

  advance(ms: number): void {
    const target = this.currentTime + ms;
    while (true) {
      const next = this.timers
        .filter((t) => !t.cancelled && t.fireAt <= target)
        .sort((a, b) => a.fireAt - b.fireAt || a.id - b.id)[0];
      if (!next) break;
      this.currentTime = next.fireAt;
      next.cancelled = true;
      next.fn();
    }
    this.currentTime = target;
  }

  pendingCount(): number {
    return this.timers.filter((t) => !t.cancelled).length;
  }
}

export class EventCollector implements EventSink {
  readonly events: HarnessEvent[] = [];
  private waiters: Array<{
    predicate: (ev: HarnessEvent) => boolean;
    resolve: (ev: HarnessEvent) => void;
  }> = [];

  emit(event: HarnessEvent): void {
    this.events.push(event);
    for (let i = this.waiters.length - 1; i >= 0; i--) {
      const waiter = this.waiters[i];
      if (waiter && waiter.predicate(event)) {
        this.waiters.splice(i, 1);
        waiter.resolve(event);
      }
    }
  }

  waitFor(predicate: (ev: HarnessEvent) => boolean): Promise<HarnessEvent> {
    const existing = this.events.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      this.waiters.push({ predicate, resolve });
    });
  }
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

interface StorageSnapshot {
  conversations: Map<string, ConversationRecord>;
  submissions: Map<string, SubmissionRecord>;
  tasks: Map<string, TaskRecord>;
  entries: Map<string, EntryRecord[]>;
  docs: Map<string, UserPreferenceDoc>;
  draftRevisions: Map<string, DraftRevision[]>;
  draftHeads: Map<string, string | null>;
  receipts: Map<string, OperationReceipt>;
  nextEntryId: number;
  nextSubmissionOrder: number;
}

export class InMemoryHarnessStorage implements HarnessStoragePort {
  private state: StorageSnapshot = {
    conversations: new Map(),
    submissions: new Map(),
    tasks: new Map(),
    entries: new Map(),
    docs: new Map(),
    draftRevisions: new Map(),
    draftHeads: new Map(),
    receipts: new Map(),
    nextEntryId: 1,
    nextSubmissionOrder: 1,
  };

  transaction<T>(fn: (tx: HarnessTransaction) => T): T {
    const backup = deepClone(this.state);
    try {
      const tx = this.createTx();
      return fn(tx);
    } catch (err) {
      this.state = backup;
      throw err;
    }
  }

  private createTx(): HarnessTransaction {
    const state = this.state;
    return {
      getConversation(id: string): ConversationRecord | null {
        const found = state.conversations.get(id);
        return found ? deepClone(found) : null;
      },
      getConversationByKey(key: string): ConversationRecord | null {
        for (const conv of state.conversations.values()) {
          if (conv.key === key) return deepClone(conv);
        }
        return null;
      },
      saveConversation(record: ConversationRecord): void {
        state.conversations.set(record.id, deepClone(record));
      },
      getSubmission(id: string): SubmissionRecord | null {
        const found = state.submissions.get(id);
        return found ? deepClone(found) : null;
      },
      findSubmissionByRequestId(conversationId: string, requestId: string): SubmissionRecord | null {
        for (const sub of state.submissions.values()) {
          if (sub.conversationId === conversationId && sub.requestId === requestId) {
            return deepClone(sub);
          }
        }
        return null;
      },
      listSubmissions(conversationId: string): SubmissionRecord[] {
        return [...state.submissions.values()]
          .filter((s) => s.conversationId === conversationId)
          .sort((a, b) => a.orderSeq - b.orderSeq)
          .map(deepClone);
      },
      nextSubmissionOrder(): number {
        return state.nextSubmissionOrder++;
      },
      saveSubmission(record: SubmissionRecord): void {
        state.submissions.set(record.id, deepClone(record));
      },
      getTask(id: string): TaskRecord | null {
        const found = state.tasks.get(id);
        return found ? deepClone(found) : null;
      },
      listTasksForRun(runId: string): TaskRecord[] {
        return [...state.tasks.values()]
          .filter((t) => t.runId === runId)
          .sort((a, b) => a.createdAt - b.createdAt || (a.callIndex ?? 0) - (b.callIndex ?? 0) || a.id.localeCompare(b.id))
          .map(deepClone);
      },
      listLiveTasks(): TaskRecord[] {
        return [...state.tasks.values()]
          .filter((t) => t.status !== "terminal")
          .sort((a, b) => a.createdAt - b.createdAt || (a.callIndex ?? 0) - (b.callIndex ?? 0) || a.id.localeCompare(b.id))
          .map(deepClone);
      },
      saveTask(record: TaskRecord): void {
        state.tasks.set(record.id, deepClone(record));
      },
      appendEntry(draft): EntryRecord {
        const list = state.entries.get(draft.conversationId) ?? [];
        const seq = list.length + 1;
        const entry: EntryRecord = {
          ...deepClone(draft),
          id: state.nextEntryId++,
          seq,
        };
        list.push(entry);
        state.entries.set(draft.conversationId, list);
        return deepClone(entry);
      },
      listEntries(conversationId: string, afterEntryId?: number): EntryRecord[] {
        const list = state.entries.get(conversationId) ?? [];
        const filtered = afterEntryId === undefined ? list : list.filter((e) => e.id >= afterEntryId);
        return filtered.map(deepClone);
      },
      getReceipt(operationId: string, conversationId?: string): OperationReceipt | null {
        if (conversationId) {
          const scoped = state.receipts.get(`${conversationId}:${operationId}`);
          if (scoped) return deepClone(scoped);
          const legacy = state.receipts.get(operationId);
          if (legacy && (!legacy.conversationId || legacy.conversationId === conversationId)) {
            return deepClone(legacy);
          }
          return null;
        }
        for (const r of state.receipts.values()) {
          if (r.operationId === operationId) return deepClone(r);
        }
        return null;
      },
      saveReceipt(receipt: OperationReceipt): void {
        const key = receipt.conversationId ? `${receipt.conversationId}:${receipt.operationId}` : receipt.operationId;
        state.receipts.set(key, deepClone(receipt));
        if (!receipt.conversationId) {
          state.receipts.set(receipt.operationId, deepClone(receipt));
        }
      },
      getDoc(key: string): UserPreferenceDoc | null {
        const found = state.docs.get(key);
        return found ? deepClone(found) : null;
      },
      saveDoc(doc: UserPreferenceDoc): void {
        state.docs.set(doc.key, deepClone(doc));
      },
      getDraftHead(conversationId: string): string | null {
        return state.draftHeads.get(conversationId) ?? null;
      },
      commitDraftRevision(revision: DraftRevision, expectedHead: string | null): boolean {
        const currentHead = state.draftHeads.get(revision.conversationId) ?? null;
        if (currentHead !== expectedHead) return false;
        const list = state.draftRevisions.get(revision.conversationId) ?? [];
        list.push(deepClone(revision));
        state.draftRevisions.set(revision.conversationId, list);
        state.draftHeads.set(revision.conversationId, revision.id);
        return true;
      },
      listDraftRevisions(conversationId: string): DraftRevision[] {
        return (state.draftRevisions.get(conversationId) ?? []).map(deepClone);
      },
    };
  }
}

export function makeScope(role: AgentRole = "studio", targetId = "draft-1"): ConversationScope {
  return {
    workspaceId: "ws-1",
    principalId: "user-1",
    sectorId: 1,
    role,
    targetId,
  };
}

export type ScriptedTurn =
  | {
      kind: "text";
      chunks: string[];
      inputTokens?: number;
      outputTokens?: number;
    }
  | {
      kind: "tool-calls";
      textBefore?: string[];
      calls: Array<{ id: string; name: string; input: unknown }>;
      inputTokens?: number;
      outputTokens?: number;
    }
  | {
      kind: "error";
      error: Error;
      partialChunks?: string[];
    }
  | {
      kind: "hang";
      partialChunks?: string[];
      onStarted?: () => void;
    };

export function createScriptedModel(turns: ScriptedTurn[]): {
  model: LanguageModel;
  callCount: () => number;
} {
  let index = 0;
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      const turn = turns[index++];
      if (!turn) {
        throw new Error(`Unexpected model call #${index}`);
      }
      const usage = (inp = 10, out = 5) => ({
        inputTokens: { total: inp, noCache: inp, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: out, text: out, reasoning: 0 },
      });

      if (turn.kind === "text") {
        const parts: Array<Record<string, unknown>> = [
          { type: "text-start", id: "t1" },
          ...turn.chunks.map((delta) => ({ type: "text-delta", id: "t1", delta })),
          { type: "text-end", id: "t1" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "stop" },
            usage: usage(turn.inputTokens ?? 10, turn.outputTokens ?? 5),
          },
        ];
        return {
          stream: convertArrayToReadableStream(parts as never),
        };
      }

      if (turn.kind === "tool-calls") {
        const parts: Array<Record<string, unknown>> = [];
        if (turn.textBefore && turn.textBefore.length > 0) {
          parts.push({ type: "text-start", id: "t1" });
          for (const delta of turn.textBefore) {
            parts.push({ type: "text-delta", id: "t1", delta });
          }
          parts.push({ type: "text-end", id: "t1" });
        }
        for (const call of turn.calls) {
          parts.push({
            type: "tool-call",
            toolCallId: call.id,
            toolName: call.name,
            input: typeof call.input === "string" ? call.input : JSON.stringify(call.input),
          });
        }
        parts.push({
          type: "finish",
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage: usage(turn.inputTokens ?? 12, turn.outputTokens ?? 8),
        });
        return {
          stream: convertArrayToReadableStream(parts as never),
        };
      }

      if (turn.kind === "error") {
        const parts: Array<Record<string, unknown>> = [];
        if (turn.partialChunks && turn.partialChunks.length > 0) {
          parts.push({ type: "text-start", id: "t1" });
          for (const delta of turn.partialChunks) {
            parts.push({ type: "text-delta", id: "t1", delta });
          }
        }
        parts.push({ type: "error", error: turn.error });
        return {
          stream: convertArrayToReadableStream(parts as never),
        };
      }

      // kind === "hang": emit partial chunks, notify onStarted, then wait until abortSignal fires
      const stream = new ReadableStream({
        start(controller) {
          if (turn.partialChunks && turn.partialChunks.length > 0) {
            controller.enqueue({ type: "text-start", id: "t1" });
            for (const delta of turn.partialChunks) {
              controller.enqueue({ type: "text-delta", id: "t1", delta });
            }
          }
          turn.onStarted?.();
          const signal = options.abortSignal;
          if (signal?.aborted) {
            controller.error(new DOMException("Aborted", "AbortError"));
            return;
          }
          signal?.addEventListener(
            "abort",
            () => {
              controller.error(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        },
      });
      return { stream: stream as never };
    },
  });

  return {
    model,
    callCount: () => index,
  };
}
