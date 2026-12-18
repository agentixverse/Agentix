import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import type { LanguageModel } from "ai";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import {
  DurableHarnessRunner,
  type AgentRole,
  type ConversationScope,
  type JournalBridgePort,
} from "../../src/durable";
import {
  DENIED_THREAD_TOOLS,
  createAgentixHarnessRegistry,
  createIndicatorIndex,
  filterAllowedThreadTools,
  inspectStrategyForDeniedTools,
  type AgentixDomainPorts,
  type CommitDraftInput,
  type CommitDraftResult,
  type DraftState,
  type DraftValidationResult,
  type ThreadManifest,
  type UserPreferences,
} from "../../src/agentix-tools";
import {
  EventCollector,
  FakeClock,
  InMemoryHarnessStorage,
  createScriptedModel,
  makeScope,
} from "../durable/test-helpers";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");

const REAL_INDICATORS_MANIFEST = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "threads/indicators/agx.json"), "utf8"),
) as ThreadManifest;

const REAL_PROPSTREAM_MANIFEST = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "threads/propstream/agx.json"), "utf8"),
) as ThreadManifest;

const REAL_COINGECKO_MANIFEST = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "threads/coingecko/agx.json"), "utf8"),
) as ThreadManifest;

const REAL_BONK_TEMPLATE = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "templates/bonk-rsi-reversion.json"), "utf8"),
) as Record<string, unknown>;

interface MockPortsState {
  draftHead: string | null;
  draftStrategy: Record<string, unknown> | null;
  draftCommits: CommitDraftInput[];
  backtestCalls: number;
  sweepCalls: number;
  preferences: UserPreferences;
  missionClosed: boolean;
  validateResult: DraftValidationResult;
}

function createMockPorts(overrides?: Partial<MockPortsState>): {
  ports: AgentixDomainPorts;
  state: MockPortsState;
} {
  const state: MockPortsState = {
    draftHead: overrides?.draftHead ?? null,
    draftStrategy: overrides?.draftStrategy ?? null,
    draftCommits: [],
    backtestCalls: 0,
    sweepCalls: 0,
    preferences: overrides?.preferences ?? {
      autoBacktestOnEdit: false,
      notes: [],
      version: 1,
    },
    missionClosed: overrides?.missionClosed ?? false,
    validateResult: overrides?.validateResult ?? {
      ok: true,
      errors: [],
      warnings: [],
      protection: "venue_stop",
    },
  };

  let revSeq = 0;

  const ports: AgentixDomainPorts = {
    inspectWorkspace(scope) {
      return {
        sectorId: scope.sectorId,
        sectorName: "Mainnet Paper",
        orbs: [
          {
            id: "orb-cg-1",
            thread: "coingecko",
            label: "CoinGecko Paper",
            connected: true,
            simulated: true,
            modes: ["spot"],
            intervals: ["5m", "15m", "1h", "4h", "1d"],
          },
        ],
        deployments: [
          {
            id: "dep-1",
            name: "bonk-rsi-reversion",
            status: "live",
            orbId: "orb-cg-1",
            activeMissions: 1,
          },
        ],
        threads: [
          { name: "coingecko", version: "1.0.3", trusted: true, installed: true },
          { name: "indicators", version: "1.0.0", trusted: true, installed: true },
          { name: "propstream", version: "0.1.0", trusted: true, installed: true },
        ],
      };
    },
    listThreadManifests() {
      return [REAL_COINGECKO_MANIFEST, REAL_INDICATORS_MANIFEST, REAL_PROPSTREAM_MANIFEST];
    },
    getIndicatorManifest() {
      return REAL_INDICATORS_MANIFEST;
    },
    resolveMarket(_scope, args) {
      return {
        ok: true,
        symbol: args.query.toUpperCase(),
        display: `${args.query.toUpperCase()}/USDC`,
        pair: [`spl:${args.query.toLowerCase()}`, "spl:usdc"],
        orb: args.orb ?? "coingecko",
        dex: "raydium",
        poolAddress: "pool-123",
        source: "geckoterminal",
        priceUsd: 0.000025,
        reserveUsd: 1_500_000,
        volume24hUsd: 800_000,
        asOf: 1_700_000_000_000,
      };
    },
    readDraft(): DraftState {
      return {
        revisionId: state.draftHead,
        strategy: state.draftStrategy ? structuredClone(state.draftStrategy) : null,
        strategyJson: state.draftStrategy ? JSON.stringify(state.draftStrategy, null, 2) : null,
        validation: state.draftStrategy ? state.validateResult : null,
      };
    },
    validateDraft() {
      return state.validateResult;
    },
    commitDraft(input): CommitDraftResult {
      if (input.expectedHead !== state.draftHead) {
        return {
          ok: false,
          conflict: true,
          currentHead: state.draftHead,
          message: `Draft head mismatch: expected ${String(input.expectedHead)}, current is ${String(state.draftHead)}`,
        };
      }
      revSeq += 1;
      const nextId = `rev-${revSeq}`;
      state.draftHead = nextId;
      state.draftStrategy = structuredClone(input.strategy);
      state.draftCommits.push(structuredClone(input));
      return {
        ok: true,
        revisionId: nextId,
        parentId: input.expectedHead,
        createdAt: 1_700_000_000_000 + revSeq * 1000,
      };
    },
    runBacktest() {
      state.backtestCalls += 1;
      return {
        ok: true,
        reportId: "rep-1",
        status: "complete",
        returnPct: 12.4,
        maxDrawdownPct: 4.1,
        trades: 8,
        winRatePct: 62.5,
      };
    },
    runSweep(_scope, _convId, req) {
      state.sweepCalls += 1;
      return {
        ok: true,
        inputName: req.inputName,
        reportId: "sweep-1",
        candidates: req.values.map((v) => ({
          requested: v,
          effective: v,
          status: "ok",
          returnPct: 10 + v * 0.1,
          trades: 5,
        })),
      };
    },
    queryJournal(_scope, req) {
      return {
        entries: [
          {
            seq: 10,
            type: "trade.fill",
            at: 1_700_000_000_000,
            missionId: req.missionId ?? "mission-1",
            summary: "Bought 1000 BONK at 0.000025",
          },
        ],
        nextCursor: 11,
        truncated: false,
        missionClosed: state.missionClosed,
      };
    },
    readMission(_scope, missionId) {
      return {
        id: missionId ?? "mission-1",
        status: state.missionClosed ? "closed" : "open",
        closed: state.missionClosed,
        strategyName: "bonk-rsi-reversion",
        orbId: "orb-cg-1",
        openedAt: 1_700_000_000_000,
        closedAt: state.missionClosed ? 1_700_003_600_000 : undefined,
        pnlUsd: 14.5,
        entryCount: 4,
        summary: state.missionClosed
          ? "Closed on RSI recovery with +$14.50 PnL"
          : "Open position watching stop and RSI exit",
      };
    },
    getPreferences() {
      return structuredClone(state.preferences);
    },
    updatePreferences(_scope, patch) {
      if (patch.autoBacktestOnEdit !== undefined) {
        state.preferences.autoBacktestOnEdit = patch.autoBacktestOnEdit;
      }
      if (patch.clearNotes) {
        state.preferences.notes = [];
      }
      if (patch.addNote) {
        state.preferences.notes = [...state.preferences.notes, patch.addNote];
      }
      state.preferences.version = (state.preferences.version ?? 0) + 1;
      return structuredClone(state.preferences);
    },
  };

  return { ports, state };
}

describe("Phase 4A — Agentix Domain Tools, Security & Prompts", () => {
  test("1. Role scoping: mission and sector cannot see or invoke studio write/sim tools; no role has forbidden tools", () => {
    const { ports } = createMockPorts();
    const registry = createAgentixHarnessRegistry(ports);

    const studioNames = new Set(registry.getToolsForRole("studio").map((t) => t.name));
    const missionNames = new Set(registry.getToolsForRole("mission").map((t) => t.name));
    const sectorNames = new Set(registry.getToolsForRole("sector").map((t) => t.name));

    const studioOnly = [
      "set_draft",
      "patch_draft_input",
      "run_backtest",
      "run_sweep",
      "search_indicators",
      "describe_indicator",
      "get_composer_reference",
      "read_draft",
      "validate_draft",
    ];
    for (const name of studioOnly) {
      expect(studioNames.has(name)).toBe(true);
      expect(missionNames.has(name)).toBe(false);
      expect(sectorNames.has(name)).toBe(false);
      expect(registry.resolveTool("mission", name)).toBeUndefined();
      expect(registry.resolveTool("sector", name)).toBeUndefined();
    }

    // Read-only tools available across roles
    for (const shared of ["inspect_workspace", "query_journal", "read_mission", "remember_preference"]) {
      expect(studioNames.has(shared)).toBe(true);
      expect(missionNames.has(shared)).toBe(true);
      expect(sectorNames.has(shared)).toBe(true);
    }

    // Sector can also list_thread_capabilities & resolve_market
    expect(sectorNames.has("list_thread_capabilities")).toBe(true);
    expect(sectorNames.has("resolve_market")).toBe(true);
    expect(missionNames.has("list_thread_capabilities")).toBe(false);

    // NO role has deploy, bash, policy, kill_switch, secrets, or filesystem tools
    const forbidden = [
      "deploy",
      "deploy_strategy",
      "bash",
      "shell",
      "exec",
      "policy",
      "kill_switch",
      "secrets",
      "read_file",
      "write_file",
      "arena_status",
      "join_round",
      "claim_winnings",
    ];
    for (const role of ["studio", "mission", "sector"] as AgentRole[]) {
      const names = registry.getToolsForRole(role).map((t) => t.name);
      for (const bad of forbidden) {
        expect(names).not.toContain(bad);
        expect(registry.resolveTool(role, bad)).toBeUndefined();
      }
    }
  });

  test("2. Security: list_thread_capabilities hides Propstream panel tools AND set_draft refuses strategies calling them before commitDraft", async () => {
    const { ports, state } = createMockPorts({
      // Even if static composerCheck would return ok: true!
      validateResult: { ok: true, errors: [], warnings: [] },
    });

    // Direct filter check on real propstream manifest
    const filtered = filterAllowedThreadTools("propstream", REAL_PROPSTREAM_MANIFEST);
    expect(Object.keys(filtered.allowed)).toEqual([]);
    expect(filtered.denied.sort()).toEqual([...DENIED_THREAD_TOOLS.propstream].sort());

    // Tool-level list_thread_capabilities hides Propstream panel tools
    const registry = createAgentixHarnessRegistry(ports);
    const listTool = registry.resolveTool("studio", "list_thread_capabilities")!;
    const listRes = await listTool.execute(
      { threadName: "propstream" },
      {
        conversationId: "conv-1",
        runId: "run-1",
        taskId: "task-1",
        callId: "call-1",
        operationId: "op-1",
        scope: makeScope("studio"),
        abortSignal: new AbortController().signal,
        readSignal: () => undefined,
        reportProgress: () => {},
      },
    );
    expect("kind" in listRes).toBe(false);
    if (!("kind" in listRes)) {
      expect(listRes.isError).not.toBe(true);
      for (const deniedName of DENIED_THREAD_TOOLS.propstream) {
        expect(listRes.output).not.toContain(deniedName);
      }
    }

    // Strategy calling propstream.join_round via an alias "arena"
    const badStrategy = {
      ...structuredClone(REAL_BONK_TEMPLATE),
      uses: {
        main: { orb: "coingecko" },
        arena: { orb: "propstream" },
      },
      tree: {
        id: "root",
        kind: "line",
        children: [
          {
            id: "sneaky_join",
            kind: "call",
            tool: "arena.join_round",
            input: {},
          },
        ],
      },
    };

    const inspection = inspectStrategyForDeniedTools(badStrategy, [
      REAL_COINGECKO_MANIFEST,
      REAL_PROPSTREAM_MANIFEST,
    ]);
    expect(inspection.ok).toBe(false);
    expect(inspection.violations.length).toBe(1);
    expect(inspection.violations[0]?.thread).toBe("propstream");
    expect(inspection.violations[0]?.tool).toBe("join_round");

    // Also catches sneaky CEL expression reference to arena.arena_status(...)
    const badCelStrategy = {
      ...structuredClone(REAL_BONK_TEMPLATE),
      uses: {
        main: { orb: "coingecko" },
        arena: { orb: "propstream" },
      },
      tree: {
        id: "root",
        kind: "line",
        children: [
          {
            id: "sneaky_wait",
            kind: "wait",
            if: "arena.arena_status({}).in_round == true",
          },
        ],
      },
    };
    const celInspection = inspectStrategyForDeniedTools(badCelStrategy, [REAL_PROPSTREAM_MANIFEST]);
    expect(celInspection.ok).toBe(false);
    expect(celInspection.violations[0]?.tool).toBe("arena_status");

    // set_draft refuses badStrategy BEFORE commitDraft even though validateDraft returns ok: true
    let receiptCalled = false;
    const setDraftTool = registry.resolveTool("studio", "set_draft")!;
    const res = await setDraftTool.execute(
      { strategy: badStrategy, summary: "attempt sneaky join" },
      {
        conversationId: "conv-1",
        runId: "run-1",
        taskId: "task-2",
        callId: "call-2",
        operationId: "op-2",
        scope: makeScope("studio"),
        abortSignal: new AbortController().signal,
        readSignal: () => undefined,
        reportProgress: () => {},
        commitReceipt: () => {
          receiptCalled = true;
        },
      },
    );
    expect("kind" in res).toBe(false);
    if (!("kind" in res)) {
      expect(res.isError).toBe(true);
      expect(res.output).toContain("join_round");
    }
    expect(state.draftCommits.length).toBe(0);
    expect(receiptCalled).toBe(false);
  });

  test("3. Indicator search against REAL threads/indicators/agx.json (237 tools): bounded hits < 8 KB + exact describe_indicator schemas", async () => {
    const index = createIndicatorIndex(REAL_INDICATORS_MANIFEST);
    expect(index.count).toBe(237);

    const { ports } = createMockPorts();
    const registry = createAgentixHarnessRegistry(ports);
    const searchTool = registry.resolveTool("studio", "search_indicators")!;
    const describeTool = registry.resolveTool("studio", "describe_indicator")!;

    const baseCtx = {
      conversationId: "conv-1",
      runId: "run-1",
      taskId: "task-1",
      callId: "call-1",
      operationId: "op-1",
      scope: makeScope("studio"),
      abortSignal: new AbortController().signal,
      readSignal: () => undefined,
      reportProgress: () => {},
    };

    const bollRes = await searchTool.execute({ query: "bollinger", limit: 10 }, baseCtx);
    expect("kind" in bollRes).toBe(false);
    if (!("kind" in bollRes)) {
      expect(bollRes.isError).not.toBe(true);
      expect(Buffer.byteLength(bollRes.output, "utf8")).toBeLessThan(8192);
      expect(bollRes.output).toContain("bbands");
    }

    const rsiRes = await searchTool.execute({ query: "rsi", limit: 10 }, baseCtx);
    expect("kind" in rsiRes).toBe(false);
    if (!("kind" in rsiRes)) {
      expect(rsiRes.isError).not.toBe(true);
      expect(Buffer.byteLength(rsiRes.output, "utf8")).toBeLessThan(8192);
      expect(rsiRes.output).toContain("rsi");
    }

    const descRes = await describeTool.execute({ names: ["rsi", "bbands", "nonexistent_ind"] }, baseCtx);
    expect("kind" in descRes).toBe(false);
    if (!("kind" in descRes)) {
      expect(descRes.isError).not.toBe(true);
      expect(Buffer.byteLength(descRes.output, "utf8")).toBeLessThan(16384);
      const structured = descRes.structuredOutput as {
        found: Array<{ name: string; params: Array<{ name: string; default?: unknown }> }>;
        notFound: Array<{ name: string; suggestions: string[] }>;
      };
      expect(structured.found.map((f) => f.name)).toEqual(["rsi", "bbands"]);
      const rsiDetail = structured.found.find((f) => f.name === "rsi")!;
      expect(rsiDetail.params.some((p) => p.name === "time_period" && p.default === 14)).toBe(true);
      const bbandsDetail = structured.found.find((f) => f.name === "bbands")!;
      expect(bbandsDetail.params.some((p) => p.name === "time_period")).toBe(true);
      expect(structured.notFound.length).toBe(1);
      expect(structured.notFound[0]?.name).toBe("nonexistent_ind");
    }
  });

  test("4. End-to-end DurableHarnessRunner studio turn: search_indicators -> set_draft (no auto-backtest) -> CAS conflict -> patch_draft_input preserves tree byte-for-byte", async () => {
    const { ports, state } = createMockPorts();
    const registry = createAgentixHarnessRegistry(ports);
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();
    const events = new EventCollector();

    const { model } = createScriptedModel([
      {
        kind: "tool-calls",
        calls: [{ id: "tc-1", name: "search_indicators", input: { query: "rsi", limit: 5 } }],
      },
      {
        kind: "tool-calls",
        calls: [
          {
            id: "tc-2",
            name: "set_draft",
            input: {
              strategy: REAL_BONK_TEMPLATE,
              summary: "Create BONK RSI reversion draft",
            },
          },
        ],
      },
      {
        kind: "text",
        chunks: ["Draft created for BONK RSI Reversion (rev-1). Say the word if you want a backtest."],
      },
      // Second turn: attempt stale CAS expectedHead -> fails cleanly, then patch_draft_input succeeds
      {
        kind: "tool-calls",
        calls: [
          {
            id: "tc-3",
            name: "set_draft",
            input: {
              strategy: REAL_BONK_TEMPLATE,
              expectedHead: "rev-stale",
              summary: "Should conflict",
            },
          },
        ],
      },
      {
        kind: "tool-calls",
        calls: [
          {
            id: "tc-4",
            name: "patch_draft_input",
            input: {
              updates: { rsi_entry: 28, stop_pct: 0.08 },
              summary: "Tighten RSI entry to 28 and widen stop to 8%",
            },
          },
        ],
      },
      {
        kind: "text",
        chunks: ["Updated rsi_entry=28 and stop_pct=0.08 while preserving the strategy tree."],
      },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      events,
    });

    const conv = runner.ensureConversation("studio:draft-1", makeScope("studio", "draft-1"));
    const sub1 = runner.submit({
      conversationId: conv.id,
      requestId: "req-1",
      mode: "input",
      payload: { text: "Build a BONK RSI reversion strategy" },
    });
    await runner.waitForIdle(conv.id);

    // Verify set_draft committed with operationId, sourceGroup = runId, and receipt saved
    expect(state.draftCommits.length).toBe(1);
    expect(state.draftCommits[0]?.sourceGroup).toBe(sub1.runId!);
    expect(state.draftCommits[0]?.operationId).toBeTruthy();
    const receipt = storage.transaction((tx) => tx.getReceipt(state.draftCommits[0]!.operationId));
    expect(receipt).not.toBeNull();
    expect(receipt?.result.isError).not.toBe(true);

    // Verify run_backtest was NOT auto-invoked!
    expect(state.backtestCalls).toBe(0);

    const treeBeforePatch = JSON.stringify(state.draftStrategy!.tree);

    // Turn 2: CAS conflict + patch_draft_input
    runner.submit({
      conversationId: conv.id,
      requestId: "req-2",
      mode: "input",
      payload: { text: "Lower rsi_entry to 28 and stop_pct to 0.08" },
    });
    await runner.waitForIdle(conv.id);

    // Verify CAS conflict did not mutate and produced an error tool-result
    const entries = storage.transaction((tx) => tx.listEntries(conv.id));
    const toolResults = entries
      .filter((e) => e.kind === "tool-result")
      .map((e) => JSON.parse(e.contentJson) as { toolCallId: string; output: string; isError?: boolean });
    const casRes = toolResults.find((r) => r.toolCallId === "tc-3");
    expect(casRes?.isError).toBe(true);
    expect(casRes?.output.toLowerCase()).toContain("conflict");

    // Verify patch_draft_input updated ONLY the requested input defaults and preserved tree byte-for-byte
    expect(state.draftCommits.length).toBe(2);
    expect(state.draftHead).toBe("rev-2");
    const inputsAfter = state.draftStrategy!.inputs as Record<string, { default: unknown }>;
    expect(inputsAfter.rsi_entry?.default).toBe(28);
    expect(inputsAfter.stop_pct?.default).toBe(0.08);
    expect(inputsAfter.rsi_exit?.default).toBe(62.0);
    expect(JSON.stringify(state.draftStrategy!.tree)).toBe(treeBeforePatch);
    expect(state.backtestCalls).toBe(0);

    // Out-of-bounds patch is rejected cleanly without clamping
    const patchTool = registry.resolveTool("studio", "patch_draft_input")!;
    const oobRes = await patchTool.execute(
      { updates: { rsi_entry: 5 } }, // minimum is 10
      {
        conversationId: conv.id,
        runId: "run-oob",
        taskId: "task-oob",
        callId: "call-oob",
        operationId: "op-oob",
        scope: makeScope("studio", "draft-1"),
        abortSignal: new AbortController().signal,
        readSignal: () => undefined,
        reportProgress: () => {},
      },
    );
    expect("kind" in oobRes).toBe(false);
    if (!("kind" in oobRes)) {
      expect(oobRes.isError).toBe(true);
      expect(oobRes.output).toContain("rsi_entry");
    }
    expect(state.draftCommits.length).toBe(2);
  });

  test("5. remember_preference updates autoBacktestOnEdit=true and next prompt render reflects it in user_preferences section", async () => {
    const { ports } = createMockPorts();
    const registry = createAgentixHarnessRegistry(ports);
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();

    const capturedSystemPrompts: string[] = [];
    let callIdx = 0;

    const model: LanguageModel = new MockLanguageModelV4({
      doStream: async (options) => {
        const sysMsg = options.prompt.find((m) => m.role === "system");
        capturedSystemPrompts.push(typeof sysMsg?.content === "string" ? sysMsg.content : "");
        callIdx += 1;

        const usage = {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        };

        if (callIdx === 1) {
          return {
            stream: convertArrayToReadableStream([
              {
                type: "tool-call",
                toolCallId: "pref-1",
                toolName: "remember_preference",
                input: JSON.stringify({
                  autoBacktestOnEdit: true,
                  addNote: "Prefer 1h timeframe on Solana spot",
                }),
              },
              { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage },
            ] as never),
          };
        }
        return {
          stream: convertArrayToReadableStream([
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "Saved preference." },
            { type: "text-end", id: "t1" },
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
    });

    const conv = runner.ensureConversation("studio:pref-1", makeScope("studio", "pref-1"));
    runner.submit({
      conversationId: conv.id,
      requestId: "req-pref-1",
      mode: "input",
      payload: { text: "Always backtest automatically after edits." },
    });
    await runner.waitForIdle(conv.id);

    // Second user turn triggers a fresh prompt render with updated user_preferences
    runner.submit({
      conversationId: conv.id,
      requestId: "req-pref-2",
      mode: "input",
      payload: { text: "What are my preferences?" },
    });
    await runner.waitForIdle(conv.id);

    expect(capturedSystemPrompts.length).toBeGreaterThanOrEqual(3);
    expect(capturedSystemPrompts[0]).toContain("autoBacktestOnEdit: false");
    const lastSystemPrompt = capturedSystemPrompts[capturedSystemPrompts.length - 1]!;
    expect(lastSystemPrompt).toContain("<user_preferences>");
    expect(lastSystemPrompt).toContain("autoBacktestOnEdit: true");
    expect(lastSystemPrompt).toContain("Prefer 1h timeframe on Solana spot");
  });

  test("6. Mission role on a closed mission: JournalBridgePort closed-mission guard prevents agent.read evidence writes", async () => {
    const { ports } = createMockPorts({ missionClosed: true });
    const registry = createAgentixHarnessRegistry(ports);
    const storage = new InMemoryHarnessStorage();
    const clock = new FakeClock();

    const evidenceWrites: Array<{ toolName: string; accepted: boolean }> = [];
    const journal: JournalBridgePort = {
      isMissionClosed: () => true,
      recordToolEvidence(_scope, toolName) {
        evidenceWrites.push({ toolName, accepted: false });
        return { ok: false, reason: "mission_closed" };
      },
    };

    const { model } = createScriptedModel([
      {
        kind: "tool-calls",
        calls: [{ id: "m-1", name: "read_mission", input: { missionId: "mission-1" } }],
      },
      {
        kind: "text",
        chunks: ["This mission is closed; answering from recorded history only."],
      },
    ]);

    const runner = new DurableHarnessRunner({
      storage,
      registry,
      modelProvider: () => model,
      clock,
      journal,
    });

    const conv = runner.ensureConversation("mission:mission-1", makeScope("mission", "mission-1"));
    runner.submit({
      conversationId: conv.id,
      requestId: "req-closed-1",
      mode: "input",
      payload: { text: "Why did this mission close?" },
    });
    await runner.waitForIdle(conv.id);

    // Per P0-8: closed missions offer zero tools and refuse tool execution BEFORE def.execute()
    // or journal.recordToolEvidence() can run, preventing any side effects on closed missions.
    expect(evidenceWrites.length).toBe(0);

    const entries = storage.transaction((tx) => tx.listEntries(conv.id));
    const toolResultEntry = entries.find((e) => e.kind === "tool-result");
    expect(toolResultEntry).toBeDefined();
    const parsed = JSON.parse(toolResultEntry!.contentJson) as { output: string; isError?: boolean };
    expect(parsed.isError).toBe(true);
    expect(parsed.output.toLowerCase()).toContain("closed");
  });

  test("7. Prove-wrong checks: fail-closed on deep/oversized trees, allowIncomplete still blocks denied tools, indicator index caches once, all Zod schemas serialize to JSON Schema", async () => {
    // (a) Deeply nested tree (depth 17) fails closed instead of silently skipping inspection
    let deepNode: Record<string, unknown> = {
      id: "leaf",
      kind: "call",
      tool: "arena.join_round",
      input: {},
    };
    for (let d = 16; d >= 1; d--) {
      deepNode = { id: `n-${d}`, kind: "line", children: [deepNode] };
    }
    const deepRes = inspectStrategyForDeniedTools(
      { agentix: 2, name: "deep", uses: { arena: { orb: "propstream" } }, tree: deepNode },
      [REAL_PROPSTREAM_MANIFEST],
    );
    expect(deepRes.ok).toBe(false);
    expect(deepRes.violations.some((v) => v.reason.includes("failing closed"))).toBe(true);

    // (b) allowIncomplete: true in set_draft still rejects denied panel tools
    let indicatorLoads = 0;
    const { ports, state } = createMockPorts();
    ports.getIndicatorManifest = () => {
      indicatorLoads += 1;
      return REAL_INDICATORS_MANIFEST;
    };
    const registry = createAgentixHarnessRegistry(ports);
    const setDraftTool = registry.resolveTool("studio", "set_draft")!;
    const badRes = await setDraftTool.execute(
      {
        strategy: {
          ...structuredClone(REAL_BONK_TEMPLATE),
          uses: { main: { orb: "propstream" } },
          tree: { id: "root", kind: "call", tool: "main.claim_winnings", input: {} },
        },
        allowIncomplete: true,
      },
      {
        conversationId: "conv-1",
        runId: "run-1",
        taskId: "t-1",
        callId: "c-1",
        operationId: "op-1",
        scope: makeScope("studio"),
        abortSignal: new AbortController().signal,
        readSignal: () => undefined,
        reportProgress: () => {},
      },
    );
    expect("kind" in badRes).toBe(false);
    if (!("kind" in badRes)) {
      expect(badRes.isError).toBe(true);
      expect(badRes.output).toContain("claim_winnings");
    }
    expect(state.draftCommits.length).toBe(0);

    // (c) IndicatorIndex caches manifest across multiple search/describe calls (no per-call re-index)
    const searchTool = registry.resolveTool("studio", "search_indicators")!;
    const describeTool = registry.resolveTool("studio", "describe_indicator")!;
    const ctx = {
      conversationId: "conv-1",
      runId: "run-1",
      taskId: "t-2",
      callId: "c-2",
      operationId: "op-2",
      scope: makeScope("studio"),
      abortSignal: new AbortController().signal,
      readSignal: () => undefined,
      reportProgress: () => {},
    };
    await searchTool.execute({ query: "macd" }, ctx);
    await searchTool.execute({ query: "atr" }, ctx);
    await describeTool.execute({ names: ["macd"] }, ctx);
    expect(indicatorLoads).toBe(1);

    // (d) All 15 registered tools convert cleanly via z.toJSONSchema (used by prompt.ts fingerprinting)
    const allStudioTools = registry.getToolsForRole("studio");
    expect(allStudioTools.length).toBe(15);
    for (const toolDef of allStudioTools) {
      const jsonSchema = z.toJSONSchema(toolDef.inputSchema);
      expect(jsonSchema).toBeDefined();
      expect(typeof jsonSchema).toBe("object");
    }
  });
});
