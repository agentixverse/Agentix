import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type ActionNodeData,
  type AgentixStrategyFile,
  type CheckStrategyResult,
  type SignalNodeData,
  type TriggerNodeData,
  buildAgentixStrategy,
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

  it("maps strategy to 3-stage visual graph and round-trips patchStrategyFromNodeEdit", () => {
    const spec = parsePromptToSpec(
      "Buy BONK when RSI falls below 30 and sell above 70",
    );
    const strategy = buildAgentixStrategy(spec);
    const graph = strategyToVisualGraph(strategy, { latestPrice: 0.000024 });
    expect(graph).not.toBeNull();
    if (!graph) throw new Error("expected non-null visual graph");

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
    expect(patched.visualGraph).not.toBeNull();
    expect(
      (patched.visualGraph!.nodes[2]!.data as ActionNodeData).stopLossPct,
    ).toBe(4.5);
    expect(composerCheck(patched.strategy).passed).toBe(true);

    // Original strategy object was not mutated
    expect(strategy.inputs?.stop_loss_pct?.default).toBe(8);
  });
});
