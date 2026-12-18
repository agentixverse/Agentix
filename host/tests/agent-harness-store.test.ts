import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  DurableHarnessRunner,
  HarnessRegistry,
  type Clock,
  type ConversationScope,
} from "@agentix/harness";
import { migrate, openDatabase } from "../src/infrastructure/database/connection";
import {
  ScopeMismatchError,
  SqliteHarnessStore,
  createSqliteJournalBridge,
} from "../src/agent-harness-store";

type FakeModelProvider = ConstructorParameters<typeof DurableHarnessRunner>[0]["modelProvider"];
type FakeLanguageModel = NonNullable<ReturnType<FakeModelProvider>>;

function createFakeStreamModel(
  turns: Array<Array<Record<string, unknown>>>,
): FakeLanguageModel {
  let index = 0;
  const model = {
    specificationVersion: "v4",
    provider: "fake-provider",
    modelId: "fake-model",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("doGenerate not used");
    },
    doStream: async () => {
      const parts = turns[index++];
      if (!parts) throw new Error(`Unexpected fake model call #${index}`);
      const stream = new ReadableStream({
        start(controller) {
          for (const part of parts) controller.enqueue(part);
          controller.close();
        },
      });
      return { stream };
    },
  };
  return model as unknown as FakeLanguageModel;
}

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "agentix-harness-m2-"));
  tempDirs.push(dir);
  return join(dir, "agentix.db");
}

function seedSectorAndMission(
  db: Database,
  opts: { missionState?: "exploring" | "live" | "closing" | "closed" } = {},
): { sectorId: number; otherSectorId: number; missionId: number } {
  const now = 1_700_000_000_000;
  db.query("INSERT INTO users (created_at) VALUES (?)").run(now);
  const userId = (db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id;

  db.query(
    "INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, policy, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(userId, "cmd-s1", "h1", "Alpha", "paper", "active", "{}", now);
  const sectorId = (db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id;

  db.query(
    "INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, policy, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(userId, "cmd-s2", "h2", "Beta", "paper", "active", "{}", now);
  const otherSectorId = (db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id;

  db.query(
    "INSERT INTO missions (sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(sectorId, "user", opts.missionState ?? "live", "cmd-m1", "hm1", now);
  const missionId = (db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id;

  return { sectorId, otherSectorId, missionId };
}

class DeterministicClock implements Clock {
  private currentMs: number;
  private nextId = 1;
  private timers = new Map<number, { fireAt: number; fn: () => void }>();

  constructor(initialMs = 1_700_000_000_000) {
    this.currentMs = initialMs;
  }
  now(): number {
    return this.currentMs;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { fireAt: this.currentMs + Math.max(0, ms), fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  advance(ms: number): void {
    const target = this.currentMs + ms;
    while (true) {
      let nextKey: number | null = null;
      let nextFire = Infinity;
      for (const [k, t] of this.timers) {
        if (t.fireAt <= target && t.fireAt < nextFire) {
          nextFire = t.fireAt;
          nextKey = k;
        }
      }
      if (nextKey === null) break;
      const timer = this.timers.get(nextKey)!;
      this.timers.delete(nextKey);
      this.currentMs = timer.fireAt;
      timer.fn();
    }
    this.currentMs = target;
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("host/agent-harness-store (M2)", () => {
  it("1. migrates through 0006-agent-harness and enforces scope on read/write", () => {
    const dbPath = createTempDbPath();
    const db = openDatabase(dbPath);
    try {
      const applied = migrate(db);
      expect(applied).toContain("0006-agent-harness");

      const { sectorId, otherSectorId } = seedSectorAndMission(db);
      const store = new SqliteHarnessStore(db);
      const scopeA: ConversationScope = {
        workspaceId: "ws-1",
        principalId: "u-1",
        sectorId,
        role: "studio",
        targetId: "draft-1",
      };
      const wrongSector: ConversationScope = { ...scopeA, sectorId: otherSectorId };

      const runner = new DurableHarnessRunner({
        storage: store,
        registry: new HarnessRegistry(),
        modelProvider: () => null,
        clock: new DeterministicClock(),
      });
      const conv = runner.ensureConversation("studio:draft-1", scopeA);

      // Matching scope succeeds
      expect(store.getScopedConversation(conv.id, scopeA)?.id).toBe(conv.id);
      // Mismatched sector throws ScopeMismatchError
      expect(() => store.getScopedConversation(conv.id, wrongSector)).toThrow(ScopeMismatchError);
    } finally {
      db.close();
    }
  });

  it("2. survives full crash, SQLite close/reopen, and bootRecover() with DurableHarnessRunner", async () => {
    const dbPath = createTempDbPath();
    const clock = new DeterministicClock();
    const registry = new HarnessRegistry();

    let safeCalls = 0;
    let unsafeCalls = 0;
    registry.registerTool({
      name: "safe_check",
      version: 1,
      description: "Safe check",
      inputSchema: z.object({}),
      replay: "safe",
      roles: ["studio"],
      execute: async () => {
        safeCalls++;
        return { output: `safe-${safeCalls}` };
      },
    });
    registry.registerTool({
      name: "unsafe_ext",
      version: 1,
      description: "Unsafe external call",
      inputSchema: z.object({}),
      replay: "unsafe",
      roles: ["studio"],
      execute: async () => {
        unsafeCalls++;
        return { output: "must-not-rerun" };
      },
    });

    let convId = "";
    let subId = "";

    // Phase A: open DB, seed an in-flight crashed tool round, then close DB (simulating process crash)
    {
      const db1 = openDatabase(dbPath);
      migrate(db1);
      const { sectorId } = seedSectorAndMission(db1);
      const store1 = new SqliteHarnessStore(db1);
      const scope: ConversationScope = {
        workspaceId: "ws-1",
        principalId: "u-1",
        sectorId,
        role: "studio",
        targetId: "draft-crash",
      };
      const runner1 = new DurableHarnessRunner({
        storage: store1,
        registry,
        modelProvider: () => null,
        clock,
      });
      const conv = runner1.ensureConversation("studio:draft-crash", scope);
      convId = conv.id;

      store1.transaction((tx) => {
        const u = tx.appendEntry({
          conversationId: conv.id,
          kind: "user",
          role: "user",
          contentJson: JSON.stringify({ text: "Check strategy" }),
          createdAt: clock.now(),
        });
        tx.appendEntry({
          conversationId: conv.id,
          kind: "assistant",
          role: "assistant",
          contentJson: JSON.stringify({
            text: "",
            toolCalls: [
              { id: "c1", name: "safe_check", args: {} },
              { id: "c2", name: "unsafe_ext", args: {} },
            ],
          }),
          createdAt: clock.now(),
        });
        subId = "sub-crash-1";
        tx.saveSubmission({
          id: subId,
          conversationId: conv.id,
          requestId: "req-crash-1",
          payloadDigest: "d1",
          mode: "input",
          payload: { text: "Check strategy" },
          orderSeq: tx.nextSubmissionOrder(),
          status: "placed",
          entryId: u.id,
          createdAt: clock.now(),
          updatedAt: clock.now(),
        });
        tx.saveTask({
          id: "run-crash-1",
          conversationId: conv.id,
          runId: "run-crash-1",
          kind: "run",
          status: "waiting",
          epoch: 1,
          attempt: 1,
          restarts: 0,
          turnCount: 1,
          abortRequested: false,
          runKind: "draft",
          createdAt: clock.now(),
          updatedAt: clock.now(),
        });
        tx.saveTask({
          id: "tool-safe-1",
          conversationId: conv.id,
          runId: "run-crash-1",
          kind: "tool",
          status: "running",
          epoch: 1,
          attempt: 1,
          restarts: 0,
          turnCount: 1,
          toolCallId: "c1",
          toolName: "safe_check",
          operationId: "op-safe-crash",
          replayPolicy: "safe",
          argsJson: "{}",
          abortRequested: false,
          runKind: "draft",
          createdAt: clock.now(),
          updatedAt: clock.now(),
        });
        tx.saveTask({
          id: "tool-unsafe-1",
          conversationId: conv.id,
          runId: "run-crash-1",
          kind: "tool",
          status: "running",
          epoch: 1,
          attempt: 1,
          restarts: 0,
          turnCount: 1,
          toolCallId: "c2",
          toolName: "unsafe_ext",
          operationId: "op-unsafe-crash",
          replayPolicy: "unsafe",
          argsJson: "{}",
          abortRequested: false,
          runKind: "draft",
          createdAt: clock.now(),
          updatedAt: clock.now(),
        });
        const c = tx.getConversation(conv.id)!;
        c.activeRunId = "run-crash-1";
        c.liveState = {
          run: {
            runId: "run-crash-1",
            taskId: "run-crash-1",
            submissionIds: [subId],
            turns: 1,
            startedAt: clock.now(),
          },
          tools: [
            { taskId: "tool-safe-1", callId: "c1", toolName: "safe_check", status: "running" },
            { taskId: "tool-unsafe-1", callId: "c2", toolName: "unsafe_ext", status: "running" },
          ],
        };
        tx.saveConversation(c);
      });
      db1.close();
    }

    // Phase B: reopen SQLite file with a brand-new store & runner, run bootRecover()
    {
      const db2 = openDatabase(dbPath);
      try {
        migrate(db2);
        const store2 = new SqliteHarnessStore(db2);
        const recoveredModel = createFakeStreamModel([
          [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "Recovered from SQLite!" },
            { type: "text-end", id: "t1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 5, text: 5, reasoning: 0 },
              },
            },
          ],
        ]);

        const runner2 = new DurableHarnessRunner({
          storage: store2,
          registry,
          modelProvider: () => recoveredModel,
          clock,
        });

        await runner2.bootRecover();
        await runner2.waitForIdle(convId);

        expect(safeCalls).toBe(1);
        expect(unsafeCalls).toBe(0);

        const finalSub = store2.transaction((tx) => tx.getSubmission(subId));
        expect(finalSub?.status).toBe("done");
        const entries = store2.transaction((tx) => tx.listEntries(convId));
        const assistantTexts = entries
          .filter((e) => e.kind === "assistant")
          .map((e) => (JSON.parse(e.contentJson) as { text?: string }).text);
        expect(assistantTexts).toContain("Recovered from SQLite!");
      } finally {
        db2.close();
      }
    }
  });

  it("3. enforces atomic draft revision CAS, operation receipt deduplication, and grouped Undo", () => {
    const dbPath = createTempDbPath();
    const db = openDatabase(dbPath);
    try {
      migrate(db);
      const { sectorId } = seedSectorAndMission(db);
      const store = new SqliteHarnessStore(db);
      const scope: ConversationScope = {
        workspaceId: "ws-1",
        principalId: "u-1",
        sectorId,
        role: "studio",
        targetId: "draft-undo",
      };
      const runner = new DurableHarnessRunner({
        storage: store,
        registry: new HarnessRegistry(),
        modelProvider: () => null,
        clock: new DeterministicClock(),
      });
      const conv = runner.ensureConversation("studio:draft-undo", scope);

      // Initial revision r0 (manual baseline)
      const r0 = store.commitDraftRevisionWithReceipt({
        conversationId: conv.id,
        scope,
        expectedHead: null,
        revision: {
          id: "rev-0",
          conversationId: conv.id,
          parentId: null,
          operationId: "op-0",
          sourceGroup: "manual-init",
          strategyJson: JSON.stringify({ name: "v0" }),
          checkJson: JSON.stringify({ passed: true }),
          createdAt: 1000,
        },
        receipt: { operationId: "op-0", result: { output: "saved v0" }, createdAt: 1000 },
      });
      expect(r0.ok).toBe(true);

      // Multi-step AI edit group "ai-req-1": r1 -> r2
      const r1 = store.commitDraftRevisionWithReceipt({
        conversationId: conv.id,
        scope,
        expectedHead: "rev-0",
        revision: {
          id: "rev-1",
          conversationId: conv.id,
          parentId: "rev-0",
          operationId: "op-1",
          sourceGroup: "ai-req-1",
          strategyJson: JSON.stringify({ name: "v1" }),
          checkJson: JSON.stringify({ passed: true }),
          createdAt: 1001,
        },
        receipt: { operationId: "op-1", result: { output: "saved v1" }, createdAt: 1001 },
      });
      expect(r1.ok).toBe(true);

      const r2 = store.commitDraftRevisionWithReceipt({
        conversationId: conv.id,
        scope,
        expectedHead: "rev-1",
        revision: {
          id: "rev-2",
          conversationId: conv.id,
          parentId: "rev-1",
          operationId: "op-2",
          sourceGroup: "ai-req-1",
          strategyJson: JSON.stringify({ name: "v2" }),
          checkJson: JSON.stringify({ passed: true }),
          createdAt: 1002,
        },
        receipt: { operationId: "op-2", result: { output: "saved v2" }, createdAt: 1002 },
      });
      expect(r2.ok).toBe(true);

      // Retrying op-2 returns stored receipt (idempotent!) without mutating head
      const r2Retry = store.commitDraftRevisionWithReceipt({
        conversationId: conv.id,
        scope,
        expectedHead: "rev-1", // even though head is now rev-2!
        revision: {
          id: "rev-2-dup",
          conversationId: conv.id,
          parentId: "rev-1",
          operationId: "op-2",
          sourceGroup: "ai-req-1",
          strategyJson: JSON.stringify({ name: "v2" }),
          checkJson: JSON.stringify({ passed: true }),
          createdAt: 1003,
        },
        receipt: { operationId: "op-2", result: { output: "dup" }, createdAt: 1003 },
      });
      expect(r2Retry.ok).toBe(true);
      if (r2Retry.ok) {
        expect(r2Retry.deduplicated).toBe(true);
        expect(r2Retry.receipt.result.output).toBe("saved v2");
      }

      // CAS conflict with stale expectedHead ("rev-0" instead of "rev-2")
      const staleEdit = store.commitDraftRevisionWithReceipt({
        conversationId: conv.id,
        scope,
        expectedHead: "rev-0",
        revision: {
          id: "rev-stale",
          conversationId: conv.id,
          parentId: "rev-0",
          operationId: "op-stale",
          sourceGroup: "tab-2",
          strategyJson: JSON.stringify({ name: "stale" }),
          checkJson: null,
          createdAt: 1004,
        },
        receipt: { operationId: "op-stale", result: { output: "stale" }, createdAt: 1004 },
      });
      expect(staleEdit.ok).toBe(false);
      if (!staleEdit.ok && staleEdit.reason === "conflict") {
        expect(staleEdit.currentHead).toBe("rev-2");
      }

      // Grouped Undo of "ai-req-1" (rev-2 & rev-1) -> appends predecessor rev-0 as new immutable head!
      const undo = store.undoDraftGroup({
        conversationId: conv.id,
        scope,
        expectedHead: "rev-2",
        operationId: "op-undo-1",
        now: 1005,
      });
      expect(undo.ok).toBe(true);
      if (undo.ok) {
        expect(undo.revision.parentId).toBe("rev-2");
        expect(JSON.parse(undo.revision.strategyJson)).toEqual({ name: "v0" });
      }

      // Retried Undo with same operationId deduplicates cleanly
      const undoRetry = store.undoDraftGroup({
        conversationId: conv.id,
        scope,
        expectedHead: "rev-2",
        operationId: "op-undo-1",
        now: 1006,
      });
      expect(undoRetry.ok).toBe(true);
      if (undoRetry.ok && undo.ok) {
        expect(undoRetry.deduplicated).toBe(true);
        expect(undoRetry.revision.id).toBe(undo.revision.id);
      }

      // Stale Undo CAS conflict
      const staleUndo = store.undoDraftGroup({
        conversationId: conv.id,
        scope,
        expectedHead: "rev-0",
        operationId: "op-undo-stale",
        now: 1007,
      });
      expect(staleUndo.ok).toBe(false);
    } finally {
      db.close();
    }
  });

  it("4. reads and writes scoped versioned user preference docs in agent_docs", () => {
    const dbPath = createTempDbPath();
    const db = openDatabase(dbPath);
    try {
      migrate(db);
      const { sectorId, otherSectorId } = seedSectorAndMission(db);
      const store = new SqliteHarnessStore(db);
      const scope: ConversationScope = {
        workspaceId: "ws-1",
        principalId: "u-1",
        sectorId,
        role: "studio",
        targetId: "prefs",
      };

      expect(store.readUserPreference("auto_backtest", scope)).toBeNull();

      const saved1 = store.writeUserPreference({
        key: "auto_backtest",
        scope,
        version: 1,
        updatedBy: "user",
        provenance: "settings_toggle",
        data: { enabled: true, horizonDays: 30 },
        updatedAt: 2000,
      });
      expect(saved1.version).toBe(1);

      const readBack = store.readUserPreference("auto_backtest", scope);
      expect(readBack?.data).toEqual({ enabled: true, horizonDays: 30 });
      expect(readBack?.provenance).toBe("settings_toggle");

      // Wrong sector cannot read another sector's preference doc
      expect(() =>
        store.readUserPreference("auto_backtest", { ...scope, sectorId: otherSectorId }),
      ).toThrow(ScopeMismatchError);
    } finally {
      db.close();
    }
  });

  it("5. bridges mission journal and refuses agent.read when mission closes mid-read", async () => {
    const dbPath = createTempDbPath();
    const db = openDatabase(dbPath);
    try {
      migrate(db);
      const { sectorId, missionId } = seedSectorAndMission(db, { missionState: "live" });
      const store = new SqliteHarnessStore(db);
      const journal = createSqliteJournalBridge(db);
      const clock = new DeterministicClock();

      const missionScope: ConversationScope = {
        workspaceId: "ws-1",
        principalId: "u-1",
        sectorId,
        role: "mission",
        targetId: String(missionId),
      };

      // Open mission allows agent.read
      const openRead = journal.recordToolEvidence!(
        missionScope,
        "read_orb_statement",
        { orbId: 1 },
        "balance=100",
        "run-open",
      );
      expect(openRead.ok).toBe(true);

      // Now run DurableHarnessRunner where mission closes MID-TOOL execution!
      const registry = new HarnessRegistry();
      registry.registerTool({
        name: "read_mid_close",
        version: 1,
        description: "Reads mission while it closes",
        inputSchema: z.object({}),
        replay: "safe",
        roles: ["mission"],
        execute: async () => {
          // Simulate mission closing mid-read!
          db.query("UPDATE missions SET state = 'closed' WHERE id = ?").run(missionId);
          return { output: "SENSITIVE_EVIDENCE_MUST_BE_DISCARDED" };
        },
      });

      const model = createFakeStreamModel([
        [
          { type: "tool-call", toolCallId: "tc-mc", toolName: "read_mid_close", input: "{}" },
          {
            type: "finish",
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, text: 5, reasoning: 0 },
            },
          },
        ],
        [
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Mission is closed; answered from permitted window." },
          { type: "text-end", id: "t1" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 12, noCache: 12, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 8, text: 8, reasoning: 0 },
            },
          },
        ],
      ]);

      const runner = new DurableHarnessRunner({
        storage: store,
        registry,
        modelProvider: () => model,
        clock,
        journal,
      });

      const conv = runner.ensureConversation(`mission:${missionId}`, missionScope);
      runner.submit({
        conversationId: conv.id,
        requestId: "req-mid-close",
        mode: "input",
        payload: { text: "Check mission fills" },
      });
      await runner.waitForIdle(conv.id);

      // Verify evidence was discarded before reaching model & tool-result entry!
      const entries = store.transaction((tx) => tx.listEntries(conv.id));
      const toolResult = entries.find((e) => e.kind === "tool-result");
      expect(toolResult?.contentJson).not.toContain("SENSITIVE_EVIDENCE_MUST_BE_DISCARDED");
      expect(toolResult?.contentJson).toContain("mission closed");

      // Verify journal has chat + scout.said + only the 1 pre-close agent.read (ZERO post-close agent.read)
      const journalRows = db
        .query<{ type: string; content: string }, [number]>(
          "SELECT type, content FROM journal WHERE mission_id = ? ORDER BY seq ASC",
        )
        .all(missionId);
      const agentReads = journalRows.filter((r) => r.type === "agent.read");
      expect(agentReads).toHaveLength(1);
      expect(journalRows.some((r) => r.type === "chat")).toBe(true);
      expect(journalRows.some((r) => r.type === "scout.said")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("6. prove-wrong: rolls back failed transactions atomically, enforces SQLite CHECK constraints, and blocks cross-sector mission journal writes", () => {
    const dbPath = createTempDbPath();
    const db = openDatabase(dbPath);
    try {
      migrate(db);
      const { sectorId, otherSectorId, missionId } = seedSectorAndMission(db);
      const store = new SqliteHarnessStore(db);
      const journal = createSqliteJournalBridge(db);
      const scope: ConversationScope = {
        workspaceId: "ws-1",
        principalId: "u-1",
        sectorId,
        role: "studio",
        targetId: "draft-rb",
      };

      // Transaction rollback on thrown error leaves zero partial writes
      expect(() =>
        store.transaction((tx) => {
          tx.saveConversation({
            id: "conv-rollback",
            key: "studio:rollback",
            scope,
            role: "studio",
            activeRunId: null,
            contextHeadEntryId: null,
            streamVersion: 0,
            liveState: {},
            createdAt: 1000,
            updatedAt: 1000,
          });
          throw new Error("Simulated crash inside transaction");
        }),
      ).toThrow(/Simulated crash/);
      expect(store.transaction((tx) => tx.getConversation("conv-rollback"))).toBeNull();

      // SQLite STRICT CHECK constraint rejects invalid task status at DB layer
      const conv = new DurableHarnessRunner({
        storage: store,
        registry: new HarnessRegistry(),
        modelProvider: () => null,
        clock: new DeterministicClock(),
      }).ensureConversation("studio:check", scope);
      expect(() =>
        db
          .query(
            `INSERT INTO agent_tasks (
               id, conversation_id, run_id, kind, status, run_kind, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run("bad-task", conv.id, "run-1", "run", "BOGUS_STATUS", "draft", 1000, 1000),
      ).toThrow();

      // Cross-sector mission journal bridge attempt throws ScopeMismatchError
      const forgedScope: ConversationScope = {
        workspaceId: "ws-1",
        principalId: "u-1",
        sectorId: otherSectorId,
        role: "mission",
        targetId: String(missionId),
      };
      expect(() =>
        journal.recordToolEvidence!(forgedScope, "read_orb", {}, "leaked", "run-forged"),
      ).toThrow(ScopeMismatchError);
    } finally {
      db.close();
    }
  });

  it("7. P0-6 & P0-7 & P1-17: cross-sector operationId isolation + payload digest conflict, SQLite call_index ordering, and config env precedence", () => {
    const { loadConfig } = require("../src/infrastructure/config") as typeof import("../src/infrastructure/config");
    const db = openDatabase(":memory:");
    try {
      migrate(db);
      const { sectorId, otherSectorId } = seedSectorAndMission(db);
      const store = new SqliteHarnessStore(db);
      const clock = new DeterministicClock();
      const runner = new DurableHarnessRunner({
        storage: store,
        registry: new HarnessRegistry(),
        modelProvider: () => null,
        clock,
      });

      const scope1: ConversationScope = {
        workspaceId: "ws-1",
        principalId: "u-1",
        sectorId,
        role: "studio",
        targetId: "draft-a",
      };
      const scope2: ConversationScope = {
        workspaceId: "ws-1",
        principalId: "u-1",
        sectorId: otherSectorId,
        role: "studio",
        targetId: "draft-b",
      };
      const conv1 = runner.ensureConversation("studio:s1:a", scope1);
      const conv2 = runner.ensureConversation("studio:s2:b", scope2);

      // P0-6: Sector 1 and Sector 2 both commit with the SAME operationId = "shared-op"
      const res1 = store.commitDraftRevisionWithReceipt({
        conversationId: conv1.id,
        scope: scope1,
        expectedHead: null,
        revision: {
          id: "rev-s1",
          conversationId: conv1.id,
          parentId: null,
          operationId: "shared-op",
          sourceGroup: null,
          strategyJson: JSON.stringify({ name: "private A" }),
          checkJson: null,
          createdAt: 1000,
        },
        receipt: { operationId: "shared-op", result: { output: "ok A" }, createdAt: 1000 },
      });
      expect(res1.ok).toBe(true);
      if (res1.ok) expect(res1.deduplicated).toBe(false);

      const res2 = store.commitDraftRevisionWithReceipt({
        conversationId: conv2.id,
        scope: scope2,
        expectedHead: null,
        revision: {
          id: "rev-s2",
          conversationId: conv2.id,
          parentId: null,
          operationId: "shared-op",
          sourceGroup: null,
          strategyJson: JSON.stringify({ name: "private B" }),
          checkJson: null,
          createdAt: 1001,
        },
        receipt: { operationId: "shared-op", result: { output: "ok B" }, createdAt: 1001 },
      });
      // Must NOT leak Sector 1's revision!
      expect(res2.ok).toBe(true);
      if (res2.ok) {
        expect(res2.deduplicated).toBe(false);
        expect(res2.revision.id).toBe("rev-s2");
        expect(JSON.parse(res2.revision.strategyJson).name).toBe("private B");
      }

      // Reusing same (conversationId, operationId) with DIFFERENT strategy MUST return conflict (409)
      const conflictRes = store.commitDraftRevisionWithReceipt({
        conversationId: conv1.id,
        scope: scope1,
        expectedHead: "rev-s1",
        revision: {
          id: "rev-s1-tampered",
          conversationId: conv1.id,
          parentId: "rev-s1",
          operationId: "shared-op",
          sourceGroup: null,
          strategyJson: JSON.stringify({ name: "tampered A" }),
          checkJson: null,
          createdAt: 1002,
        },
        receipt: { operationId: "shared-op", result: { output: "tampered" }, createdAt: 1002 },
      });
      expect(conflictRes.ok).toBe(false);
      if (!conflictRes.ok) expect(conflictRes.reason).toBe("conflict");

      // P0-7: SQLite listTasksForRun sorts identical created_at tasks by call_index (NOT random UUID)
      const reverseUuids = ["zzz", "yyy", "xxx", "www", "vvv", "uuu", "ttt", "sss"];
      store.transaction((tx) => {
        for (let i = 0; i < 8; i++) {
          tx.saveTask({
            id: `tool-${reverseUuids[i]}`,
            conversationId: conv1.id,
            runId: "run-order",
            kind: "tool",
            status: "pending",
            epoch: 1,
            attempt: 0,
            restarts: 0,
            turnCount: 1,
            callIndex: i,
            toolCallId: `tc-${i}`,
            toolName: "step",
            abortRequested: false,
            runKind: "draft",
            createdAt: 5000,
            updatedAt: 5000,
          });
        }
      });
      const ordered = store.transaction((tx) => tx.listTasksForRun("run-order"));
      expect(ordered.map((t) => t.callIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);

      // P1-17: config.ts supports AGENTIX_MODEL_URL + AGENTIX_MODEL_KEY without AGENTIX_MODEL,
      // OPENAI_BASE_URL + OPENAI_API_KEY, and keyless local endpoints
      const cfgCustom = loadConfig({
        AGENTIX_MODEL_URL: "https://proxy.example/v1",
        AGENTIX_MODEL_KEY: "sk-custom",
      });
      expect(cfgCustom.model).toEqual({
        id: "openai/gpt-4o-mini",
        url: "https://proxy.example/v1",
        apiKey: "sk-custom",
      });

      const cfgLocal = loadConfig({
        AGENTIX_MODEL_URL: "http://127.0.0.1:11434/v1",
        AGENTIX_MODEL: "llama3.2",
      });
      expect(cfgLocal.model).toEqual({
        id: "openai/llama3.2",
        url: "http://127.0.0.1:11434/v1",
      });

      const cfgOpenAiBase = loadConfig({
        AGENTIX_MODEL: "openai/gpt-4o",
        OPENAI_BASE_URL: "https://alt.openai.example/v1",
        OPENAI_API_KEY: "sk-openai",
      });
      expect(cfgOpenAiBase.model).toEqual({
        id: "openai/gpt-4o",
        url: "https://alt.openai.example/v1",
        apiKey: "sk-openai",
      });
    } finally {
      db.close();
    }
  });

  it("10. adopts an idle draft Studio conversation into saved-<id> while guarding active runs and existing history", () => {
    const dbPath = createTempDbPath();
    const db = openDatabase(dbPath);
    try {
      migrate(db);
      const { sectorId } = seedSectorAndMission(db);
      const store = new SqliteHarnessStore(db);
      const runner = new DurableHarnessRunner({
        storage: store,
        registry: new HarnessRegistry(),
        modelProvider: () => null,
        clock: new DeterministicClock(),
      });

      const draftScope: ConversationScope = {
        workspaceId: "default",
        principalId: "owner",
        sectorId,
        role: "studio",
        targetId: "draft-new-1",
      };
      const draftConv = runner.ensureConversation(`studio:${sectorId}:draft-new-1`, draftScope);

      // Record chat history and a draft revision on the unsaved draft
      store.transaction((tx) => {
        tx.appendEntry({
          conversationId: draftConv.id,
          kind: "user",
          role: "user",
          contentJson: JSON.stringify({ text: "Build a SOL RSI strategy" }),
          createdAt: 1000,
        });
        tx.appendEntry({
          conversationId: draftConv.id,
          kind: "assistant",
          role: "assistant",
          contentJson: JSON.stringify({ text: "Created SOL RSI Reversion." }),
          createdAt: 1001,
        });
      });
      store.commitDraftRevisionWithReceipt({
        conversationId: draftConv.id,
        scope: draftScope,
        expectedHead: null,
        revision: {
          id: "rev-draft-1",
          conversationId: draftConv.id,
          parentId: null,
          operationId: "op-draft-1",
          sourceGroup: "agent",
          strategyJson: JSON.stringify({ name: "sol-rsi" }),
          checkJson: JSON.stringify({ passed: true }),
          createdAt: 1001,
        },
        receipt: { operationId: "op-draft-1", result: { output: "saved" }, createdAt: 1001 },
      });

      // Guard 1: active run prevents mid-run re-keying
      store.transaction((tx) => {
        const c = tx.getConversation(draftConv.id)!;
        c.activeRunId = "run-live";
        tx.saveConversation(c);
      });
      const blocked = store.adoptStudioConversation({
        workspaceId: "default",
        principalId: "owner",
        sectorId,
        sourceKey: `studio:${sectorId}:draft-new-1`,
        sourceTargetId: "draft-new-1",
        targetKey: `studio:${sectorId}:saved-7`,
        targetTargetId: "saved-7",
      });
      expect(blocked.adopted).toBe(false);
      expect(blocked.activeRun).toBe(true);

      // Clear active run and seed an empty placeholder at saved-7 (should be replaced cleanly)
      store.transaction((tx) => {
        const c = tx.getConversation(draftConv.id)!;
        c.activeRunId = null;
        tx.saveConversation(c);
      });
      runner.ensureConversation(`studio:${sectorId}:saved-7`, {
        ...draftScope,
        targetId: "saved-7",
      });

      const adopted = store.adoptStudioConversation({
        workspaceId: "default",
        principalId: "owner",
        sectorId,
        sourceKey: `studio:${sectorId}:draft-new-1`,
        sourceTargetId: "draft-new-1",
        targetKey: `studio:${sectorId}:saved-7`,
        targetTargetId: "saved-7",
      });
      expect(adopted.adopted).toBe(true);
      expect(adopted.conversationId).toBe(draftConv.id);

      // Verify saved-7 now holds all original entries & draft revisions, and draft-new-1 is gone
      const snapshot = store.transaction((tx) => {
        const oldConv = tx.getConversationByKey(`studio:${sectorId}:draft-new-1`);
        const savedConv = tx.getConversationByKey(`studio:${sectorId}:saved-7`);
        const entries = savedConv ? tx.listEntries(savedConv.id) : [];
        const head = savedConv ? tx.getDraftHead(savedConv.id) : null;
        return { oldConv, savedConv, entries, head };
      });
      expect(snapshot.oldConv).toBeNull();
      expect(snapshot.savedConv?.id).toBe(draftConv.id);
      expect(snapshot.savedConv?.scope.targetId).toBe("saved-7");
      expect(snapshot.entries.length).toBe(2);
      expect(snapshot.head).toBe("rev-draft-1");

      // Guard 2: never steal an already-saved strategy's conversation
      const steal = store.adoptStudioConversation({
        workspaceId: "default",
        principalId: "owner",
        sectorId,
        sourceKey: `studio:${sectorId}:saved-7`,
        sourceTargetId: "saved-7",
        targetKey: `studio:${sectorId}:saved-8`,
        targetTargetId: "saved-8",
      });
      expect(steal.adopted).toBe(false);
    } finally {
      db.close();
    }
  });
});
