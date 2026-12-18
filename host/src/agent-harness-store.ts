import { createHash, randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import type {
  AgentRole,
  ConversationRecord,
  ConversationScope,
  DraftRevision,
  EntryDraft,
  EntryKind,
  EntryRecord,
  HarnessStoragePort,
  HarnessTransaction,
  JournalBridgePort,
  LiveState,
  OperationReceipt,
  ReplayPolicy,
  RunFailureReason,
  RunKind,
  SignalKeyRef,
  SignalMemo,
  SubmissionMode,
  SubmissionPayload,
  SubmissionRecord,
  SubmissionStatus,
  TaskKind,
  TaskRecord,
  TaskStatus,
  ToolResult,
  UserPreferenceDoc,
  WakeReason,
} from "@agentix/harness";
import { append as appendJournal } from "@agentix/tradespace";

export class ScopeMismatchError extends Error {
  readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = "ScopeMismatchError";
  }
}

interface ConversationRow {
  id: string;
  conv_key: string;
  workspace_id: string;
  principal_id: string;
  sector_id: number;
  role: AgentRole;
  target_id: string;
  active_run_id: string | null;
  context_head_entry_id: number | null;
  draft_head_id: string | null;
  stream_version: number;
  live_state_json: string;
  created_at: number;
  updated_at: number;
}

interface SubmissionRow {
  id: string;
  conversation_id: string;
  request_id: string;
  payload_digest: string;
  mode: SubmissionMode;
  payload_json: string;
  order_seq: number;
  status: SubmissionStatus;
  entry_id: number | null;
  answer_entry_id: number | null;
  run_id: string | null;
  failure_reason: RunFailureReason | null;
  failure_detail: string | null;
  on_abort: "withdraw" | "keep" | null;
  created_at: number;
  updated_at: number;
}

interface TaskRow {
  id: string;
  conversation_id: string;
  run_id: string;
  kind: TaskKind;
  status: TaskStatus;
  epoch: number;
  attempt: number;
  restarts: number;
  turn_count: number;
  call_index: number;
  tool_call_id: string | null;
  tool_name: string | null;
  operation_id: string | null;
  replay_policy: ReplayPolicy | null;
  expected_draft_revision: string | null;
  args_json: string | null;
  checkpoint_json: string | null;
  wake_at: number | null;
  signal_keys_json: string | null;
  signal_memos_json: string | null;
  wake_reason_json: string | null;
  receipt_json: string | null;
  result_entry_id: number | null;
  abort_requested: number;
  run_kind: RunKind;
  created_at: number;
  updated_at: number;
}

interface EntryRow {
  id: number;
  conversation_id: string;
  seq: number;
  kind: EntryKind;
  role: "user" | "assistant" | "tool" | "system" | null;
  content_json: string;
  journal_seq: number | null;
  system_fingerprint: string | null;
  tool_fingerprint: string | null;
  head_entry_id: number | null;
  task_id: string | null;
  run_id: string | null;
  created_at: number;
}

interface ReceiptRow {
  conversation_id: string;
  operation_id: string;
  payload_digest: string | null;
  result_json: string;
  created_at: number;
}

interface DocRow {
  doc_key: string;
  workspace_id: string;
  principal_id: string;
  sector_id: number;
  role: AgentRole;
  target_id: string;
  version: number;
  updated_by: string;
  provenance: string;
  data_json: string;
  updated_at: number;
}

interface DraftRevisionRow {
  id: string;
  conversation_id: string;
  parent_id: string | null;
  operation_id: string;
  source_group: string | null;
  strategy_json: string;
  check_json: string | null;
  created_at: number;
}

function decodeConversation(r: ConversationRow): ConversationRecord {
  return {
    id: r.id,
    key: r.conv_key,
    scope: {
      workspaceId: r.workspace_id,
      principalId: r.principal_id,
      sectorId: r.sector_id,
      role: r.role,
      targetId: r.target_id,
    },
    role: r.role,
    activeRunId: r.active_run_id,
    contextHeadEntryId: r.context_head_entry_id,
    streamVersion: r.stream_version,
    liveState: JSON.parse(r.live_state_json) as LiveState,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function decodeSubmission(r: SubmissionRow): SubmissionRecord {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    requestId: r.request_id,
    payloadDigest: r.payload_digest,
    mode: r.mode,
    payload: JSON.parse(r.payload_json) as SubmissionPayload,
    orderSeq: r.order_seq,
    status: r.status,
    ...(r.entry_id !== null ? { entryId: r.entry_id } : {}),
    ...(r.answer_entry_id !== null ? { answerEntryId: r.answer_entry_id } : {}),
    ...(r.run_id !== null ? { runId: r.run_id } : {}),
    ...(r.failure_reason !== null ? { failureReason: r.failure_reason } : {}),
    ...(r.failure_detail !== null ? { failureDetail: r.failure_detail } : {}),
    ...(r.on_abort !== null ? { onAbort: r.on_abort } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function decodeTask(r: TaskRow): TaskRecord {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    runId: r.run_id,
    kind: r.kind,
    status: r.status,
    epoch: r.epoch,
    attempt: r.attempt,
    restarts: r.restarts,
    turnCount: r.turn_count,
    callIndex: r.call_index,
    ...(r.tool_call_id !== null ? { toolCallId: r.tool_call_id } : {}),
    ...(r.tool_name !== null ? { toolName: r.tool_name } : {}),
    ...(r.operation_id !== null ? { operationId: r.operation_id } : {}),
    ...(r.replay_policy !== null ? { replayPolicy: r.replay_policy } : {}),
    ...(r.expected_draft_revision !== null ? { expectedDraftRevision: r.expected_draft_revision } : {}),
    ...(r.args_json !== null ? { argsJson: r.args_json } : {}),
    ...(r.checkpoint_json !== null ? { checkpointJson: r.checkpoint_json } : {}),
    ...(r.wake_at !== null ? { wakeAt: r.wake_at } : {}),
    ...(r.signal_keys_json !== null ? { signalKeys: JSON.parse(r.signal_keys_json) as SignalKeyRef[] } : {}),
    ...(r.signal_memos_json !== null
      ? { signalMemos: JSON.parse(r.signal_memos_json) as Record<string, SignalMemo> }
      : {}),
    ...(r.wake_reason_json !== null ? { wakeReason: JSON.parse(r.wake_reason_json) as WakeReason } : {}),
    ...(r.receipt_json !== null ? { receiptJson: r.receipt_json } : {}),
    ...(r.result_entry_id !== null ? { resultEntryId: r.result_entry_id } : {}),
    abortRequested: r.abort_requested === 1,
    runKind: r.run_kind,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function decodeEntry(r: EntryRow): EntryRecord {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    seq: r.seq,
    kind: r.kind,
    ...(r.role !== null ? { role: r.role } : {}),
    contentJson: r.content_json,
    ...(r.journal_seq !== null ? { journalSeq: r.journal_seq } : {}),
    ...(r.system_fingerprint !== null ? { systemFingerprint: r.system_fingerprint } : {}),
    ...(r.tool_fingerprint !== null ? { toolFingerprint: r.tool_fingerprint } : {}),
    ...(r.head_entry_id !== null ? { headEntryId: r.head_entry_id } : {}),
    ...(r.task_id !== null ? { taskId: r.task_id } : {}),
    ...(r.run_id !== null ? { runId: r.run_id } : {}),
    createdAt: r.created_at,
  };
}

function decodeDoc(r: DocRow): UserPreferenceDoc {
  return {
    key: r.doc_key,
    scope: {
      workspaceId: r.workspace_id,
      principalId: r.principal_id,
      sectorId: r.sector_id,
      role: r.role,
      targetId: r.target_id,
    },
    version: r.version,
    updatedBy: r.updated_by,
    provenance: r.provenance,
    data: JSON.parse(r.data_json) as Record<string, unknown>,
    updatedAt: r.updated_at,
  };
}

function decodeDraftRevision(r: DraftRevisionRow): DraftRevision {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    parentId: r.parent_id,
    operationId: r.operation_id,
    sourceGroup: r.source_group,
    strategyJson: r.strategy_json,
    checkJson: r.check_json,
    createdAt: r.created_at,
  };
}

function assertScopeMatches(actual: ConversationScope, expected: ConversationScope, label: string): void {
  if (
    actual.workspaceId !== expected.workspaceId ||
    actual.principalId !== expected.principalId ||
    actual.sectorId !== expected.sectorId ||
    actual.role !== expected.role ||
    actual.targetId !== expected.targetId
  ) {
    throw new ScopeMismatchError(
      `${label} scope mismatch: expected (ws=${expected.workspaceId}, principal=${expected.principalId}, sector=${expected.sectorId}, role=${expected.role}, target=${expected.targetId}) but found (ws=${actual.workspaceId}, principal=${actual.principalId}, sector=${actual.sectorId}, role=${actual.role}, target=${actual.targetId})`,
    );
  }
}

function hashPayload(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export type DraftCommitResult =
  | { ok: true; deduplicated: boolean; revision: DraftRevision; receipt: OperationReceipt }
  | { ok: false; reason: "conflict"; currentHead: string | null }
  | { ok: false; reason: "not_found" };

export type DraftUndoResult =
  | { ok: true; deduplicated: boolean; revision: DraftRevision }
  | { ok: false; reason: "conflict"; currentHead: string | null }
  | { ok: false; reason: "nothing_to_undo" }
  | { ok: false; reason: "not_found" };

/**
 * Concrete host-owned `bun:sqlite` implementation of `HarnessStoragePort`.
 * Every write executes inside a synchronous `db.transaction(...).immediate()` section
 * with ZERO async I/O inside SQLite transactions.
 */
export class SqliteHarnessStore implements HarnessStoragePort {
  constructor(private readonly db: Database) {}

  transaction<T>(fn: (tx: HarnessTransaction) => T): T {
    const tx = this.createTx();
    if (this.db.inTransaction) {
      return fn(tx);
    }
    return this.db.transaction(() => fn(tx)).immediate();
  }

  getScopedConversation(conversationId: string, scope: ConversationScope): ConversationRecord | null {
    return this.transaction((tx) => {
      const conv = tx.getConversation(conversationId);
      if (!conv) return null;
      assertScopeMatches(conv.scope, scope, `conversation ${conversationId}`);
      return conv;
    });
  }

  /**
   * Atomically commit an immutable draft revision with CAS on `expectedHead` and
   * operation receipt deduplication.
   */
  commitDraftRevisionWithReceipt(params: {
    conversationId: string;
    scope: ConversationScope;
    expectedHead: string | null;
    revision: DraftRevision;
    receipt: OperationReceipt;
  }): DraftCommitResult {
    return this.transaction((tx) => {
      const conv = tx.getConversation(params.conversationId);
      if (!conv) return { ok: false, reason: "not_found" };
      assertScopeMatches(conv.scope, params.scope, `conversation ${params.conversationId}`);

      // Operation receipt check FIRST (scoped strictly to conversation_id + operation_id):
      // retried mutation returns stored receipt if payload matches, or 409 conflict if reused with different strategy!
      const payloadDigest = hashPayload(params.revision.strategyJson);
      const existingReceipt = tx.getReceipt(params.revision.operationId, params.conversationId);
      const existingRevRow = this.db
        .query<DraftRevisionRow, [string, string]>(
          "SELECT * FROM agent_draft_revisions WHERE conversation_id = ? AND operation_id = ?",
        )
        .get(params.conversationId, params.revision.operationId);
      if (existingRevRow) {
        const storedDigest = existingReceipt?.payloadDigest ?? hashPayload(existingRevRow.strategy_json);
        if (storedDigest !== payloadDigest || existingRevRow.strategy_json !== params.revision.strategyJson) {
          return { ok: false, reason: "conflict", currentHead: tx.getDraftHead(params.conversationId) };
        }
        return {
          ok: true,
          deduplicated: true,
          revision: decodeDraftRevision(existingRevRow),
          receipt: existingReceipt ?? params.receipt,
        };
      }
      if (existingReceipt) {
        if (existingReceipt.payloadDigest && existingReceipt.payloadDigest !== payloadDigest) {
          return { ok: false, reason: "conflict", currentHead: tx.getDraftHead(params.conversationId) };
        }
      }

      const currentHead = tx.getDraftHead(params.conversationId);
      if (currentHead !== params.expectedHead) {
        return { ok: false, reason: "conflict", currentHead };
      }

      const committed = tx.commitDraftRevision(params.revision, params.expectedHead);
      if (!committed) {
        return { ok: false, reason: "conflict", currentHead: tx.getDraftHead(params.conversationId) };
      }

      const scopedReceipt: OperationReceipt = {
        ...params.receipt,
        conversationId: params.conversationId,
        payloadDigest,
      };
      tx.saveReceipt(scopedReceipt);
      this.db
        .query("UPDATE agent_conversations SET stream_version = stream_version + 1, updated_at = ? WHERE id = ?")
        .run(params.revision.createdAt, params.conversationId);

      return {
        ok: true,
        deduplicated: false,
        revision: params.revision,
        receipt: scopedReceipt,
      };
    });
  }

  /**
   * Grouped Undo: walks back through contiguous revisions sharing the current head's
   * `source_group` to find the group's predecessor, then appends a NEW immutable revision
   * with the predecessor's strategy/check using CAS on `expectedHead`.
   * Deduplicates retried Undo calls by `operationId`.
   */
  undoDraftGroup(params: {
    conversationId: string;
    scope: ConversationScope;
    expectedHead: string;
    operationId: string;
    now: number;
  }): DraftUndoResult {
    return this.transaction((tx) => {
      const conv = tx.getConversation(params.conversationId);
      if (!conv) return { ok: false, reason: "not_found" };
      assertScopeMatches(conv.scope, params.scope, `conversation ${params.conversationId}`);

      // Deduplicate retried Undo by (conversation_id, operation_id) and verify intent matches
      const undoDigest = hashPayload(`undo:${params.expectedHead}`);
      const existingUndoRow = this.db
        .query<DraftRevisionRow, [string, string]>(
          "SELECT * FROM agent_draft_revisions WHERE conversation_id = ? AND operation_id = ?",
        )
        .get(params.conversationId, params.operationId);
      if (existingUndoRow) {
        if (
          !existingUndoRow.source_group?.startsWith("undo:") ||
          existingUndoRow.parent_id !== params.expectedHead
        ) {
          return { ok: false, reason: "conflict", currentHead: tx.getDraftHead(params.conversationId) };
        }
        return { ok: true, deduplicated: true, revision: decodeDraftRevision(existingUndoRow) };
      }

      const currentHead = tx.getDraftHead(params.conversationId);
      if (currentHead !== params.expectedHead) {
        return { ok: false, reason: "conflict", currentHead };
      }

      const revisions = tx.listDraftRevisions(params.conversationId);
      const byId = new Map(revisions.map((r) => [r.id, r]));
      const headRev = byId.get(currentHead);
      if (!headRev) {
        return { ok: false, reason: "nothing_to_undo" };
      }

      // Walk back across contiguous revisions with the same non-null sourceGroup
      let cursor: DraftRevision | undefined = headRev;
      const targetGroup = headRev.sourceGroup;
      if (targetGroup !== null) {
        while (cursor && cursor.sourceGroup === targetGroup) {
          cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
        }
      } else {
        cursor = headRev.parentId ? byId.get(headRev.parentId) : undefined;
      }

      if (!cursor) {
        return { ok: false, reason: "nothing_to_undo" };
      }

      const undoRevision: DraftRevision = {
        id: `rev-${randomUUID()}`,
        conversationId: params.conversationId,
        parentId: currentHead,
        operationId: params.operationId,
        sourceGroup: `undo:${targetGroup ?? currentHead}`,
        strategyJson: cursor.strategyJson,
        checkJson: cursor.checkJson,
        createdAt: params.now,
      };

      const committed = tx.commitDraftRevision(undoRevision, params.expectedHead);
      if (!committed) {
        return { ok: false, reason: "conflict", currentHead: tx.getDraftHead(params.conversationId) };
      }

      tx.saveReceipt({
        operationId: params.operationId,
        conversationId: params.conversationId,
        payloadDigest: undoDigest,
        result: { output: `Undid group to revision ${cursor.id}`, structuredOutput: { revisionId: undoRevision.id } },
        createdAt: params.now,
      });
      this.db
        .query("UPDATE agent_conversations SET stream_version = stream_version + 1, updated_at = ? WHERE id = ?")
        .run(params.now, params.conversationId);

      return { ok: true, deduplicated: false, revision: undoRevision };
    });
  }

  readUserPreference(key: string, scope: ConversationScope): UserPreferenceDoc | null {
    return this.transaction((tx) => {
      const doc = tx.getDoc(key);
      if (!doc) return null;
      assertScopeMatches(doc.scope, scope, `doc ${key}`);
      return doc;
    });
  }

  writeUserPreference(doc: UserPreferenceDoc): UserPreferenceDoc {
    return this.transaction((tx) => {
      const existing = tx.getDoc(doc.key);
      if (existing) {
        assertScopeMatches(existing.scope, doc.scope, `doc ${doc.key}`);
      }
      const nextDoc: UserPreferenceDoc = {
        ...doc,
        version: existing ? existing.version + 1 : doc.version,
      };
      tx.saveDoc(nextDoc);
      return nextDoc;
    });
  }

  /**
   * Re-key an idle unsaved Studio draft conversation (`draft-*`) to a saved strategy
   * conversation (`saved-<id>`) so chat history and draft revisions survive first Save/Deploy.
   *
   * Safety guarantees:
   * - Scoped strictly to matching workspace, principal, sector, and `role = 'studio'`.
   * - Never steals another saved strategy's conversation (`sourceTargetId` starting with `saved-`).
   * - Never re-keys while a run or non-terminal task is active (returns `activeRun: true`).
   * - Replaces an existing empty destination placeholder, but never clobbers non-empty history.
   */
  adoptStudioConversation(input: {
    workspaceId: string;
    principalId: string;
    sectorId: number;
    sourceKey: string;
    sourceTargetId: string;
    targetKey: string;
    targetTargetId: string;
  }): { adopted: boolean; activeRun?: boolean; conversationId?: string } {
    const sourceTarget = input.sourceTargetId.trim();
    const targetTarget = input.targetTargetId.trim();
    if (!sourceTarget || !targetTarget || sourceTarget === targetTarget || sourceTarget.startsWith("saved-")) {
      return { adopted: false };
    }

    return this.transaction(() => {
      const src = this.db
        .query<ConversationRow, [string]>("SELECT * FROM agent_conversations WHERE conv_key = ?")
        .get(input.sourceKey);
      if (!src) return { adopted: false };
      if (
        src.workspace_id !== input.workspaceId ||
        src.principal_id !== input.principalId ||
        src.sector_id !== input.sectorId ||
        src.role !== "studio" ||
        src.target_id !== sourceTarget
      ) {
        return { adopted: false };
      }

      const liveTaskCount =
        this.db
          .query<{ n: number }, [string]>(
            "SELECT COUNT(*) AS n FROM agent_tasks WHERE conversation_id = ? AND status != 'terminal'",
          )
          .get(src.id)?.n ?? 0;
      if (src.active_run_id !== null || liveTaskCount > 0) {
        return { adopted: false, activeRun: true, conversationId: src.id };
      }

      const dst = this.db
        .query<ConversationRow, [string]>("SELECT * FROM agent_conversations WHERE conv_key = ?")
        .get(input.targetKey);
      if (dst) {
        if (dst.id === src.id) {
          return { adopted: true, conversationId: src.id };
        }
        const hasHistory =
          dst.active_run_id !== null ||
          (this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM agent_entries WHERE conversation_id = ?").get(dst.id)?.n ?? 0) > 0 ||
          (this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM agent_submissions WHERE conversation_id = ?").get(dst.id)?.n ?? 0) > 0 ||
          (this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM agent_tasks WHERE conversation_id = ?").get(dst.id)?.n ?? 0) > 0 ||
          (this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM agent_draft_revisions WHERE conversation_id = ?").get(dst.id)?.n ?? 0) > 0 ||
          (this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM agent_operation_receipts WHERE conversation_id = ?").get(dst.id)?.n ?? 0) > 0;
        if (hasHistory) {
          return { adopted: false };
        }
        this.db.query("DELETE FROM agent_conversations WHERE id = ?").run(dst.id);
      }

      this.db
        .query(
          `UPDATE agent_conversations
           SET conv_key = ?, target_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.targetKey, targetTarget, Date.now(), src.id);

      return { adopted: true, conversationId: src.id };
    });
  }

  private createTx(): HarnessTransaction {
    const db = this.db;
    return {
      getConversation(id: string): ConversationRecord | null {
        const r = db
          .query<ConversationRow, [string]>("SELECT * FROM agent_conversations WHERE id = ?")
          .get(id);
        return r ? decodeConversation(r) : null;
      },

      getConversationByKey(key: string): ConversationRecord | null {
        const r = db
          .query<ConversationRow, [string]>("SELECT * FROM agent_conversations WHERE conv_key = ?")
          .get(key);
        return r ? decodeConversation(r) : null;
      },

      saveConversation(record: ConversationRecord): void {
        db.query(
          `INSERT INTO agent_conversations (
             id, conv_key, workspace_id, principal_id, sector_id, role, target_id,
             active_run_id, context_head_entry_id, stream_version, live_state_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             active_run_id = excluded.active_run_id,
             context_head_entry_id = excluded.context_head_entry_id,
             stream_version = excluded.stream_version,
             live_state_json = excluded.live_state_json,
             updated_at = excluded.updated_at`,
        ).run(
          record.id,
          record.key,
          record.scope.workspaceId,
          record.scope.principalId,
          record.scope.sectorId,
          record.role,
          record.scope.targetId,
          record.activeRunId,
          record.contextHeadEntryId,
          record.streamVersion,
          JSON.stringify(record.liveState),
          record.createdAt,
          record.updatedAt,
        );
      },

      getSubmission(id: string): SubmissionRecord | null {
        const r = db
          .query<SubmissionRow, [string]>("SELECT * FROM agent_submissions WHERE id = ?")
          .get(id);
        return r ? decodeSubmission(r) : null;
      },

      findSubmissionByRequestId(conversationId: string, requestId: string): SubmissionRecord | null {
        const r = db
          .query<SubmissionRow, [string, string]>(
            "SELECT * FROM agent_submissions WHERE conversation_id = ? AND request_id = ?",
          )
          .get(conversationId, requestId);
        return r ? decodeSubmission(r) : null;
      },

      listSubmissions(conversationId: string): SubmissionRecord[] {
        return db
          .query<SubmissionRow, [string]>(
            "SELECT * FROM agent_submissions WHERE conversation_id = ? ORDER BY order_seq ASC",
          )
          .all(conversationId)
          .map(decodeSubmission);
      },

      nextSubmissionOrder(): number {
        const row = db
          .query<{ next_seq: number }, []>(
            "SELECT COALESCE(MAX(order_seq), 0) + 1 AS next_seq FROM agent_submissions",
          )
          .get();
        return row?.next_seq ?? 1;
      },

      saveSubmission(record: SubmissionRecord): void {
        db.query(
          `INSERT INTO agent_submissions (
             id, conversation_id, request_id, payload_digest, mode, payload_json, order_seq,
             status, entry_id, answer_entry_id, run_id, failure_reason, failure_detail, on_abort, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             status = excluded.status,
             entry_id = excluded.entry_id,
             answer_entry_id = excluded.answer_entry_id,
             run_id = excluded.run_id,
             failure_reason = excluded.failure_reason,
             failure_detail = excluded.failure_detail,
             updated_at = excluded.updated_at`,
        ).run(
          record.id,
          record.conversationId,
          record.requestId,
          record.payloadDigest,
          record.mode,
          JSON.stringify(record.payload),
          record.orderSeq,
          record.status,
          record.entryId ?? null,
          record.answerEntryId ?? null,
          record.runId ?? null,
          record.failureReason ?? null,
          record.failureDetail ?? null,
          record.onAbort ?? null,
          record.createdAt,
          record.updatedAt,
        );
      },

      getTask(id: string): TaskRecord | null {
        const r = db.query<TaskRow, [string]>("SELECT * FROM agent_tasks WHERE id = ?").get(id);
        return r ? decodeTask(r) : null;
      },

      listTasksForRun(runId: string): TaskRecord[] {
        return db
          .query<TaskRow, [string]>(
            "SELECT * FROM agent_tasks WHERE run_id = ? ORDER BY created_at ASC, call_index ASC, id ASC",
          )
          .all(runId)
          .map(decodeTask);
      },

      listLiveTasks(): TaskRecord[] {
        return db
          .query<TaskRow, []>(
            "SELECT * FROM agent_tasks WHERE status != 'terminal' ORDER BY created_at ASC, call_index ASC, id ASC",
          )
          .all()
          .map(decodeTask);
      },

      saveTask(record: TaskRecord): void {
        db.query(
          `INSERT INTO agent_tasks (
             id, conversation_id, run_id, kind, status, epoch, attempt, restarts, turn_count, call_index,
             tool_call_id, tool_name, operation_id, replay_policy, expected_draft_revision,
             args_json, checkpoint_json, wake_at, signal_keys_json, signal_memos_json,
             wake_reason_json, receipt_json, result_entry_id, abort_requested, run_kind,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             status = excluded.status,
             epoch = excluded.epoch,
             attempt = excluded.attempt,
             restarts = excluded.restarts,
             turn_count = excluded.turn_count,
             call_index = excluded.call_index,
             replay_policy = excluded.replay_policy,
             expected_draft_revision = excluded.expected_draft_revision,
             args_json = excluded.args_json,
             checkpoint_json = excluded.checkpoint_json,
             wake_at = excluded.wake_at,
             signal_keys_json = excluded.signal_keys_json,
             signal_memos_json = excluded.signal_memos_json,
             wake_reason_json = excluded.wake_reason_json,
             receipt_json = excluded.receipt_json,
             result_entry_id = excluded.result_entry_id,
             abort_requested = excluded.abort_requested,
             updated_at = excluded.updated_at`,
        ).run(
          record.id,
          record.conversationId,
          record.runId,
          record.kind,
          record.status,
          record.epoch,
          record.attempt,
          record.restarts,
          record.turnCount,
          record.callIndex ?? 0,
          record.toolCallId ?? null,
          record.toolName ?? null,
          record.operationId ?? null,
          record.replayPolicy ?? null,
          record.expectedDraftRevision ?? null,
          record.argsJson ?? null,
          record.checkpointJson ?? null,
          record.wakeAt ?? null,
          record.signalKeys ? JSON.stringify(record.signalKeys) : null,
          record.signalMemos ? JSON.stringify(record.signalMemos) : null,
          record.wakeReason ? JSON.stringify(record.wakeReason) : null,
          record.receiptJson ?? null,
          record.resultEntryId ?? null,
          record.abortRequested ? 1 : 0,
          record.runKind,
          record.createdAt,
          record.updatedAt,
        );
      },

      appendEntry(draft: EntryDraft): EntryRecord {
        const nextSeqRow = db
          .query<{ seq: number }, [string]>(
            "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM agent_entries WHERE conversation_id = ?",
          )
          .get(draft.conversationId);
        const seq = nextSeqRow?.seq ?? 1;
        db.query(
          `INSERT INTO agent_entries (
             conversation_id, seq, kind, role, content_json, journal_seq,
             system_fingerprint, tool_fingerprint, head_entry_id, task_id, run_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          draft.conversationId,
          seq,
          draft.kind,
          draft.role ?? null,
          draft.contentJson,
          draft.journalSeq ?? null,
          draft.systemFingerprint ?? null,
          draft.toolFingerprint ?? null,
          draft.headEntryId ?? null,
          draft.taskId ?? null,
          draft.runId ?? null,
          draft.createdAt,
        );
        const inserted = db
          .query<EntryRow, []>("SELECT * FROM agent_entries WHERE id = last_insert_rowid()")
          .get();
        if (!inserted) {
          throw new Error("Failed to read back inserted agent_entries row");
        }
        return decodeEntry(inserted);
      },

      listEntries(conversationId: string, afterEntryId?: number): EntryRecord[] {
        if (afterEntryId === undefined) {
          return db
            .query<EntryRow, [string]>(
              "SELECT * FROM agent_entries WHERE conversation_id = ? ORDER BY id ASC",
            )
            .all(conversationId)
            .map(decodeEntry);
        }
        return db
          .query<EntryRow, [string, number]>(
            "SELECT * FROM agent_entries WHERE conversation_id = ? AND id >= ? ORDER BY id ASC",
          )
          .all(conversationId, afterEntryId)
          .map(decodeEntry);
      },

      getReceipt(operationId: string, conversationId?: string): OperationReceipt | null {
        const r =
          conversationId !== undefined
            ? db
                .query<ReceiptRow, [string, string]>(
                  "SELECT * FROM agent_operation_receipts WHERE conversation_id = ? AND operation_id = ?",
                )
                .get(conversationId, operationId)
            : db
                .query<ReceiptRow, [string]>(
                  "SELECT * FROM agent_operation_receipts WHERE operation_id = ? LIMIT 1",
                )
                .get(operationId);
        if (!r) return null;
        return {
          operationId: r.operation_id,
          ...(r.conversation_id ? { conversationId: r.conversation_id } : {}),
          ...(r.payload_digest !== null ? { payloadDigest: r.payload_digest } : {}),
          result: JSON.parse(r.result_json) as ToolResult,
          createdAt: r.created_at,
        };
      },

      saveReceipt(receipt: OperationReceipt): void {
        db.query(
          `INSERT INTO agent_operation_receipts (conversation_id, operation_id, payload_digest, result_json, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (conversation_id, operation_id) DO NOTHING`,
        ).run(
          receipt.conversationId ?? "",
          receipt.operationId,
          receipt.payloadDigest ?? null,
          JSON.stringify(receipt.result),
          receipt.createdAt,
        );
      },

      getDoc(key: string): UserPreferenceDoc | null {
        const r = db.query<DocRow, [string]>("SELECT * FROM agent_docs WHERE doc_key = ?").get(key);
        return r ? decodeDoc(r) : null;
      },

      saveDoc(doc: UserPreferenceDoc): void {
        db.query(
          `INSERT INTO agent_docs (
             doc_key, workspace_id, principal_id, sector_id, role, target_id,
             version, updated_by, provenance, data_json, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (doc_key) DO UPDATE SET
             version = excluded.version,
             updated_by = excluded.updated_by,
             provenance = excluded.provenance,
             data_json = excluded.data_json,
             updated_at = excluded.updated_at`,
        ).run(
          doc.key,
          doc.scope.workspaceId,
          doc.scope.principalId,
          doc.scope.sectorId,
          doc.scope.role,
          doc.scope.targetId,
          doc.version,
          doc.updatedBy,
          doc.provenance,
          JSON.stringify(doc.data),
          doc.updatedAt,
        );
      },

      getDraftHead(conversationId: string): string | null {
        const r = db
          .query<{ draft_head_id: string | null }, [string]>(
            "SELECT draft_head_id FROM agent_conversations WHERE id = ?",
          )
          .get(conversationId);
        return r?.draft_head_id ?? null;
      },

      commitDraftRevision(revision: DraftRevision, expectedHead: string | null): boolean {
        const current = db
          .query<{ draft_head_id: string | null }, [string]>(
            "SELECT draft_head_id FROM agent_conversations WHERE id = ?",
          )
          .get(revision.conversationId);
        if (!current || current.draft_head_id !== expectedHead) {
          return false;
        }
        db.query(
          `INSERT INTO agent_draft_revisions (
             id, conversation_id, parent_id, operation_id, source_group,
             strategy_json, check_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          revision.id,
          revision.conversationId,
          revision.parentId,
          revision.operationId,
          revision.sourceGroup,
          revision.strategyJson,
          revision.checkJson,
          revision.createdAt,
        );
        const updated =
          expectedHead === null
            ? db
                .query(
                  "UPDATE agent_conversations SET draft_head_id = ? WHERE id = ? AND draft_head_id IS NULL",
                )
                .run(revision.id, revision.conversationId)
            : db
                .query(
                  "UPDATE agent_conversations SET draft_head_id = ? WHERE id = ? AND draft_head_id = ?",
                )
                .run(revision.id, revision.conversationId, expectedHead);
        return updated.changes === 1;
      },

      listDraftRevisions(conversationId: string): DraftRevision[] {
        return db
          .query<DraftRevisionRow, [string]>(
            "SELECT * FROM agent_draft_revisions WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC",
          )
          .all(conversationId)
          .map(decodeDraftRevision);
      },
    };
  }
}

function parseMissionId(scope: ConversationScope): number | null {
  if (scope.role !== "mission") return null;
  const parsed = Number(scope.targetId);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Journal bridge connecting `DurableHarnessRunner` to Agentix's authoritative
 * `journal` table via `@agentix/tradespace`'s `append`.
 *
 * Enforces Journal Rule 7: closed missions permit `chat` and `scout.said`,
 * and strictly refuse `agent.read` (including if a mission closes mid-read).
 */
export function createSqliteJournalBridge(db: Database): JournalBridgePort {
  function missionStateOf(scope: ConversationScope): { missionId: number; state: string } | null {
    const missionId = parseMissionId(scope);
    if (missionId === null) return null;
    const row = db
      .query<{ sector_id: number; state: string }, [number]>(
        "SELECT sector_id, state FROM missions WHERE id = ?",
      )
      .get(missionId);
    if (!row || row.sector_id !== scope.sectorId) {
      throw new ScopeMismatchError(`mission ${missionId} does not belong to sector ${scope.sectorId}`);
    }
    return { missionId, state: row.state };
  }

  return {
    isMissionClosed(scope: ConversationScope): boolean {
      const m = missionStateOf(scope);
      return m !== null && m.state === "closed";
    },

    recordUserChat(scope: ConversationScope, text: string, cause?: string): number | null {
      const m = missionStateOf(scope);
      if (!m) return null;
      return appendJournal(db, {
        sector_id: scope.sectorId,
        mission_id: m.missionId,
        type: "chat",
        by: { kind: "user", id: scope.principalId },
        cause: cause ?? null,
        content: { text },
      });
    },

    recordAssistantReply(scope: ConversationScope, text: string, cause?: string): number | null {
      const m = missionStateOf(scope);
      if (!m) return null;
      return appendJournal(db, {
        sector_id: scope.sectorId,
        mission_id: m.missionId,
        type: "scout.said",
        by: { kind: "scout" },
        cause: cause ?? null,
        content: { kind: "reply", text },
      });
    },

    recordToolEvidence(
      scope: ConversationScope,
      toolName: string,
      input: unknown,
      answer: unknown,
      cause?: string,
    ): { ok: true; journalSeq: number | null } | { ok: false; reason: "mission_closed" } {
      const m = missionStateOf(scope);
      if (!m) return { ok: true, journalSeq: null };
      if (m.state === "closed") {
        return { ok: false, reason: "mission_closed" };
      }
      const seq = appendJournal(db, {
        sector_id: scope.sectorId,
        mission_id: m.missionId,
        type: "agent.read",
        by: { kind: "scout" },
        cause: cause ?? null,
        content: { tool: toolName, input, answer },
      });
      return { ok: true, journalSeq: seq };
    },
  };
}
