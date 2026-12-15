import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type ActionNodeData,
  type AgentixStrategyFile,
  type CheckStrategyResult,
  type SignalNodeData,
  type TriggerNodeData,
  authorStrategy,
  buildAgentixStrategy,
  explainTrade,
  loadModelConfig,
  parsePromptToSpec,
  patchStrategyFromNodeEdit,
  strategyToVisualGraph,
} from "../src";

interface ComposerWasmExports {
  memory: WebAssembly.Memory;
  composer_alloc: (len: number) => number;
  composer_free: (ptr: number, len: number) => void;
  composer_check: (
    filePtr: number,
    fileLen: number,
    surfacePtr: number,
    surfaceLen: number,
  ) => bigint;
}

const WASM_PATH = resolve(
  import.meta.dir,
  "../../composer/dist/composer.wasm",
);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const wasmBytes = readFileSync(WASM_PATH);
const wasmModule = new WebAssembly.Module(wasmBytes);
const wasmInstance = new WebAssembly.Instance(wasmModule, {});
const wasm = wasmInstance.exports as unknown as ComposerWasmExports;

const TEST_SURFACE = JSON.stringify({
  tools: {
    "indicators.rsi": { pure: true },
    "indicators.ema": { pure: true },
    "indicators.sma": { pure: true },
    "indicators.max": { pure: true },
    "indicators.min": { pure: true },
    "indicators.atr": { pure: true },
  },
  rooms: {
    "market.coingecko.{assets}.bar.{interval}": {},
    "market.paper-net.{assets}.bar.{interval}": {},
  },
  trading: {
    coingecko: {
      spot: {
        order_types: ["market", "limit", "stop_loss", "take_profit"],
      },
    },
    "paper-net": {
      spot: {
        order_types: ["market", "limit", "stop_loss", "take_profit"],
      },
    },
  },
});

function writeUtf8(str: string): { ptr: number; len: number } {
  const bytes = encoder.encode(str);
  const ptr = wasm.composer_alloc(bytes.length);
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  return { ptr, len: bytes.length };
}

function readPackedString(packed: bigint): string {
  const ptr = Number(packed >> 32n);
  const len = Number(packed & 0xffffffffn);
  const out = decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len));
  wasm.composer_free(ptr, len);
  return out;
}

function composerCheck(strategy: AgentixStrategyFile): CheckStrategyResult & {
  protection?: Array<{
    entry_block: string;
    via: string;
    posture: string;
    survives_offline: boolean;
  }>;
} {
  const fileBuf = writeUtf8(JSON.stringify(strategy));
  const surfBuf = writeUtf8(TEST_SURFACE);
  try {
    const packed = wasm.composer_check(
      fileBuf.ptr,
      fileBuf.len,
      surfBuf.ptr,
      surfBuf.len,
    );
    return JSON.parse(readPackedString(packed));
  } finally {
    wasm.composer_free(fileBuf.ptr, fileBuf.len);
    wasm.composer_free(surfBuf.ptr, surfBuf.len);
  }
}

describe("@agentix/harness", () => {
  it("loads model config cleanly and returns null when unconfigured", () => {
    expect(loadModelConfig({})).toBeNull();
    expect(loadModelConfig({ OPENAI_API_KEY: "sk-only" })).toBeNull();

    const openaiCfg = loadModelConfig({
      AGENTIX_MODEL: "gpt-4o-mini",
      OPENAI_API_KEY: "sk-test-123",
    });
    expect(openaiCfg).toEqual({
      providerName: "agentix-openai",
      modelId: "gpt-4o-mini",
      baseURL: "https://api.openai.com/v1",
      apiKey: "sk-test-123",
    });

    const customCfg = loadModelConfig({
      AGENTIX_MODEL_URL: "http://localhost:11434/v1",
      AGENTIX_MODEL_KEY: "local-key",
      AGENTIX_MODEL: "qwen2.5:14b",
    });
    expect(customCfg).toEqual({
      providerName: "agentix-custom",
      modelId: "qwen2.5:14b",
      baseURL: "http://localhost:11434/v1",
      apiKey: "local-key",
    });
  });

  it("compiles all 4 natural-language archetypes into valid agentix: 2 JSON passing composer_check", () => {
    const cases: Array<{
      prompt: string;
      archetype: "rsi" | "dip" | "cross" | "ema_pullback";
      baseSymbol: string;
      checkSpec: (spec: ReturnType<typeof parsePromptToSpec>) => void;
    }> = [
      {
        prompt: "Buy BONK when RSI falls below 30 and sell above 70",
        archetype: "rsi",
        baseSymbol: "BONK",
        checkSpec: (s) => {
          expect(s.rsiEntry).toBe(30);
          expect(s.rsiExit).toBe(70);
        },
      },
      {
        prompt: "Buy every 10% dip on WIF with 8% stop and 20% take profit",
        archetype: "dip",
        baseSymbol: "WIF",
        checkSpec: (s) => {
          expect(s.dipPct).toBe(10);
          expect(s.stopLossPct).toBe(8);
          expect(s.takeProfitPct).toBe(20);
        },
      },
      {
        prompt: "Test a moving average crossover on SOL/USDC",
        archetype: "cross",
        baseSymbol: "SOL",
        checkSpec: (s) => {
          expect(s.quoteSymbol).toBe("USDC");
          expect(s.fastMaPeriod).toBeLessThan(s.slowMaPeriod);
        },
      },
      {
        prompt: "Buy SOL pullback in an EMA 50 uptrend",
        archetype: "ema_pullback",
        baseSymbol: "SOL",
        checkSpec: (s) => {
          expect(s.emaPeriod).toBe(50);
          expect(s.rsiEntry).toBe(45);
        },
      },
      {
        prompt: "Buy SOL when RSI drops below 30, sell above 70",
        archetype: "rsi",
        baseSymbol: "SOL",
        checkSpec: (s) => {
          expect(s.rsiEntry).toBe(30);
          expect(s.rsiExit).toBe(70);
        },
      },
      {
        prompt: "Buy JUP on pullbacks in an uptrend",
        archetype: "ema_pullback",
        baseSymbol: "JUP",
        checkSpec: (s) => {
          expect(s.emaPeriod).toBe(50);
        },
      },
    ];

    for (const tc of cases) {
      const spec = parsePromptToSpec(tc.prompt);
      expect(spec.archetype).toBe(tc.archetype);
      expect(spec.baseSymbol).toBe(tc.baseSymbol);
      tc.checkSpec(spec);

      const strategy = buildAgentixStrategy(spec);
      expect(strategy.agentix).toBe(2);
      expect(strategy.uses.main).toEqual({ orb: "coingecko" });
      expect(strategy.uses.indicators).toEqual({ thread: "indicators" });

      const result = composerCheck(strategy);
      expect(result.passed).toBe(true);
      expect(result.refusals ?? []).toHaveLength(0);
      expect(result.warnings ?? []).toHaveLength(0);
      expect(result.protection?.[0]?.posture).toBe("venue_and_harness");
      expect(result.protection?.[0]?.survives_offline).toBe(true);
    }
  });

  it("applies follow-up modification turns and stays valid under composer_check", async () => {
    const initial = await authorStrategy({
      prompt: "Buy BONK when RSI falls below 30 and sell above 70",
      env: {},
      checkStrategy: composerCheck,
    });
    expect(initial.assistant).toBe(false);
    expect(initial.check?.passed).toBe(true);
    expect(initial.spec.stopLossPct).toBe(8);
    expect(initial.spec.orderUsd).toBe(250);

    const edited = await authorStrategy({
      prompt: "tighten stop loss to 5% and size $500",
      previousStrategy: initial.strategy,
      env: {},
      checkStrategy: composerCheck,
    });
    expect(edited.assistant).toBe(false);
    expect(edited.spec.archetype).toBe("rsi");
    expect(edited.spec.baseSymbol).toBe("BONK");
    expect(edited.spec.stopLossPct).toBe(5);
    expect(edited.spec.orderUsd).toBe(500);
    expect(edited.strategy.inputs?.stop_loss_pct?.default).toBe(5);
    expect(edited.strategy.inputs?.order_usd?.default).toBe(500);
    expect(edited.check?.passed).toBe(true);

    const edited2 = await authorStrategy({
      prompt:
        "change RSI to 25 and 75, switch timeframe to 4h, add 25% take profit, switch to WIF",
      previousSpec: edited.spec,
      env: {},
      checkStrategy: composerCheck,
    });
    expect(edited2.spec.rsiEntry).toBe(25);
    expect(edited2.spec.rsiExit).toBe(75);
    expect(edited2.spec.interval).toBe("4h");
    expect(edited2.spec.takeProfitPct).toBe(25);
    expect(edited2.spec.baseSymbol).toBe("WIF");
    expect(edited2.strategy.rooms?.bars?.room).toBe("market.{assets}.bar.4h");
    expect(edited2.check?.passed).toBe(true);
  });

  it("maps strategy to 3-stage visual graph and round-trips patchStrategyFromNodeEdit", () => {
    const spec = parsePromptToSpec(
      "Buy BONK when RSI falls below 30 and sell above 70",
    );
    const strategy = buildAgentixStrategy(spec);
    const graph = strategyToVisualGraph(strategy, { latestPrice: 0.000024 });

    expect(graph.nodes).toHaveLength(3);
    expect(graph.edges).toHaveLength(2);
    expect(graph.nodes.map((n) => n.kind)).toEqual([
      "signal",
      "trigger",
      "action",
    ]);

    const signalNode = graph.nodes[0]!;
    const triggerNode = graph.nodes[1]!;
    const actionNode = graph.nodes[2]!;

    const signalData = signalNode.data as SignalNodeData;
    expect(signalData.pairLabel).toBe("BONK / USDC");
    expect(signalData.interval).toBe("1h");
    expect(signalData.threadBadge).toBe("coingecko · workerd");
    expect(signalData.indicators).toContain("RSI(14)");
    expect(signalData.latestPrice).toBe(0.000024);

    const triggerData = triggerNode.data as TriggerNodeData;
    expect(triggerData.rules.length).toBeGreaterThanOrEqual(2);
    expect(triggerNode.blockIds).toContain("entry_signal");
    expect(triggerNode.blockIds).toContain("take_profit_or_exit");

    const actionData = actionNode.data as ActionNodeData;
    expect(actionData.orderUsd).toBe(250);
    expect(actionData.stopLossPct).toBe(8);
    expect(actionData.takeProfitPct).toBe(20);
    expect(actionData.protectionPosture).toBe("venue_and_harness");
    expect(actionData.sparklineSlot).toBe(true);
    expect(actionNode.blockIds).toContain("entry_buy");
    expect(actionNode.blockIds).toContain("place_stop");
    expect(actionNode.blockIds).toContain("close_pos");

    expect(graph.blockToNodeId.entry_signal).toBe("node-trigger");
    expect(graph.blockToNodeId.entry_buy).toBe("node-action");

    // Round-trip inline node edit
    const patched = patchStrategyFromNodeEdit(
      strategy,
      { inputKey: "stop_loss_pct", value: 4.5 },
      { latestPrice: 0.000024 },
    );
    expect(patched.strategy.inputs?.stop_loss_pct?.default).toBe(4.5);
    expect(
      (patched.visualGraph.nodes[2]!.data as ActionNodeData).stopLossPct,
    ).toBe(4.5);
    expect(composerCheck(patched.strategy).passed).toBe(true);

    // Original strategy object was not mutated
    expect(strategy.inputs?.stop_loss_pct?.default).toBe(8);
  });

  it("explains executed trades deterministically with signal, rule, execution, and PnL details", async () => {
    const strategy = buildAgentixStrategy(
      parsePromptToSpec("Buy BONK when RSI falls below 30 and sell above 70"),
    );

    const entryExp = await explainTrade({
      strategy,
      fill: {
        side: "buy",
        price: 0.000024,
        quoteUsd: 250,
        blockId: "entry_buy",
        slippageBps: 12.5,
        feeUsd: 0.25,
      },
      context: {
        signals: { "RSI(14)": 27.4 },
      },
      env: {},
    });
    expect(entryExp.assistant).toBe(false);
    expect(entryExp.headline).toContain("BONK/USDC");
    expect(entryExp.summary).toContain("RSI(14)=27.4");
    expect(entryExp.summary).toContain("12.5 bps");
    expect(entryExp.blockIds).toContain("entry_buy");
    expect(entryExp.blockIds).toContain("entry_signal");

    const exitExp = await explainTrade({
      strategy,
      fill: {
        side: "sell",
        price: 0.0000288,
        entryPrice: 0.000024,
        quoteUsd: 300,
        blockId: "close_pos",
        exitCause: "Take profit target (+20%) reached",
        pnlUsd: 49.5,
        pnlPct: 19.8,
        holdMs: 6 * 3_600_000,
      },
      env: {},
    });
    expect(exitExp.assistant).toBe(false);
    expect(exitExp.summary).toContain("Take profit target (+20%) reached");
    expect(exitExp.summary).toContain("+$49.50");
    expect(exitExp.summary).toContain("+19.80%");
    expect(exitExp.blockIds).toContain("close_pos");
  });
});
