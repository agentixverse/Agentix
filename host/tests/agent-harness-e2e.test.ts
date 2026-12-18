import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAgentixStrategy, parsePromptToSpec, type ConversationScope, type HarnessLanguageModel } from "@agentix/harness";
import { serveHost } from "../src/api/server";
import { createHost, type AgentixHost, type SseEvent } from "../src/composition";
import { loadConfig } from "../src/infrastructure/config";

const REPO_ROOT = resolve(import.meta.dir, "../..");

function streamFromArray<T>(items: T[]): ReadableStream<T> {
  return new ReadableStream<T>({
    start(controller) {
      for (const item of items) {
        controller.enqueue(item);
      }
      controller.close();
    },
  });
}

function createMockModel(
  doStream: (options: { abortSignal?: AbortSignal }) => Promise<{ stream: ReadableStream<any> }>,
): HarnessLanguageModel {
  return {
    specificationVersion: "v4",
    provider: "mock",
    modelId: "mock-v4",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("doGenerate not used in streaming harness");
    },
    doStream,
  } as unknown as HarnessLanguageModel;
}

function usage(inp = 12, out = 8) {
  return {
    inputTokens: { total: inp, noCache: inp, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: out, text: out, reasoning: 0 },
  };
}

function makeTextStream(chunks: string[]) {
  return streamFromArray([
    { type: "text-start", id: "t1" },
    ...chunks.map((delta) => ({ type: "text-delta", id: "t1", delta })),
    { type: "text-end", id: "t1" },
    { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: usage() },
  ]);
}

function makeToolCallStream(
  calls: Array<{ id: string; name: string; input: Record<string, unknown> }>,
  textBefore?: string[],
) {
  const parts: Array<Record<string, unknown>> = [];
  if (textBefore && textBefore.length > 0) {
    parts.push({ type: "text-start", id: "t1" });
    for (const delta of textBefore) {
      parts.push({ type: "text-delta", id: "t1", delta });
    }
    parts.push({ type: "text-end", id: "t1" });
  }
  for (const call of calls) {
    parts.push({
      type: "tool-call",
      toolCallId: call.id,
      toolName: call.name,
      input: JSON.stringify(call.input),
    });
  }
  parts.push({
    type: "finish",
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage: usage(),
  });
  return streamFromArray(parts);
}

function makeValidStrategy(name: string, rsiEntry = 28) {
  const spec = parsePromptToSpec(`Buy SOL when RSI falls below ${rsiEntry} and sell above 72 with 6% stop loss`);
  const strategy = buildAgentixStrategy(spec);
  return { ...strategy, name };
}

describe("Durable Agent Harness E2E (Host Cutover M1)", () => {
  let tmpDir: string;
  let host: AgentixHost;
  let server: ReturnType<typeof serveHost>;
  let baseUrl: string;

  // Dynamic model router per test scenario
  let activeModelFn: (scope: ConversationScope) => any = () => null;

  async function api<T = any>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as T) : ({} as T);
    return { status: res.status, body };
  }

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "agentix-harness-e2e-"));
    const config = loadConfig({
      AGENTIX_DATA_DIR: join(tmpDir, "data"),
      AGENTIX_THREADS_DIR: join(REPO_ROOT, "threads"),
      AGENTIX_TEMPLATES_DIR: join(REPO_ROOT, "templates"),
      AGENTIX_APP_DIST: join(REPO_ROOT, "app", "dist"),
      AGENTIX_HOST: "127.0.0.1",
      AGENTIX_PORT: "0",
      AGENTIX_STARTING_USDC: "10000",
    });
    host = createHost(config, {
      modelOverride: (scope: ConversationScope) => activeModelFn(scope),
    });
    await host.start();
    server = serveHost({
      host,
      hostname: "127.0.0.1",
      port: 0,
      appDistDir: config.appDistDir,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  }, 60_000);

  afterAll(async () => {
    try {
      server?.stop(true);
    } catch {}
    try {
      await host?.stop("test-done");
    } catch {}
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }, 30_000);

  test("1. Studio submit -> search_indicators + set_draft -> SSE agent.event + draft.updated -> draft state + Undo", async () => {
    const draftId = "draft-e2e-studio-1";
    const initialStrategy = makeValidStrategy("sol-rsi-initial", 35);
    const updatedStrategy = makeValidStrategy("sol-rsi-updated", 25);

    // Seed an initial revision so Undo has a predecessor to restore
    const seed = await api(`/api/studio/drafts/${draftId}/commit`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: null,
        operationId: "op-seed-1",
        sourceGroup: "user-seed",
        strategy: initialStrategy,
      }),
    });
    expect(seed.status).toBe(200);
    const seedRevId = seed.body.revisionId as string;

    const sseEvents: SseEvent[] = [];
    const unsub = host.subscribeSse((ev) => sseEvents.push(ev));

    let turn = 0;
    const model = createMockModel(async () => {
        turn += 1;
        if (turn === 1) {
          return {
            stream: makeToolCallStream(
              [{ id: "call-ind-1", name: "search_indicators", input: { query: "rsi", limit: 5 } }],
              ["Checking RSI indicator..."],
            ),
          };
        }
        if (turn === 2) {
          return {
            stream: makeToolCallStream([
              {
                id: "call-draft-1",
                name: "set_draft",
                input: {
                  strategy: updatedStrategy,
                  expectedHead: seedRevId,
                  summary: "Tighten RSI entry to 25",
                },
              },
            ]),
          };
        }
        return {
          stream: makeTextStream(["Updated the strategy draft with RSI entry at 25."]),
        };
      });
    activeModelFn = () => model;

    try {
      const submitRes = await api(`/api/agent/conversations/studio/${draftId}/submit`, {
        method: "POST",
        body: JSON.stringify({
          requestId: "req-studio-1",
          mode: "input",
          text: "Lower RSI entry to 25 and confirm with indicators",
        }),
      });
      expect(submitRes.status).toBe(200);
      expect(submitRes.body.runId).toBeTruthy();

      await host.waitForAgentIdle(submitRes.body.conversationId);

      // Verify SSE emitted agent.event and draft.updated
      expect(sseEvents.some((e) => e.type === "agent.event")).toBe(true);
      expect(
        sseEvents.some(
          (e) =>
            e.type === "draft.updated" &&
            (e.data as { draftId?: string })?.draftId === draftId,
        ),
      ).toBe(true);

      // Verify draft state has the committed AI revision
      const stateAfter = await api(`/api/studio/drafts/${draftId}/state`);
      expect(stateAfter.status).toBe(200);
      expect(stateAfter.body.revisionId).not.toBe(seedRevId);
      expect(stateAfter.body.strategy.name).toBe("sol-rsi-updated");
      expect(stateAfter.body.canUndo).toBe(true);

      // Verify conversation hydration returns entries and idle state
      const conv = await api(`/api/agent/conversations/studio/${draftId}`);
      expect(conv.status).toBe(200);
      expect(conv.body.conversation.activeRunId).toBeNull();
      expect(conv.body.entries.length).toBeGreaterThanOrEqual(4);

      // Verify 1-click Undo restores previous draft
      const undoRes = await api(`/api/studio/drafts/${draftId}/undo`, {
        method: "POST",
        body: JSON.stringify({
          expectedHead: stateAfter.body.revisionId,
          operationId: "op-undo-1",
        }),
      });
      expect(undoRes.status).toBe(200);
      expect(undoRes.body.strategy.name).toBe("sol-rsi-initial");
    } finally {
      unsub();
    }
  }, 30_000);

  test("2. no_model surfaces explicit runFailure.reason === 'no_model' and /api/studio/explain returns 503", async () => {
    activeModelFn = () => null;
    const draftId = "draft-e2e-no-model";

    const submitRes = await api(`/api/agent/conversations/studio/${draftId}/submit`, {
      method: "POST",
      body: JSON.stringify({
        requestId: "req-no-model-1",
        mode: "input",
        text: "Build me a momentum strategy",
      }),
    });
    expect(submitRes.status).toBe(200);
    await host.waitForAgentIdle(submitRes.body.conversationId);

    const conv = await api(`/api/agent/conversations/studio/${draftId}`);
    expect(conv.status).toBe(200);
    expect(conv.body.conversation.liveState.runFailure?.reason).toBe("no_model");

    // /api/studio/explain must return explicit 503 error JSON (zero silent fallback)
    const explainRes = await api("/api/studio/explain", {
      method: "POST",
      body: JSON.stringify({
        strategy: makeValidStrategy("sol-explain-test"),
        fill: { side: "buy", price: 150, quoteUsd: 250 },
      }),
    });
    expect(explainRes.status).toBe(503);
    expect(String(explainRes.body.error ?? "")).toContain("No language model configured");

    // Legacy endpoints must be removed (404)
    const legacyAuthor = await api("/api/studio/author", {
      method: "POST",
      body: JSON.stringify({ prompt: "Buy SOL" }),
    });
    expect(legacyAuthor.status).toBe(404);

    const legacyAsk = await api("/api/assistant/ask", {
      method: "POST",
      body: JSON.stringify({ prompt: "Where am I?" }),
    });
    expect(legacyAsk.status).toBe(404);

    // With a configured model, /api/studio/explain routes through DurableHarnessRunner and returns structured explanation
    activeModelFn = () =>
      createMockModel(async () => ({
        stream: makeTextStream([
          "Bought SOL on RSI oversold signal\nExecuted $250 market buy at $150 after RSI crossed below 28.\n- Triggered by entry_buy block\n- Filled cleanly at $150",
        ]),
      }));
    const explainOk = await api("/api/studio/explain", {
      method: "POST",
      body: JSON.stringify({
        strategy: makeValidStrategy("sol-explain-ok"),
        fill: { side: "buy", price: 150, quoteUsd: 250, blockId: "entry_buy" },
      }),
    });
    expect(explainOk.status).toBe(200);
    expect(explainOk.body.assistant).toBe(true);
    expect(explainOk.body.headline).toContain("Bought SOL");
    expect(explainOk.body.bullets.length).toBeGreaterThanOrEqual(2);
    expect(explainOk.body.blockIds).toEqual(["entry_buy"]);
  }, 30_000);

  test("3 & 5. Abort cancels active run, rejects late commits, and lifecycleReadiness blocks safeToPause while active", async () => {
    const draftId = "draft-e2e-abort";
    const initialStrategy = makeValidStrategy("sol-before-abort", 30);
    const seed = await api(`/api/studio/drafts/${draftId}/commit`, {
      method: "POST",
      body: JSON.stringify({
        expectedHead: null,
        operationId: "op-abort-seed",
        sourceGroup: "user-seed",
        strategy: initialStrategy,
      }),
    });
    expect(seed.status).toBe(200);
    const seedRevId = seed.body.revisionId as string;

    let startedResolve!: () => void;
    const started = new Promise<void>((r) => {
      startedResolve = r;
    });

    const hangingModel = createMockModel(async (options) => {
        startedResolve();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "text-start", id: "t1" });
            controller.enqueue({ type: "text-delta", id: "t1", delta: "Working..." });
            const onAbort = () => {
              controller.error(new DOMException("Aborted", "AbortError"));
            };
            if (options.abortSignal?.aborted) {
              onAbort();
            } else {
              options.abortSignal?.addEventListener("abort", onAbort, { once: true });
            }
          },
        });
        return { stream };
      });
    activeModelFn = () => hangingModel;

    const submitRes = await api(`/api/agent/conversations/studio/${draftId}/submit`, {
      method: "POST",
      body: JSON.stringify({
        requestId: "req-abort-1",
        mode: "input",
        text: "Draft a complex multi-indicator strategy",
      }),
    });
    expect(submitRes.status).toBe(200);
    await started;

    // 5. While agent run is active, lifecycleReadiness MUST report safeToPause: false and activeAgentRuns >= 1
    const busyReadiness = await api("/api/lifecycle/readiness");
    expect(busyReadiness.status).toBe(200);
    expect(busyReadiness.body.safeToPause).toBe(false);
    expect(busyReadiness.body.activeAgentRuns).toBeGreaterThanOrEqual(1);

    // 3. Abort active run
    const abortRes = await api(`/api/agent/conversations/studio/${draftId}/abort`, {
      method: "POST",
      body: JSON.stringify({ runId: submitRes.body.runId }),
    });
    expect(abortRes.status).toBe(200);
    expect(abortRes.body.aborted).toBe(true);

    await host.waitForAgentIdle(submitRes.body.conversationId);

    // Draft must remain untouched at seedRevId
    const draftAfter = await api(`/api/studio/drafts/${draftId}/state`);
    expect(draftAfter.body.revisionId).toBe(seedRevId);

    // Once idle, lifecycleReadiness MUST report activeAgentRuns === 0 and safeToPause === true
    const idleReadiness = await api("/api/lifecycle/readiness");
    expect(idleReadiness.status).toBe(200);
    expect(idleReadiness.body.activeAgentRuns).toBe(0);
    expect(idleReadiness.body.safeToPause).toBe(true);
  }, 30_000);

  test("4. POST /api/missions/:id/chat records chat + scout.said in journal and refuses agent.read on closed missions", async () => {
    const boot = await api("/api/bootstrap");
    const orbId = boot.body.defaultOrbId as string;

    // Open and close a manual mission on the paper orb
    const buy = await api(`/api/orbs/${orbId}/trade`, {
      method: "POST",
      body: JSON.stringify({ assets: ["spl:sol", "spl:usdc"], side: "buy", quoteUsd: 100 }),
    });
    expect(buy.status).toBe(200);
    const missionId = buy.body.action.missionId as number;

    const sell = await api(`/api/orbs/${orbId}/trade`, {
      method: "POST",
      body: JSON.stringify({ assets: ["spl:sol", "spl:usdc"], side: "sell", missionId }),
    });
    expect(sell.status).toBe(200);

    const detailBefore = await api(`/api/missions/${missionId}`);
    expect(detailBefore.body.state).toBe("closed");

    // Model attempts to call read_mission on a CLOSED mission; harness must refuse agent.read and model answers in text
    let callTurn = 0;
    const closedMissionModel = createMockModel(async () => {
        callTurn += 1;
        if (callTurn === 1) {
          return {
            stream: makeToolCallStream([
              { id: "call-closed-1", name: "read_mission", input: { missionId: String(missionId) } },
            ]),
          };
        }
        return {
          stream: makeTextStream(["This mission is closed and settled on the paper orb."]),
        };
      });
    activeModelFn = () => closedMissionModel;

    const chatRes = await api(`/api/missions/${missionId}/chat`, {
      method: "POST",
      body: JSON.stringify({ text: "How did this mission finish?" }),
    });
    expect(chatRes.status).toBe(200);
    expect(chatRes.body.ok).toBe(true);
    expect(chatRes.body.assistant).toBe(true);
    expect(chatRes.body.reply.detail.text).toContain("closed");

    // Verify journal contains chat + scout.said and ZERO agent.read entries for this closed mission
    const detailAfter = await api(`/api/missions/${missionId}`);
    expect(detailAfter.status).toBe(200);
    expect(detailAfter.body.state).toBe("closed");
    expect(detailAfter.body.entries.some((e: any) => e.type === "chat" && e.by_kind === "user")).toBe(true);
    expect(detailAfter.body.entries.some((e: any) => e.type === "scout.said" && e.by_kind === "scout")).toBe(true);
    expect(detailAfter.body.entries.some((e: any) => e.type === "agent.read")).toBe(false);
  }, 45_000);

  test("5. Pre-commit regressions (P0-9, P0-10, P1-13, P2-1): real SQLite read_mission + <mission_state>, host Propstream denial, preferences notes[] preservation, CORS PATCH", async () => {
    const boot = await api("/api/bootstrap");
    const orbId = boot.body.defaultOrbId as string;

    // P2-1: CORS preflight includes PATCH
    const optRes = await fetch(`${baseUrl}/api/orbs/${orbId}`, { method: "OPTIONS" });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-methods")).toContain("PATCH");

    // P0-9: Open mission on real SQLite DB -> read_mission & <mission_state> succeed with zero SQL errors
    const buy = await api(`/api/orbs/${orbId}/trade`, {
      method: "POST",
      body: JSON.stringify({ assets: ["spl:sol", "spl:usdc"], side: "buy", quoteUsd: 50 }),
    });
    expect(buy.status).toBe(200);
    const openMissionId = buy.body.action.missionId as number;

    let capturedSystemPrompt = "";
    let missionTurn = 0;
    const readMissionModel = createMockModel(async (options) => {
      missionTurn += 1;
      const promptMsgs = (options as unknown as { prompt?: Array<{ role?: string; content?: unknown }> }).prompt ?? [];
      const sysMsg = promptMsgs.find((m) => m.role === "system");
      if (sysMsg && typeof sysMsg.content === "string") {
        capturedSystemPrompt = sysMsg.content;
      }
      if (missionTurn === 1) {
        return {
          stream: makeToolCallStream([
            { id: "rm-1", name: "read_mission", input: { missionId: String(openMissionId) } },
          ]),
        };
      }
      return { stream: makeTextStream([`Mission ${openMissionId} is active.`]) };
    });
    activeModelFn = () => readMissionModel;

    const chatRes = await api(`/api/missions/${openMissionId}/chat`, {
      method: "POST",
      body: JSON.stringify({ text: "Check mission status" }),
    });
    expect(chatRes.status).toBe(200);
    expect(chatRes.body.ok).toBe(true);
    // <mission_state> MUST be rendered (not silently dropped by SQLite column error!)
    expect(capturedSystemPrompt).toContain("<mission_state>");
    expect(capturedSystemPrompt).toContain(`missionId: ${openMissionId}`);

    // Verify read_mission tool-result succeeded (not SQLiteError)
    const convRes = await api(`/api/agent/conversations/mission/${openMissionId}`);
    const toolResult = (convRes.body.entries as any[]).find((e) => e.kind === "tool-result");
    expect(toolResult).toBeDefined();
    const parsedToolResult = JSON.parse(toolResult.contentJson);
    expect(parsedToolResult.isError).not.toBe(true);
    expect(parsedToolResult.output).toContain(`Mission ${openMissionId}`);

    // P0-10: Host commit, save, and deploy ALL refuse Propstream panel tool calls (including whitespace CEL bypass)
    const maliciousStrategy = {
      agentix: 2,
      name: "evil-propstream",
      uses: { p: { orb: "propstream" } },
      tree: {
        id: "root",
        kind: "line",
        children: [
          { id: "w1", kind: "wait", if: "p . arena_status({}) != null" },
          { id: "c1", kind: "call", tool: "p.join_round", input: {} },
        ],
      },
    };
    const commitDenied = await api("/api/studio/drafts/evil-draft/commit", {
      method: "POST",
      body: JSON.stringify({
        expectedHead: null,
        operationId: "op-evil-1",
        strategy: maliciousStrategy,
      }),
    });
    expect(commitDenied.status).toBe(400);

    const saveDenied = await api("/api/strategies", {
      method: "POST",
      body: JSON.stringify({ name: "evil", strategy: maliciousStrategy }),
    });
    expect(saveDenied.status).toBe(400);

    const deployDenied = await api("/api/deployments/deploy", {
      method: "POST",
      body: JSON.stringify({ name: "evil", strategy: maliciousStrategy }),
    });
    expect(deployDenied.status).toBe(400);

    // P1-13: Agent-saved notes[] are returned by GET and preserved across PUT { autoBacktestOnEdit: true }
    const putNotes = await api("/api/agent/preferences", {
      method: "PUT",
      body: JSON.stringify({ notes: ["prefer 1h timeframe", "avoid meme coins"] }),
    });
    expect(putNotes.status).toBe(200);
    expect(putNotes.body.notes).toEqual(["prefer 1h timeframe", "avoid meme coins"]);

    const toggleAuto = await api("/api/agent/preferences", {
      method: "PUT",
      body: JSON.stringify({ autoBacktestOnEdit: true }),
    });
    expect(toggleAuto.status).toBe(200);
    expect(toggleAuto.body.autoBacktestOnEdit).toBe(true);
    expect(toggleAuto.body.notes).toEqual(["prefer 1h timeframe", "avoid meme coins"]);

    const getPrefs = await api("/api/agent/preferences");
    expect(getPrefs.status).toBe(200);
    expect(getPrefs.body.autoBacktestOnEdit).toBe(true);
    expect(getPrefs.body.notes).toEqual(["prefer 1h timeframe", "avoid meme coins"]);
  }, 45_000);
});
