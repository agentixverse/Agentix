// Pure tool execution for replay (build plan 10.1d, F20 / D3):
// runs `pure: true` tools (currently `threads/indicators/`) directly inside the replay worker
// on `gather`, so native indicator strategies backtest without journaled tool answers.
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";

const fn = <F>() => z.custom<F>((f) => typeof f === "function");

const IndicatorExports = z.object({
  memory: z.instanceof(WebAssembly.Memory),
  indicators_alloc: fn<(len: number) => number>(),
  indicators_free: fn<(ptr: number, len: number) => void>(),
  indicators_call: fn<(pt: number, lt: number, pi: number, li: number) => bigint | number>(),
});
type IndicatorExports = z.infer<typeof IndicatorExports>;

const IndicatorReply = z.looseObject({
  ok: z.unknown().optional(),
  error: z.looseObject({
    kind: z.string().optional(),
    message: z.string().optional(),
  }).optional(),
});

const JobsInput = z.looseObject({
  jobs: z.array(z.unknown()),
});

export type PureToolResult =
  | { output: unknown }
  | { error: { kind: string; message: string } };

const enc = new TextEncoder();
const dec = new TextDecoder();

let indicatorsInstance: IndicatorExports | null = null;

function loadIndicators(): IndicatorExports {
  if (!indicatorsInstance) {
    const path = new URL("../../../threads/indicators/logic/indicators.wasm", import.meta.url);
    if (!existsSync(path)) {
      throw new Error(`indicators.wasm is missing at ${path}`);
    }
    const mod = new WebAssembly.Module(readFileSync(path));
    indicatorsInstance = IndicatorExports.parse(new WebAssembly.Instance(mod, {}).exports);
  }
  return indicatorsInstance;
}

function writeStr(ex: IndicatorExports, s: string): [number, number] {
  const bytes = enc.encode(s);
  const ptr = ex.indicators_alloc(bytes.length);
  new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  return [ptr, bytes.length];
}

function readPacked(ex: IndicatorExports, packed: bigint | number): string {
  const v = typeof packed === "bigint" ? packed : BigInt(packed);
  const ptr = Number((v >> 32n) & 0xffffffffn);
  const len = Number(v & 0xffffffffn);
  const out = dec.decode(new Uint8Array(ex.memory.buffer, ptr, len));
  ex.indicators_free(ptr, len);
  return out;
}

function callIndicatorOne(ex: IndicatorExports, name: string, input: unknown) {
  const [pt, lt] = writeStr(ex, name);
  const [pi, li] = writeStr(ex, JSON.stringify(input ?? {}));
  try {
    return IndicatorReply.parse(JSON.parse(readPacked(ex, ex.indicators_call(pt, lt, pi, li))));
  } finally {
    ex.indicators_free(pt, lt);
    ex.indicators_free(pi, li);
  }
}

/** Runs a `pure: true` tool in-process for replay. Returns `null` if no pure runner handles `toolKey`. */
export function runPureTool(toolKey: string, input: unknown): PureToolResult | null {
  if (toolKey.startsWith("indicators.")) {
    const name = toolKey.slice("indicators.".length);
    if (!name) return null;
    const ex = loadIndicators();
    const batch = JobsInput.safeParse(input);
    if (batch.success) {
      return {
        output: {
          jobs: batch.data.jobs.map((job) => {
            const res = callIndicatorOne(ex, name, job);
            return res.error ? { error: res.error } : res.ok;
          }),
        },
      };
    }
    const res = callIndicatorOne(ex, name, input);
    if (res.error) {
      return {
        error: {
          kind: res.error.kind ?? "tool",
          message: res.error.message ?? `indicator ${name} failed`,
        },
      };
    }
    return { output: res.ok };
  }
  return null;
}
