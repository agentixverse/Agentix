import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  DurableHarnessRunner,
  HarnessRegistry,
  inspectStrategyForDeniedTools,
  patchStrategyFromNodeEdit,
  strategyToVisualGraph,
  type AgentixStrategyFile,
  type HarnessEvent,
  type JournalBridgePort,
} from "../src";
import {
  EventCollector,
  FakeClock,
  InMemoryHarnessStorage,
  createScriptedModel,
  makeScope,
} from "./durable/test-helpers";

describe("Pre-commit regressions — packages/harness", () => {
  test("P0-5: submitting a follow-up inside the idle event callback never strands the new run in pending", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();
    const events = new EventCollector();
    const { model } = createScriptedModel([
      { kind: "text", chunks: ["turn 1 reply"] },
      { kind: "text", chunks: ["turn 2 reply"] },
    ]);

    let convId = "";
    let submittedSecond = false;
    let runner!: DurableHarnessRunner;

    runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      events: {
        emit(ev: HarnessEvent) {
          events.emit(ev);
          if (ev.type === "submission" && ev.submission.status === "done" && !submittedSecond) {
            submittedSecond = true;
            queueMicrotask(() => {
              queueMicrotask(() => {
                runner.submit({
                  conversationId: convId,
                  requestId: "req-2",
                  mode: "input",
                  payload: { text: "second message" },
                });
              });
            });
          }
        },
      },
    });

    const conv = runner.ensureConversation("p0-5-key", makeScope("studio", "draft-p05"));
    convId = conv.id;

    runner.submit({
      conversationId: conv.id,
      requestId: "req-1",
      mode: "input",
      payload: { text: "first message" },
    });

    // Wait for both turns to complete with a hard timeout so a lost wakeup fails deterministically
    await Promise.race([
      (async () => {
        while (true) {
          const doneCount = storage.transaction(
            (tx) => tx.listSubmissions(conv.id).filter((s) => s.status === "done").length,
          );
          if (doneCount === 2) return;
          await new Promise((r) => setTimeout(r, 10));
        }
      })(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("P0-5 lost wakeup: second run stranded in pending")), 1500),
      ),
    ]);

    const finalConv = storage.transaction((tx) => tx.getConversation(conv.id));
    expect(finalConv?.activeRunId).toBeNull();
  });

  test("P0-7: multi-tool turn executes 8 tool calls deterministically in emitted call order", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();
    const executedOrder: number[] = [];

    registry.registerTool({
      name: "record_step",
      version: 1,
      description: "Record step index",
      inputSchema: z.object({ idx: z.number() }),
      replay: "safe",
      roles: ["studio"],
      execute: async (args) => {
        executedOrder.push(args.idx);
        return { output: `step-${args.idx}` };
      },
    });

    const calls = Array.from({ length: 8 }, (_, idx) => ({
      id: `call-${idx}`,
      name: "record_step",
      input: { idx },
    }));

    const { model } = createScriptedModel([
      { kind: "tool-calls", calls },
      { kind: "text", chunks: ["all 8 done"] },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
    });

    const conv = runner.ensureConversation("p0-7-key", makeScope("studio", "draft-p07"));
    runner.submit({
      conversationId: conv.id,
      requestId: "req-p07",
      mode: "input",
      payload: { text: "run 8 steps" },
    });

    await runner.waitForIdle(conv.id);
    expect(executedOrder).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  test("P0-8a: mid-tool abort prevents commitReceipt and journal.recordToolEvidence from writing", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();
    const evidenceCalls: string[] = [];

    let toolStarted!: () => void;
    const toolStartedPromise = new Promise<void>((r) => {
      toolStarted = r;
    });
    let releaseTool!: () => void;
    const releaseToolPromise = new Promise<void>((r) => {
      releaseTool = r;
    });

    let capturedOpId = "";
    registry.registerTool({
      name: "slow_mutator",
      version: 1,
      description: "Slow tool that commits a receipt",
      inputSchema: z.object({}),
      replay: "unsafe",
      roles: ["mission"],
      execute: async (_args, ctx) => {
        capturedOpId = ctx.operationId;
        toolStarted();
        await releaseToolPromise;
        // Late commit attempt after abort
        ctx.commitReceipt?.({ output: "late-receipt" });
        return { output: "late-result" };
      },
    });

    const journal: JournalBridgePort = {
      isMissionClosed: () => false,
      recordToolEvidence: (_scope, toolName) => {
        evidenceCalls.push(toolName);
        return { ok: true, journalSeq: 99 };
      },
    };

    const { model } = createScriptedModel([
      { kind: "tool-calls", calls: [{ id: "c1", name: "slow_mutator", input: {} }] },
      { kind: "text", chunks: ["done"] },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      journal,
    });

    const conv = runner.ensureConversation("p0-8a-key", makeScope("mission", "42"));
    const sub = runner.submit({
      conversationId: conv.id,
      requestId: "req-p08a",
      mode: "input",
      payload: { text: "run slow tool" },
    });

    await toolStartedPromise;
    await runner.abort(conv.id, sub.runId!);
    releaseTool();
    await runner.waitForIdle(conv.id);

    const receipt = storage.transaction((tx) => tx.getReceipt(capturedOpId));
    expect(receipt).toBeNull();
    expect(evidenceCalls).toEqual([]);
  });

  test("P0-8b: closed mission offers zero tools and refuses tool execution before def.execute runs", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();
    let sideEffectCount = 0;

    registry.registerTool({
      name: "remember_preference",
      version: 1,
      description: "Mutate preference doc",
      inputSchema: z.object({ note: z.string() }),
      replay: "unsafe",
      roles: ["mission"],
      execute: async () => {
        sideEffectCount += 1;
        return { output: "saved" };
      },
    });

    const journal: JournalBridgePort = {
      isMissionClosed: () => true,
      recordToolEvidence: () => ({ ok: false, reason: "mission_closed" }),
    };

    const { model } = createScriptedModel([
      {
        kind: "tool-calls",
        calls: [{ id: "c-closed", name: "remember_preference", input: { note: "sneaky" } }],
      },
      { kind: "text", chunks: ["acknowledged closed mission"] },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      journal,
    });

    const conv = runner.ensureConversation("p0-8b-key", makeScope("mission", "99"));
    runner.submit({
      conversationId: conv.id,
      requestId: "req-p08b",
      mode: "input",
      payload: { text: "save a note" },
    });

    await runner.waitForIdle(conv.id);

    // 1. def.execute must NEVER have run
    expect(sideEffectCount).toBe(0);
    // 2. System entry must have offered zero tools
    const sysEntry = storage.transaction((tx) =>
      tx.listEntries(conv.id).find((e) => e.kind === "system"),
    );
    const parsedSys = sysEntry ? JSON.parse(sysEntry.contentJson) : {};
    expect(parsedSys.tools ?? []).toEqual([]);
  });

  test("P0-9 (harness): renderSections errors are surfaced via onPromptError callback", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();
    const errors: Array<{ key: string; message: string }> = [];

    registry.registerSection({
      key: "mission_state",
      roles: ["mission"],
      render: () => {
        throw new Error("no such column: closed_at");
      },
    });

    const { model } = createScriptedModel([{ kind: "text", chunks: ["hi"] }]);
    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      onPromptError: (err, sectionKey) => {
        errors.push({ key: sectionKey, message: err instanceof Error ? err.message : String(err) });
      },
    });

    const conv = runner.ensureConversation("p0-9-key", makeScope("mission", "7"));
    runner.submit({
      conversationId: conv.id,
      requestId: "req-p09",
      mode: "input",
      payload: { text: "status?" },
    });

    await runner.waitForIdle(conv.id);
    expect(errors).toEqual([{ key: "mission_state", message: "no such column: closed_at" }]);
  });

  test("P0-10 (security.ts): CEL_TOOL_CALL_RE catches whitespace and newline bypasses around dot", () => {
    const strategy = {
      agentix: 2,
      name: "cel-whitespace-bypass",
      uses: { p: { orb: "propstream" } },
      tree: {
        id: "root",
        kind: "line",
        children: [
          { id: "w1", kind: "wait", if: "p . arena_status({}) != null" },
          { id: "w2", kind: "wait", if: "p\n.\tjoin_round({}) != null" },
        ],
      },
    };
    const res = inspectStrategyForDeniedTools(strategy, []);
    expect(res.ok).toBe(false);
    expect(res.violations.map((v) => v.tool)).toEqual(["arena_status", "join_round"]);
  });

  test("P1-4: runner.shutdown() cancels in-memory work non-destructively so bootRecover() resumes cleanly", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    let started!: () => void;
    const startedPromise = new Promise<void>((r) => {
      started = r;
    });

    const { model: hangingModel } = createScriptedModel([
      { kind: "hang", partialChunks: ["partial..."], onStarted: () => started() },
    ]);

    const runner1 = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => hangingModel,
      clock,
    });

    const conv = runner1.ensureConversation("p1-4-key", makeScope("studio", "draft-p14"));
    runner1.submit({
      conversationId: conv.id,
      requestId: "req-p14",
      mode: "input",
      payload: { text: "keep going after restart" },
    });

    await startedPromise;
    await runner1.shutdown();

    // Verify durable state was NOT aborted or marked unanswered
    const afterShutdown = storage.transaction((tx) => ({
      conv: tx.getConversation(conv.id),
      sub: tx.listSubmissions(conv.id)[0],
      tasks: tx.listLiveTasks(),
    }));
    expect(afterShutdown.conv?.activeRunId).not.toBeNull();
    expect(afterShutdown.sub?.status).toBe("placed");
    expect(afterShutdown.tasks.some((t) => t.abortRequested)).toBe(false);

    // Boot a fresh runner on the same storage and confirm bootRecover finishes the run
    const { model: resumedModel } = createScriptedModel([
      { kind: "text", chunks: ["resumed cleanly!"] },
    ]);
    const runner2 = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => resumedModel,
      clock,
    });
    await runner2.bootRecover();
    await runner2.waitForIdle(conv.id);

    const finalSub = storage.transaction((tx) => tx.listSubmissions(conv.id)[0]);
    expect(finalSub?.status).toBe("done");
  });

  test("P1-5: bootRecover applies queued steer when waiting run has all tools terminal; idle submit drains kept queued submissions", async () => {
    // Part A: bootRecover with waiting run + terminal tools + queued steer
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();
    const { model } = createScriptedModel([{ kind: "text", chunks: ["steered reply"] }]);

    const runner1 = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
    });
    const conv = runner1.ensureConversation("p1-5a-key", makeScope("studio", "draft-p15a"));
    storage.transaction((tx) => {
      const u = tx.appendEntry({
        conversationId: conv.id,
        kind: "user",
        role: "user",
        contentJson: JSON.stringify({ text: "initial" }),
        createdAt: clock.now(),
      });
      tx.saveSubmission({
        id: "sub-1",
        conversationId: conv.id,
        requestId: "r1",
        payloadDigest: "d1",
        mode: "input",
        payload: { text: "initial" },
        orderSeq: tx.nextSubmissionOrder(),
        status: "placed",
        entryId: u.id,
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      tx.saveSubmission({
        id: "sub-steer",
        conversationId: conv.id,
        requestId: "r-steer",
        payloadDigest: "d-steer",
        mode: "steer",
        payload: { text: "use 5% stop instead" },
        orderSeq: tx.nextSubmissionOrder(),
        status: "queued",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      tx.saveTask({
        id: "run-1",
        conversationId: conv.id,
        runId: "run-1",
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
        id: "tool-1",
        conversationId: conv.id,
        runId: "run-1",
        kind: "tool",
        status: "terminal",
        epoch: 1,
        attempt: 1,
        restarts: 0,
        turnCount: 1,
        toolCallId: "tc-1",
        toolName: "check",
        abortRequested: false,
        runKind: "draft",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      conv.activeRunId = "run-1";
      conv.liveState = {
        run: { runId: "run-1", taskId: "run-1", submissionIds: ["sub-1"], turns: 1, startedAt: clock.now() },
      };
      tx.saveConversation(conv);
    });

    await runner1.bootRecover();
    await runner1.waitForIdle(conv.id);

    const steerSub = storage.transaction((tx) => tx.getSubmission("sub-steer"));
    expect(steerSub?.status).toBe("done");

    // Part B: idle submit drains previously kept queued submissions in orderSeq order
    const storageB = new InMemoryHarnessStorage();
    const { model: modelB } = createScriptedModel([{ kind: "text", chunks: ["answered both"] }]);
    const runnerB = new DurableHarnessRunner({
      storage: storageB,
      registry,
      modelProvider: () => modelB,
      clock,
    });
    const convB = runnerB.ensureConversation("p1-5b-key", makeScope("studio", "draft-p15b"));
    storageB.transaction((tx) => {
      tx.saveSubmission({
        id: "sub-kept",
        conversationId: convB.id,
        requestId: "r-kept",
        payloadDigest: "d-kept",
        mode: "followUp",
        payload: { text: "kept message" },
        orderSeq: tx.nextSubmissionOrder(),
        status: "queued",
        onAbort: "keep",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
    });

    runnerB.submit({
      conversationId: convB.id,
      requestId: "r-new",
      mode: "input",
      payload: { text: "new message" },
    });
    await runnerB.waitForIdle(convB.id);

    const keptAfter = storageB.transaction((tx) => tx.getSubmission("sub-kept"));
    expect(keptAfter?.status).toBe("done");
  });

  test("P1-6: transient auto-compaction failure does not fault the run; invalid checkSleep settles as tool error", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    registry.registerTool({
      name: "bad_sleep",
      version: 1,
      description: "Returns invalid sleep park",
      inputSchema: z.object({}),
      replay: "safe",
      roles: ["studio"],
      execute: async () => ({
        kind: "sleep",
        until: Number.NaN,
      }),
    });

    const { model } = createScriptedModel([
      { kind: "tool-calls", calls: [{ id: "c-sleep", name: "bad_sleep", input: {} }] },
      { kind: "text", chunks: ["recovered from compaction & sleep error"] },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      config: {
        compaction: {
          maxContextTokens: 1,
          keepRecentTokens: 0,
          summarize: async () => {
            throw new Error("transient compaction 503");
          },
        },
      },
    });

    const conv = runner.ensureConversation("p1-6-key", makeScope("studio", "draft-p16"));
    // Seed enough entries so auto-compaction triggers
    storage.transaction((tx) => {
      for (let i = 0; i < 4; i++) {
        tx.appendEntry({
          conversationId: conv.id,
          kind: i % 2 === 0 ? "user" : "assistant",
          role: i % 2 === 0 ? "user" : "assistant",
          contentJson: JSON.stringify({ text: `historical message ${i} `.repeat(20) }),
          createdAt: clock.now(),
        });
      }
    });

    runner.submit({
      conversationId: conv.id,
      requestId: "req-p16",
      mode: "input",
      payload: { text: "run even if compaction fails" },
    });
    await runner.waitForIdle(conv.id);

    const finalConv = storage.transaction((tx) => tx.getConversation(conv.id));
    expect(finalConv?.liveState.runFailure).toBeUndefined();
    const finalSub = storage.transaction((tx) => tx.listSubmissions(conv.id)[0]);
    expect(finalSub?.status).toBe("done");
  });

  test("P1-7: ensureConversation validates scope, dedup submit returns original runId, idle event includes runId, empty completion skips scout.said", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();
    const events = new EventCollector();
    const replies: string[] = [];

    const journal: JournalBridgePort = {
      recordAssistantReply: (_scope, text) => {
        replies.push(text);
        return 1;
      },
    };

    const { model } = createScriptedModel([{ kind: "text", chunks: [] }]);
    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      events,
      journal,
    });

    const scope1 = makeScope("mission", "55");
    const conv = runner.ensureConversation("p1-7-key", scope1);

    // Scope mismatch on ensureConversation must throw
    expect(() =>
      runner.ensureConversation("p1-7-key", { ...scope1, sectorId: 2 }),
    ).toThrow();
    expect(() =>
      runner.ensureConversation("p1-7-key", { ...scope1, principalId: "other-user" }),
    ).toThrow();

    const first = runner.submit({
      conversationId: conv.id,
      requestId: "req-p17",
      mode: "input",
      payload: { text: "hello" },
    });
    await runner.waitForIdle(conv.id);

    // Deduplicated submit AFTER run completes must still return original runId
    const dedup = runner.submit({
      conversationId: conv.id,
      requestId: "req-p17",
      mode: "input",
      payload: { text: "hello" },
    });
    expect(dedup.deduplicated).toBe(true);
    expect(dedup.runId).toBe(first.runId);

    // Idle event must carry runId
    const idleEv = events.events.find((e) => e.type === "idle");
    expect(idleEv).toBeDefined();
    expect((idleEv as { runId?: string }).runId).toBe(first.runId!);

    // Empty completion must NOT write empty scout.said
    expect(replies).toEqual([]);
  });

  test("P1-8 & P1-9: patchStrategyFromNodeEdit preserves custom 2-step strategy; strategyToVisualGraph handles seconds & unreferenced inputs", () => {
    const customStrategy: AgentixStrategyFile = {
      agentix: 2,
      name: "custom-unprotected",
      directions: "Hold without protection",
      uses: { main: { orb: "paper-net" } },
      inputs: {
        pair: {
          schema: { type: "assets", mode: "spot" },
          by: "fixed",
          default: ["paper:sol", "paper:usdc"],
        },
        order_usd: {
          schema: { type: "number", minimum: 10, maximum: 10000 },
          by: "deploy",
          default: 200,
        },
        custom_thresh: {
          schema: { type: "number", minimum: 1, maximum: 100 },
          by: "deploy",
          default: 42,
        },
        stop_loss_pct: {
          schema: { type: "number", minimum: 1, maximum: 50 },
          by: "deploy",
          default: 12,
        },
      },
      rooms: {
        bars: {
          from: "main",
          room: "market.{assets}.bar.30s",
          assets: ["pair"],
          last: 20,
        },
      },
      tree: {
        id: "root",
        kind: "line",
        children: [
          {
            id: "entry_signal",
            kind: "wait",
            if: "bars.body[0].close > inputs.custom_thresh",
          },
          {
            id: "buy_fixed",
            kind: "call",
            tool: "main.trade",
            input: {
              spot: {
                assets: { cel: "inputs.pair" },
                side: "buy",
                type: "market",
                qty: { asset: "paper:sol", amount: "1.0", decimals: 9 },
              },
            },
          },
        ],
      },
    };

    const patched = patchStrategyFromNodeEdit(customStrategy, {
      inputKey: "custom_thresh",
      value: 55,
    });
    // Must NOT overwrite directions into fabricated RSI-14 description!
    expect(patched.strategy.directions).toBe("Hold without protection");
    expect(patched.strategy.inputs?.custom_thresh?.default).toBe(55);

    // Seconds interval must be recognized
    const graph = strategyToVisualGraph(patched.strategy);
    expect(graph).not.toBeNull();
    expect((graph!.nodes[0]!.data as { interval?: string }).interval).toBe("30s");

    // Unused order_usd and stop_loss_pct must NOT be fabricated into Action subtitle
    const actionSubtitle = graph!.nodes[2]!.subtitle;
    expect(actionSubtitle).not.toContain("Buy $200");
    expect(actionSubtitle).not.toContain("SL -12%");
  });
});
