import { readFileSync } from "node:fs";
import type { PureInvokeFn } from "@agentix/tradespace";

type IndicatorsExports = {
  memory: WebAssembly.Memory;
  indicators_alloc: (len: number) => number;
  indicators_free: (ptr: number, len: number) => void;
  indicators_call: (pt: number, lt: number, pi: number, li: number) => bigint | number;
};

const WASM_URL = new URL("../../threads/indicators/logic/indicators.wasm", import.meta.url);
const enc = new TextEncoder();
const dec = new TextDecoder();

let exportsPromise: Promise<IndicatorsExports> | null = null;

async function loadIndicatorsWasm(): Promise<IndicatorsExports> {
  if (!exportsPromise) {
    exportsPromise = WebAssembly.instantiate(readFileSync(WASM_URL), {}).then(
      (res) => res.instance.exports as unknown as IndicatorsExports,
    );
  }
  return exportsPromise;
}

function writeStr(ex: IndicatorsExports, s: string): [number, number] {
  const bytes = enc.encode(s);
  const ptr = ex.indicators_alloc(bytes.length);
  new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  return [ptr, bytes.length];
}

function readPacked(ex: IndicatorsExports, packed: bigint | number): string {
  const v = typeof packed === "bigint" ? packed : BigInt(packed);
  const ptr = Number((v >> 32n) & 0xffffffffn);
  const len = Number(v & 0xffffffffn);
  const out = dec.decode(new Uint8Array(ex.memory.buffer, ptr, len));
  ex.indicators_free(ptr, len);
  return out;
}

export async function callIndicatorWasm(tool: string, input: unknown): Promise<unknown> {
  const ex = await loadIndicatorsWasm();
  const [pt, lt] = writeStr(ex, tool);
  const [pi, li] = writeStr(ex, JSON.stringify(input ?? {}));
  try {
    const res = JSON.parse(readPacked(ex, ex.indicators_call(pt, lt, pi, li))) as {
      ok?: unknown;
      error?: { message: string; kind?: string };
    };
    if (res.error) throw new Error(res.error.message);
    return res.ok;
  } finally {
    ex.indicators_free(pt, lt);
    ex.indicators_free(pi, li);
  }
}

/**
 * PureInvokeFn for Studio backtests: routes `indicators.<fn>` straight through the compiled
 * TA-Lib WASM binary (zero network, deterministic, identical to the `indicators` workerd sandbox).
 * Memoizes deterministic indicator outputs per invoker (bounded to 4,000 entries) so stress-test
 * cost scenarios sharing the same bars do not recompute identical indicator series 3× over.
 */
export function createPureIndicatorInvoker(): PureInvokeFn {
  const MAX_CACHE = 4000;
  const cache = new Map<string, { output: unknown }>();
  const callCached = async (toolName: string, input: unknown): Promise<unknown> => {
    const key = `${toolName}:${JSON.stringify(input ?? {})}`;
    const hit = cache.get(key);
    if (hit) return hit.output;
    const output = await callIndicatorWasm(toolName, input);
    if (cache.size >= MAX_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { output });
    return output;
  };
  return async (threadName, toolName, input) => {
    if (threadName !== "indicators") {
      return {
        error: {
          kind: "refused",
          message: `unsupported pure tool thread in Studio replay: ${threadName}.${toolName}`,
        },
      };
    }
    try {
      if (input && typeof input === "object" && Array.isArray((input as { jobs?: unknown[] }).jobs)) {
        const jobs = (input as { jobs: unknown[] }).jobs;
        const results = await Promise.all(
          jobs.map(async (job) => {
            try {
              return await callCached(toolName, job);
            } catch (err) {
              return { error: { kind: "tool", message: err instanceof Error ? err.message : String(err) } };
            }
          }),
        );
        return { output: { jobs: results } };
      }
      const output = await callCached(toolName, input);
      return { output };
    } catch (err) {
      return {
        error: {
          kind: "tool",
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  };
}
