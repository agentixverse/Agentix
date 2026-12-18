import { describe, expect, it } from "bun:test";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import { z } from "zod";
import {
  ConversationBusyError,
  DurableHarnessRunner,
  HarnessRegistry,
  SubmissionConflictError,
  defineSignal,
  type ToolDef,
} from "../../src/durable";
import {
  EventCollector,
  FakeClock,
  InMemoryHarnessStorage,
  createScriptedModel,
  makeScope,
} from "./test-helpers";

describe("durable/runner", () => {
  it("1. deduplicates identical requestId and rejects changed payload with 409 conflict", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();
    const { model } = createScriptedModel([{ kind: "text", chunks: ["Hello!"] }]);
    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
    });

    const conv = runner.ensureConversation("studio:draft-1", makeScope("studio", "draft-1"));
    const [r1, r2] = await Promise.all([
      Promise.resolve(
        runner.submit({
          conversationId: conv.id,
          requestId: "req-1",
          mode: "input",
          payload: { text: "Build SOL RSI" },
        }),
      ),
      Promise.resolve(
        runner.submit({
          conversationId: conv.id,
          requestId: "req-1",
          mode: "input",
          payload: { text: "Build SOL RSI" },
        }),
      ),
    ]);

    expect(r1.submission.id).toBe(r2.submission.id);
    expect(r1.deduplicated || r2.deduplicated).toBe(true);

    expect(() =>
      runner.submit({
        conversationId: conv.id,
        requestId: "req-1",
        mode: "input",
        payload: { text: "Different payload" },
      }),
    ).toThrow(SubmissionConflictError);

    try {
      runner.submit({
        conversationId: conv.id,
        requestId: "req-1",
        mode: "input",
        payload: { text: "Different payload" },
      });
    } catch (err) {
      expect(err).toBeInstanceOf(SubmissionConflictError);
      expect((err as SubmissionConflictError).statusCode).toBe(409);
    }

    await runner.waitForIdle(conv.id);
    const entries = storage.transaction((tx) => tx.listEntries(conv.id));
    expect(entries.filter((e) => e.kind === "user")).toHaveLength(1);
    expect(entries.filter((e) => e.kind === "assistant")).toHaveLength(1);
  });

  it("2. executes multi-round tool calls via streamText .stream with 3-channel results and usage tracking", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const events = new EventCollector();
    const registry = new HarnessRegistry();

    let afterToolSeen: unknown = null;
    registry.registerTool({
      name: "lookup_price",
      version: 1,
      description: "Look up token price",
      inputSchema: z.object({ symbol: z.string() }),
      replay: "safe",
      roles: ["studio"],
      execute: async ({ symbol }) => ({
        output: `${symbol}: $142.50`,
        structuredOutput: { symbol, price: 142.5 },
        details: { card: "price", symbol, price: 142.5 },
      }),
    });
    registry.registerHook({
      name: "observer",
      roles: ["studio"],
      afterTool: async ({ result }) => {
        afterToolSeen = result.structuredOutput;
      },
    });

    const { model, callCount } = createScriptedModel([
      {
        kind: "tool-calls",
        textBefore: ["Checking price..."],
        calls: [{ id: "call-1", name: "lookup_price", input: { symbol: "SOL" } }],
        inputTokens: 20,
        outputTokens: 10,
      },
      {
        kind: "text",
        chunks: ["SOL is ", "$142.50."],
        inputTokens: 35,
        outputTokens: 12,
      },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      events,
    });

    const conv = runner.ensureConversation("studio:draft-2", makeScope("studio", "draft-2"));
    const sub = runner.submit({
      conversationId: conv.id,
      requestId: "req-price",
      mode: "input",
      payload: { text: "What is SOL price?" },
    });

    await runner.waitForIdle(conv.id);

    expect(callCount()).toBe(2);
    expect(afterToolSeen).toEqual({ symbol: "SOL", price: 142.5 });

    const finalSub = storage.transaction((tx) => tx.getSubmission(sub.submission.id));
    expect(finalSub?.status).toBe("done");
    expect(finalSub?.answerEntryId).toBeDefined();

    const updatedConv = storage.transaction((tx) => tx.getConversation(conv.id));
    expect(updatedConv?.liveState.usage?.inputTokens).toBe(55);
    expect(updatedConv?.liveState.usage?.outputTokens).toBe(22);
    expect(updatedConv?.liveState.usage?.totalTokens).toBe(77);
    expect(updatedConv?.streamVersion).toBeGreaterThan(0);

    // Ensure final state is not regressed by any late throttled partial
    clock.advance(5000);
    const afterClockConv = storage.transaction((tx) => tx.getConversation(conv.id));
    expect(afterClockConv?.liveState.generation).toBeUndefined();
    expect(afterClockConv?.liveState.run).toBeUndefined();
  });

  it("3. recovers from mid-stream crash with retry backoff and terminates at restartLimit", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    // First model fails twice, succeeds on 3rd attempt via retry backoff
    const { model: retryModel, callCount: retryCalls } = createScriptedModel([
      { kind: "error", error: new Error("503 upstream timeout"), partialChunks: ["part "] },
      { kind: "text", chunks: ["Recovered cleanly!"] },
    ]);

    const runner1 = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => retryModel,
      clock,
      config: { retryBackoffMs: [500, 1000], restartLimit: 3 },
    });

    const conv1 = runner1.ensureConversation("studio:retry", makeScope("studio", "retry"));
    const sub1 = runner1.submit({
      conversationId: conv1.id,
      requestId: "req-retry",
      mode: "input",
      payload: { text: "Try me" },
    });

    // Wait for first attempt to enter sleeping retry backoff
    await runner1.waitForSettledOrSleeping(conv1.id);
    expect(retryCalls()).toBe(1);

    // Advance clock to fire retry timer
    clock.advance(500);
    await runner1.waitForIdle(conv1.id);
    expect(retryCalls()).toBe(2);
    expect(storage.transaction((tx) => tx.getSubmission(sub1.submission.id))?.status).toBe("done");

    // Now test restartLimit termination via repeated crash + bootRecover
    const storage2 = new InMemoryHarnessStorage();
    const clock2 = new FakeClock();
    let started1!: () => void;
    const p1 = new Promise<void>((r) => {
      started1 = r;
    });
    let started2!: () => void;
    const p2 = new Promise<void>((r) => {
      started2 = r;
    });
    const { model: crashModel } = createScriptedModel([
      { kind: "hang", partialChunks: ["crashed1"], onStarted: started1 },
      { kind: "hang", partialChunks: ["crashed2"], onStarted: started2 },
    ]);

    const runner2 = new DurableHarnessRunner({
      storage: storage2,
      registry,
      modelProvider: () => crashModel,
      clock: clock2,
      config: { restartLimit: 2 },
    });

    const conv2 = runner2.ensureConversation("studio:crash-loop", makeScope("studio", "crash-loop"));
    const sub2 = runner2.submit({
      conversationId: conv2.id,
      requestId: "req-crash",
      mode: "input",
      payload: { text: "Crash loop" },
    });

    // Wait deterministically until attempt 1 is in-flight (`running`), then simulate crash #1
    await p1;
    await runner2.bootRecover();

    // Wait deterministically until attempt 2 is in-flight (`running`), then simulate crash #2 -> hits restartLimit (2)
    await p2;
    await runner2.bootRecover();
    await runner2.waitForIdle(conv2.id);

    const crashedConv = storage2.transaction((tx) => tx.getConversation(conv2.id));
    expect(crashedConv?.liveState.runFailure?.reason).toBe("restart_limit");
    const crashedSub = storage2.transaction((tx) => tx.getSubmission(sub2.submission.id));
    expect(crashedSub?.status).toBe("unanswered");
    expect(crashedSub?.failureReason).toBe("restart_limit");
  });

  it("4. enforces tool recovery: safe reruns, unsafe settles interrupted, operation receipt prevents duplicate mutation", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    let safeExecutions = 0;
    let unsafeExecutions = 0;
    let draftMutations = 0;

    registry.registerTool({
      name: "safe_read",
      version: 1,
      description: "Safe read",
      inputSchema: z.object({}),
      replay: "safe",
      roles: ["studio"],
      execute: async () => {
        safeExecutions++;
        return { output: `safe-run-${safeExecutions}` };
      },
    });
    registry.registerTool({
      name: "unsafe_action",
      version: 1,
      description: "Unsafe external action",
      inputSchema: z.object({}),
      replay: "unsafe",
      roles: ["studio"],
      execute: async () => {
        unsafeExecutions++;
        return { output: "should-not-rerun" };
      },
    });
    registry.registerTool({
      name: "mutate_draft",
      version: 1,
      description: "Mutate draft with receipt",
      inputSchema: z.object({ name: z.string() }),
      replay: "safe",
      roles: ["studio"],
      execute: async ({ name }, ctx) => {
        draftMutations++;
        const result = { output: `draft:${name}`, structuredOutput: { rev: "rev-1" } };
        ctx.commitReceipt?.(result);
        return result;
      },
    });

    const { model } = createScriptedModel([
      { kind: "text", chunks: ["Recovered after tool crash."] },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
    });

    const conv = runner.ensureConversation("studio:tool-rec", makeScope("studio", "tool-rec"));

    // Seed an active run with 3 in-flight `running` tool tasks as if process crashed mid-round
    storage.transaction((tx) => {
      const userEntry = tx.appendEntry({
        conversationId: conv.id,
        kind: "user",
        role: "user",
        contentJson: JSON.stringify({ text: "Run tools" }),
        createdAt: clock.now(),
      });
      tx.appendEntry({
        conversationId: conv.id,
        kind: "assistant",
        role: "assistant",
        contentJson: JSON.stringify({
          text: "",
          toolCalls: [
            { id: "c-safe", name: "safe_read", args: {} },
            { id: "c-unsafe", name: "unsafe_action", args: {} },
            { id: "c-receipt", name: "mutate_draft", args: { name: "v1" } },
          ],
        }),
        createdAt: clock.now(),
      });
      // Pre-commit receipt for c-receipt as if mutation committed right before crash!
      tx.saveReceipt({
        operationId: "op-receipt-1",
        result: { output: "draft:v1", structuredOutput: { rev: "rev-1" } },
        createdAt: clock.now(),
      });
      tx.saveSubmission({
        id: "sub-rec",
        conversationId: conv.id,
        requestId: "req-rec",
        payloadDigest: "dig",
        mode: "input",
        payload: { text: "Run tools" },
        orderSeq: tx.nextSubmissionOrder(),
        status: "placed",
        entryId: userEntry.id,
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      tx.saveTask({
        id: "run-rec",
        conversationId: conv.id,
        runId: "run-rec",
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
      for (const [id, callId, toolName, replayPolicy, opId, argsJson] of [
        ["t-safe", "c-safe", "safe_read", "safe", "op-safe-1", "{}"],
        ["t-unsafe", "c-unsafe", "unsafe_action", "unsafe", "op-unsafe-1", "{}"],
        ["t-receipt", "c-receipt", "mutate_draft", "safe", "op-receipt-1", JSON.stringify({ name: "v1" })],
      ] as const) {
        tx.saveTask({
          id,
          conversationId: conv.id,
          runId: "run-rec",
          kind: "tool",
          status: "running",
          epoch: 1,
          attempt: 1,
          restarts: 0,
          turnCount: 1,
          toolCallId: callId,
          toolName,
          operationId: opId,
          replayPolicy,
          argsJson,
          abortRequested: false,
          runKind: "draft",
          createdAt: clock.now(),
          updatedAt: clock.now(),
        });
      }
      const c = tx.getConversation(conv.id)!;
      c.activeRunId = "run-rec";
      c.liveState = {
        run: { runId: "run-rec", taskId: "run-rec", submissionIds: ["sub-rec"], turns: 1, startedAt: clock.now() },
        tools: [
          { taskId: "t-safe", callId: "c-safe", toolName: "safe_read", status: "running" },
          { taskId: "t-unsafe", callId: "c-unsafe", toolName: "unsafe_action", status: "running" },
          { taskId: "t-receipt", callId: "c-receipt", toolName: "mutate_draft", status: "running" },
        ],
      };
      tx.saveConversation(c);
    });

    await runner.bootRecover();
    await runner.waitForIdle(conv.id);

    expect(safeExecutions).toBe(1); // safe tool reran
    expect(unsafeExecutions).toBe(0); // unsafe tool did NOT rerun
    expect(draftMutations).toBe(0); // receipt reused without re-executing mutation!

    const toolResults = storage.transaction((tx) => tx.listEntries(conv.id)).filter((e) => e.kind === "tool-result");
    expect(toolResults).toHaveLength(3);
    const parsed = toolResults.map((e) => JSON.parse(e.contentJson) as { toolCallId: string; output: string; isError?: boolean });
    expect(parsed.find((r) => r.toolCallId === "c-safe")?.output).toBe("safe-run-1");
    expect(parsed.find((r) => r.toolCallId === "c-unsafe")?.isError).toBe(true);
    expect(parsed.find((r) => r.toolCallId === "c-unsafe")?.output).toContain("interrupted");
    expect(parsed.find((r) => r.toolCallId === "c-receipt")?.output).toBe("draft:v1");
  });

  it("5. abort(runId) mid-stream withdraws queued inputs and rejects late commits", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    let streamStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      streamStarted = resolve;
    });

    const { model } = createScriptedModel([
      { kind: "hang", partialChunks: ["Partial before abort"], onStarted: streamStarted },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
    });

    const conv = runner.ensureConversation("studio:abort", makeScope("studio", "abort"));
    const s1 = runner.submit({
      conversationId: conv.id,
      requestId: "req-abort-1",
      mode: "input",
      payload: { text: "Start long stream" },
    });
    const s2 = runner.submit({
      conversationId: conv.id,
      requestId: "req-abort-queued",
      mode: "followUp",
      payload: { text: "Queued follow-up" },
    });

    await startedPromise;
    const activeRunId = storage.transaction((tx) => tx.getConversation(conv.id)?.activeRunId);
    expect(activeRunId).toBeTruthy();

    // Wrong runId does not abort active run
    expect(await runner.abort(conv.id, "wrong-run-id")).toBe(false);

    // Correct runId aborts
    expect(await runner.abort(conv.id, activeRunId!)).toBe(true);
    await runner.waitForIdle(conv.id);

    const sub1 = storage.transaction((tx) => tx.getSubmission(s1.submission.id));
    const sub2 = storage.transaction((tx) => tx.getSubmission(s2.submission.id));
    expect(sub1?.status).toBe("unanswered");
    expect(sub1?.failureReason).toBe("aborted");
    expect(sub2?.status).toBe("unanswered");
    expect(sub2?.failureReason).toBe("aborted");

    const finalConv = storage.transaction((tx) => tx.getConversation(conv.id));
    expect(finalConv?.activeRunId).toBeNull();
    expect(finalConv?.liveState.runFailure?.reason).toBe("aborted");
  });

  it("6. busy conversation steer lands after tool round, followUp lands after final answer, continue only when idle", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    let releaseTool!: () => void;
    const toolGate = new Promise<void>((resolve) => {
      releaseTool = resolve;
    });
    let toolStarted!: () => void;
    const toolStartedPromise = new Promise<void>((resolve) => {
      toolStarted = resolve;
    });

    registry.registerTool({
      name: "slow_check",
      version: 1,
      description: "Slow check",
      inputSchema: z.object({}),
      replay: "safe",
      roles: ["studio"],
      execute: async () => {
        toolStarted();
        await toolGate;
        return { output: "checked" };
      },
    });

    const { model } = createScriptedModel([
      { kind: "tool-calls", calls: [{ id: "tc1", name: "slow_check", input: {} }] },
      { kind: "text", chunks: ["Answer incorporating steer."] },
      { kind: "text", chunks: ["Answer to follow-up."] },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
    });

    const conv = runner.ensureConversation("studio:busy", makeScope("studio", "busy"));
    runner.submit({
      conversationId: conv.id,
      requestId: "req-b1",
      mode: "input",
      payload: { text: "Initial task" },
    });

    await toolStartedPromise;

    // Continue while busy must throw ConversationBusyError
    expect(() =>
      runner.submit({
        conversationId: conv.id,
        requestId: "req-cont-busy",
        mode: "continue",
        payload: {},
      }),
    ).toThrow(ConversationBusyError);

    // Queue a steer AND a followUp while busy
    const steerSub = runner.submit({
      conversationId: conv.id,
      requestId: "req-steer",
      mode: "steer",
      payload: { text: "Also check BONK" },
    });
    const followSub = runner.submit({
      conversationId: conv.id,
      requestId: "req-follow",
      mode: "followUp",
      payload: { text: "Now summarize" },
    });

    expect(steerSub.submission.status).toBe("queued");
    expect(followSub.submission.status).toBe("queued");

    releaseTool();
    await runner.waitForIdle(conv.id);

    const entries = storage
      .transaction((tx) => tx.listEntries(conv.id))
      .filter((e) => e.kind !== "system");
    const sequence = entries.map((e) => {
      const body = JSON.parse(e.contentJson) as { text?: string };
      return `${e.kind}:${body.text ?? ""}`;
    });

    // Expected order: user(Initial) -> assistant(tool) -> tool-result -> user(steer) -> assistant(Answer incorporating steer) -> user(followUp) -> assistant(Answer to follow-up)
    const idxToolResult = sequence.findIndex((s) => s.startsWith("tool-result:"));
    const idxSteer = sequence.findIndex((s) => s === "user:Also check BONK");
    const idxAns1 = sequence.findIndex((s) => s === "assistant:Answer incorporating steer.");
    const idxFollow = sequence.findIndex((s) => s === "user:Now summarize");
    const idxAns2 = sequence.findIndex((s) => s === "assistant:Answer to follow-up.");

    expect(idxToolResult).toBeGreaterThan(-1);
    expect(idxSteer).toBeGreaterThan(idxToolResult);
    expect(idxAns1).toBeGreaterThan(idxSteer);
    expect(idxFollow).toBeGreaterThan(idxAns1);
    expect(idxAns2).toBeGreaterThan(idxFollow);
  });

  it("7. parks tool on signal, wakes on deliverSignal, and invokes cancel() on abort while parked", async () => {
    const Approval = defineSignal({
      name: "gate.approval",
      version: 1,
      schema: z.object({ approved: z.boolean() }),
    });

    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    let cancelledCalls = 0;
    const gatedTool: ToolDef<{ action: string }> = {
      name: "gated_op",
      version: 1,
      description: "Needs approval",
      inputSchema: z.object({ action: z.string() }),
      replay: "safe",
      roles: ["studio"],
      execute: async ({ action }, ctx) => {
        if (!ctx.wake) {
          return {
            kind: "wait",
            signals: [Approval.key("approval-1")],
            until: clock.now() + 60_000,
            checkpoint: { action },
          };
        }
        const sig = ctx.readSignal(Approval, "approval-1");
        if (sig?.kind === "value" && sig.value.approved) {
          return { output: `approved:${action}` };
        }
        return { output: `rejected:${action}`, isError: true };
      },
      cancel: async () => {
        cancelledCalls++;
      },
    };
    registry.registerTool(gatedTool);

    const { model } = createScriptedModel([
      { kind: "tool-calls", calls: [{ id: "tc-gate-1", name: "gated_op", input: { action: "deploy" } }] },
      { kind: "text", chunks: ["Done after approval!"] },
      // Second run: will be aborted while parked
      { kind: "tool-calls", calls: [{ id: "tc-gate-2", name: "gated_op", input: { action: "deploy2" } }] },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
    });

    const conv = runner.ensureConversation("studio:park", makeScope("studio", "park"));
    runner.submit({
      conversationId: conv.id,
      requestId: "req-park-1",
      mode: "input",
      payload: { text: "Run gated op" },
    });

    await runner.waitForSettledOrSleeping(conv.id);
    const parkedTask = storage
      .transaction((tx) => tx.listLiveTasks())
      .find((t) => t.kind === "tool" && t.status === "sleeping");
    expect(parkedTask).toBeDefined();

    // Deliver approval signal
    const delivery = await runner.deliverSignal(parkedTask!.id, Approval, "approval-1", { approved: true });
    expect(delivery).toBe("delivered");
    await runner.waitForIdle(conv.id);

    const toolRes = storage
      .transaction((tx) => tx.listEntries(conv.id))
      .find((e) => e.kind === "tool-result");
    expect(toolRes?.contentJson).toContain("approved:deploy");

    // Second run: abort while parked -> must call tool.cancel()
    runner.submit({
      conversationId: conv.id,
      requestId: "req-park-2",
      mode: "input",
      payload: { text: "Run gated op 2" },
    });
    await runner.waitForSettledOrSleeping(conv.id);
    const activeRunId = storage.transaction((tx) => tx.getConversation(conv.id)?.activeRunId);
    expect(activeRunId).toBeTruthy();

    await runner.abort(conv.id, activeRunId!);
    await runner.waitForIdle(conv.id);
    expect(cancelledCalls).toBe(1);
  });

  it("8. surfaces explicit no_model failure (never silent fallback) and enforces Safety Rule S11 on bootRecover", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => null,
      clock,
    });

    const conv = runner.ensureConversation("mission:m1", makeScope("mission", "m1"));
    const sub = runner.submit({
      conversationId: conv.id,
      requestId: "req-nomodel",
      mode: "input",
      payload: { text: "Hello?" },
    });

    await runner.waitForIdle(conv.id);
    const failedConv = storage.transaction((tx) => tx.getConversation(conv.id));
    expect(failedConv?.liveState.runFailure?.reason).toBe("no_model");
    expect(storage.transaction((tx) => tx.getSubmission(sub.submission.id))?.failureReason).toBe("no_model");

    // Safety Rule S11: pre-restart strategy_ask fails closed on bootRecover()
    const storageS11 = new InMemoryHarnessStorage();
    const { model } = createScriptedModel([{ kind: "text", chunks: ["Should never run"] }]);
    const runnerS11 = new DurableHarnessRunner({
      storage: storageS11,
      registry,
      modelProvider: () => model,
      clock,
    });
    const askConv = runnerS11.ensureConversation("mission:m2", makeScope("mission", "m2"));
    storageS11.transaction((tx) => {
      tx.saveTask({
        id: "ask-run-1",
        conversationId: askConv.id,
        runId: "ask-run-1",
        kind: "run",
        status: "running",
        epoch: 1,
        attempt: 1,
        restarts: 0,
        turnCount: 0,
        abortRequested: false,
        runKind: "strategy_ask",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      const c = tx.getConversation(askConv.id)!;
      c.activeRunId = "ask-run-1";
      c.liveState = {
        run: { runId: "ask-run-1", taskId: "ask-run-1", submissionIds: [], turns: 0, startedAt: clock.now() },
      };
      tx.saveConversation(c);
    });

    await runnerS11.bootRecover();
    await runnerS11.waitForIdle(askConv.id);

    const postBoot = storageS11.transaction((tx) => tx.getConversation(askConv.id));
    expect(postBoot?.activeRunId).toBeNull();
    expect(postBoot?.liveState.runFailure?.reason).toBe("interrupted");
    expect(postBoot?.liveState.runFailure?.detail).toContain("S11");
  });

  it("9. prove-wrong: abort mid-tool signals tool abortSignal and rejects late tool commit", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    let toolStarted!: () => void;
    const startedP = new Promise<void>((r) => {
      toolStarted = r;
    });
    let releaseLateTool!: () => void;
    const lateGate = new Promise<void>((r) => {
      releaseLateTool = r;
    });
    let sawAbortSignal = false;

    registry.registerTool({
      name: "slow_tool",
      version: 1,
      description: "Ignores abort initially and resolves late",
      inputSchema: z.object({}),
      replay: "safe",
      roles: ["studio"],
      execute: async (_args, ctx) => {
        ctx.abortSignal.addEventListener("abort", () => {
          sawAbortSignal = true;
        });
        toolStarted();
        await lateGate;
        return { output: "LATE_SHOULD_NOT_COMMIT" };
      },
    });

    const { model } = createScriptedModel([
      { kind: "tool-calls", calls: [{ id: "tc-late", name: "slow_tool", input: {} }] },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
    });

    const conv = runner.ensureConversation("studio:abort-tool", makeScope("studio", "abort-tool"));
    runner.submit({
      conversationId: conv.id,
      requestId: "req-abort-tool",
      mode: "input",
      payload: { text: "Run slow tool" },
    });

    await startedP;
    const runId = storage.transaction((tx) => tx.getConversation(conv.id)?.activeRunId);
    expect(runId).toBeTruthy();

    await runner.abort(conv.id, runId!);
    expect(sawAbortSignal).toBe(true);

    // Now let the tool resolve late; its commit MUST be rejected by epoch fence
    releaseLateTool();
    await runner.waitForIdle(conv.id);

    const toolResults = storage
      .transaction((tx) => tx.listEntries(conv.id))
      .filter((e) => e.kind === "tool-result");
    expect(toolResults).toHaveLength(0);
    const finalConv = storage.transaction((tx) => tx.getConversation(conv.id));
    expect(finalConv?.liveState.runFailure?.reason).toBe("aborted");
  });

  it("10. prove-wrong: onYield continuation never exceeds maxTurns, continue validates answerability, and errors redact secrets", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    registry.registerHook({
      name: "always-continue",
      roles: ["studio"],
      onYield: () => ({ action: "continue", prompt: "Keep refining" }),
    });

    const { model, callCount } = createScriptedModel([
      { kind: "text", chunks: ["Draft 1"] },
      { kind: "text", chunks: ["Draft 2"] },
      { kind: "text", chunks: ["Draft 3 should not run"] },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      config: { maxTurns: 2 },
    });

    const conv = runner.ensureConversation("studio:yield-bound", makeScope("studio", "yield-bound"));
    runner.submit({
      conversationId: conv.id,
      requestId: "req-yield",
      mode: "input",
      payload: { text: "Refine" },
    });

    await runner.waitForIdle(conv.id);
    // Non-resetting maxTurns=2 stops the onYield loop at 2 turns
    expect(callCount()).toBe(2);

    // Idle conversation with final assistant answer has nothing to continue
    expect(() =>
      runner.submit({
        conversationId: conv.id,
        requestId: "req-cont-empty",
        mode: "continue",
        payload: {},
      }),
    ).toThrow(/nothing to answer/i);

    // Secret redaction in runFailure.detail + continue after failure
    const storage2 = new InMemoryHarnessStorage();
    const { model: errModel } = createScriptedModel([
      { kind: "error", error: new Error("HTTP 401 Authorization: Bearer sk-live-secret-999999 failed") },
      { kind: "text", chunks: ["Recovered via continue"] },
    ]);
    const runner2 = new DurableHarnessRunner({
      storage: storage2,
      registry: new HarnessRegistry(),
      modelProvider: () => errModel,
      clock,
      config: { retryBackoffMs: [] },
    });
    const conv2 = runner2.ensureConversation("studio:redact", makeScope("studio", "redact"));
    runner2.submit({
      conversationId: conv2.id,
      requestId: "req-err",
      mode: "input",
      payload: { text: "Trigger error" },
    });
    await runner2.waitForIdle(conv2.id);

    const failDetail = storage2.transaction((tx) => tx.getConversation(conv2.id)?.liveState.runFailure?.detail ?? "");
    expect(failDetail).not.toContain("sk-live-secret-999999");
    expect(failDetail).toContain("[REDACTED]");

    // Now continue after runFailure succeeds cleanly
    const cont = runner2.submit({
      conversationId: conv2.id,
      requestId: "req-cont-after-fail",
      mode: "continue",
      payload: {},
    });
    await runner2.waitForIdle(conv2.id);
    expect(storage2.transaction((tx) => tx.getSubmission(cont.submission.id))?.status).toBe("done");
  });

  it("11. regression: resets attempt counter on successful turns so a transient error on Turn 4 still retries", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    registry.registerTool({
      name: "noop",
      version: 1,
      description: "No-op tool",
      inputSchema: z.object({ step: z.number() }),
      replay: "safe",
      roles: ["studio"],
      execute: async ({ step }) => ({ output: `step-${step}` }),
    });

    const { model, callCount } = createScriptedModel([
      { kind: "tool-calls", calls: [{ id: "c1", name: "noop", input: { step: 1 } }] },
      { kind: "tool-calls", calls: [{ id: "c2", name: "noop", input: { step: 2 } }] },
      { kind: "tool-calls", calls: [{ id: "c3", name: "noop", input: { step: 3 } }] },
      // Turn 4 hits a transient error -> MUST still retry because attempt reset after Turns 1-3!
      { kind: "error", error: new Error("503 transient on turn 4") },
      { kind: "text", chunks: ["Turn 4 succeeded after retry!"] },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      config: { retryBackoffMs: [500, 1000], maxTurns: 8 },
    });

    const conv = runner.ensureConversation("studio:turn4-retry", makeScope("studio", "turn4-retry"));
    const sub = runner.submit({
      conversationId: conv.id,
      requestId: "req-turn4",
      mode: "input",
      payload: { text: "Run 3 tools then answer" },
    });

    await runner.waitForSettledOrSleeping(conv.id);
    expect(callCount()).toBe(4);
    clock.advance(500);
    await runner.waitForIdle(conv.id);

    expect(callCount()).toBe(5);
    const finalSub = storage.transaction((tx) => tx.getSubmission(sub.submission.id));
    expect(finalSub?.status).toBe("done");
  });

  it("12. regression: retrying identical mode:'input' while busy deduplicates instead of throwing 409", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    let streamStarted!: () => void;
    const startedP = new Promise<void>((r) => {
      streamStarted = r;
    });

    const { model } = createScriptedModel([
      { kind: "hang", partialChunks: ["working..."], onStarted: streamStarted },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
    });

    const conv = runner.ensureConversation("studio:busy-dedup", makeScope("studio", "busy-dedup"));
    const s1 = runner.submit({
      conversationId: conv.id,
      requestId: "req-active",
      mode: "input",
      payload: { text: "Active turn" },
    });
    await startedP;

    // Submit mode: "input" while busy, then retry the exact same request
    const q1 = runner.submit({
      conversationId: conv.id,
      requestId: "req-queued-input",
      mode: "input",
      payload: { text: "Queued while busy" },
    });
    expect(q1.submission.status).toBe("queued");
    expect(q1.deduplicated).toBe(false);

    const q2 = runner.submit({
      conversationId: conv.id,
      requestId: "req-queued-input",
      mode: "input",
      payload: { text: "Queued while busy" },
    });
    expect(q2.deduplicated).toBe(true);
    expect(q2.submission.id).toBe(q1.submission.id);

    // Clean up active hanging run
    await runner.abort(conv.id, s1.runId!);
    await runner.waitForIdle(conv.id);
  });

  it("13. synthesizes missing tool-result after mid-tool-round abort followed by continue", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    let toolStarted!: () => void;
    const toolStartedP = new Promise<void>((r) => {
      toolStarted = r;
    });

    registry.registerTool({
      name: "slow_lookup",
      version: 1,
      description: "Slow lookup that waits until aborted",
      inputSchema: z.object({ symbol: z.string() }),
      replay: "safe",
      roles: ["studio"],
      execute: async (_args, ctx) => {
        toolStarted();
        await new Promise<void>((resolve) => {
          if (ctx.abortSignal.aborted) {
            resolve();
            return;
          }
          ctx.abortSignal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { output: "never-committed" };
      },
    });

    const capturedPrompts: Array<unknown[]> = [];
    let callIdx = 0;
    const usage = {
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 5, text: 5, reasoning: 0 },
    };

    const model = new MockLanguageModelV4({
      doStream: async (options) => {
        capturedPrompts.push(options.prompt as unknown[]);
        callIdx += 1;
        if (callIdx === 1) {
          return {
            stream: convertArrayToReadableStream([
              { type: "text-start", id: "t1" },
              { type: "text-delta", id: "t1", delta: "Looking up SOL..." },
              { type: "text-end", id: "t1" },
              {
                type: "tool-call",
                toolCallId: "orphan-call-1",
                toolName: "slow_lookup",
                input: JSON.stringify({ symbol: "SOL" }),
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage,
              },
            ] as never),
          };
        }
        return {
          stream: convertArrayToReadableStream([
            { type: "text-start", id: "t2" },
            { type: "text-delta", id: "t2", delta: "Continued cleanly after abort." },
            { type: "text-end", id: "t2" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage,
            },
          ] as never),
        };
      },
    });

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
    });

    const conv = runner.ensureConversation("studio:dangling-tc", makeScope("studio", "dangling-tc"));
    const s1 = runner.submit({
      conversationId: conv.id,
      requestId: "req-orphan-1",
      mode: "input",
      payload: { text: "Check SOL" },
    });

    await toolStartedP;
    await runner.abort(conv.id, s1.runId!);
    await runner.waitForIdle(conv.id);

    // Continue after abort: assistant entry has orphan-call-1 with NO committed tool-result
    const s2 = runner.submit({
      conversationId: conv.id,
      requestId: "req-orphan-continue",
      mode: "continue",
      payload: {},
    });
    await runner.waitForIdle(conv.id);

    expect(callIdx).toBe(2);
    expect(storage.transaction((tx) => tx.getSubmission(s2.submission.id))?.status).toBe("done");

    const secondPrompt = capturedPrompts[1] as Array<{
      role: string;
      content: unknown;
    }>;
    const nonSystem = secondPrompt.filter((m) => m.role !== "system");
    const assistantIdx = nonSystem.findIndex((m) => m.role === "assistant");
    expect(assistantIdx).toBeGreaterThanOrEqual(0);

    const nextMsg = nonSystem[assistantIdx + 1];
    expect(nextMsg).toBeDefined();
    expect(nextMsg!.role).toBe("tool");
    const toolParts = nextMsg!.content as Array<{
      type: string;
      toolCallId: string;
      toolName: string;
      output: { type: string; value: string };
    }>;
    expect(toolParts).toHaveLength(1);
    expect(toolParts[0]!.type).toBe("tool-result");
    expect(toolParts[0]!.toolCallId).toBe("orphan-call-1");
    expect(toolParts[0]!.toolName).toBe("slow_lookup");
    expect(toolParts[0]!.output).toEqual({
      type: "error-text",
      value: "Tool result unavailable: history ends before this call completed.",
    });
  });

  it("14. auto-compacts over maxContextTokens with summary H first, no split tool pairs, and fresh system baseline", async () => {
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const registry = new HarnessRegistry();

    registry.registerSection({
      key: "role",
      roles: ["studio"],
      render: () => "You are Studio.",
    });
    registry.registerTool({
      name: "fetch_quote",
      version: 1,
      description: "Fetch token quote",
      inputSchema: z.object({ symbol: z.string() }),
      replay: "safe",
      roles: ["studio"],
      execute: async ({ symbol }) => ({
        output: `quote:${symbol}:150 ` + "q".repeat(160),
      }),
    });

    const capturedPrompts: Array<Array<{ role: string; content: unknown }>> = [];
    const summarizeCalls: Array<number[]> = [];
    let callIdx = 0;
    const usage = {
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 5, text: 5, reasoning: 0 },
    };

    const model = new MockLanguageModelV4({
      doStream: async (options) => {
        capturedPrompts.push(options.prompt as Array<{ role: string; content: unknown }>);
        callIdx += 1;
        if (callIdx === 1) {
          return {
            stream: convertArrayToReadableStream([
              { type: "text-start", id: "t1" },
              { type: "text-delta", id: "t1", delta: "First reply " + "a".repeat(200) },
              { type: "text-end", id: "t1" },
              { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
            ] as never),
          };
        }
        if (callIdx === 2) {
          return {
            stream: convertArrayToReadableStream([
              { type: "text-start", id: "t2" },
              { type: "text-delta", id: "t2", delta: "Fetching quote..." },
              { type: "text-end", id: "t2" },
              {
                type: "tool-call",
                toolCallId: "tc-quote-1",
                toolName: "fetch_quote",
                input: JSON.stringify({ symbol: "SOL" }),
              },
              { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage },
            ] as never),
          };
        }
        if (callIdx === 3) {
          return {
            stream: convertArrayToReadableStream([
              { type: "text-start", id: "t3" },
              { type: "text-delta", id: "t3", delta: "SOL quote is 150." },
              { type: "text-end", id: "t3" },
              { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
            ] as never),
          };
        }
        return {
          stream: convertArrayToReadableStream([
            { type: "text-start", id: "t4" },
            { type: "text-delta", id: "t4", delta: "Post-compaction answer." },
            { type: "text-end", id: "t4" },
            { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
          ] as never),
        };
      },
    });

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      config: {
        compaction: {
          maxContextTokens: 120,
          keepRecentTokens: 60,
          summarize: async (entries) => {
            summarizeCalls.push(entries.map((e) => e.id));
            return "Earlier discussion about SOL and quote.";
          },
        },
      },
    });

    const conv = runner.ensureConversation("studio:compact-auto", makeScope("studio", "compact-auto"));

    // Turn 1: large user + assistant message
    runner.submit({
      conversationId: conv.id,
      requestId: "req-c1",
      mode: "input",
      payload: { text: "OLD_TURN_MARKER " + "u".repeat(200) },
    });
    await runner.waitForIdle(conv.id);

    // Turn 2: tool-call + tool-result + final assistant reply -> pushes context over 120 tokens
    runner.submit({
      conversationId: conv.id,
      requestId: "req-c2",
      mode: "input",
      payload: { text: "Fetch SOL quote now" },
    });
    await runner.waitForIdle(conv.id);

    // Turn 3: triggers auto-compaction before generation
    runner.submit({
      conversationId: conv.id,
      requestId: "req-c3",
      mode: "input",
      payload: { text: "Summarize next steps" },
    });
    await runner.waitForIdle(conv.id);

    expect(summarizeCalls.length).toBeGreaterThanOrEqual(1);

    const allEntries = storage.transaction((tx) => tx.listEntries(conv.id));
    const compactionEntries = allEntries.filter((e) => e.kind === "compaction");
    expect(compactionEntries.length).toBeGreaterThanOrEqual(1);
    const latestCompaction = compactionEntries.at(-1)!;
    const firstKeptEntryId = latestCompaction.headEntryId!;

    // Conversation head pointer updated to firstKeptEntryId
    const finalConv = storage.transaction((tx) => tx.getConversation(conv.id));
    expect(finalConv?.contextHeadEntryId).toBe(firstKeptEntryId);

    // Fresh baseline system entry emitted AFTER compaction entry
    const postCompactionSystems = allEntries.filter(
      (e) => e.kind === "system" && e.id > latestCompaction.id,
    );
    expect(postCompactionSystems.length).toBeGreaterThanOrEqual(1);
    const baselineParsed = JSON.parse(postCompactionSystems[0]!.contentJson) as {
      sections?: Record<string, string>;
    };
    expect(baselineParsed.sections?.role).toContain("You are Studio.");

    // Inspect the last model prompt (post-compaction):
    const lastPrompt = capturedPrompts.at(-1)!;
    const nonSystemMessages = lastPrompt.filter((m) => m.role !== "system");
    expect(nonSystemMessages.length).toBeGreaterThan(1);

    // 1. [Conversation summary] MUST appear FIRST (index 0), NEVER at the tail!
    const firstMsgText = JSON.stringify(nonSystemMessages[0]!.content);
    expect(nonSystemMessages[0]!.role).toBe("user");
    expect(firstMsgText).toContain("[Conversation summary]");
    expect(firstMsgText).toContain("Earlier discussion about SOL and quote.");

    const tailMsgText = JSON.stringify(nonSystemMessages.at(-1)!.content);
    expect(tailMsgText).not.toContain("[Conversation summary]");

    // 2. Entries before firstKeptEntryId are omitted from model messages
    const fullPromptJson = JSON.stringify(nonSystemMessages);
    expect(fullPromptJson).not.toContain("OLD_TURN_MARKER");

    // 3. Tool-call / tool-result pairs are NEVER split: every tool message must follow an assistant with matching tool-call
    for (let i = 0; i < nonSystemMessages.length; i++) {
      const msg = nonSystemMessages[i]!;
      if (msg.role === "tool") {
        expect(i).toBeGreaterThan(0);
        const prev = nonSystemMessages[i - 1]!;
        expect(prev.role).toBe("assistant");
      }
    }
  });
});
