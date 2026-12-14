import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { Refused } from "@agentix/kernel";

const fn = <F>() => z.custom<F>((f) => typeof f === "function");

const Exports = z.object({
  memory: z.instanceof(WebAssembly.Memory),
  composer_alloc: fn<(len: number) => number>(),
  composer_free: fn<(ptr: number, len: number) => void>(),
  composer_check: fn<(filePtr: number, fileLen: number, surfacePtr: number, surfaceLen: number) => bigint>(),
  composer_order_schema: fn<
    (surfacePtr: number, surfaceLen: number, tradePtr: number, tradeLen: number, modePtr: number, modeLen: number, orderTypePtr: number, orderTypeLen: number) => bigint
  >().optional(),
  composer_threshold: fn<(formulaPtr: number, formulaLen: number, factsPtr: number, factsLen: number) => bigint>(),
});
type Exports = z.infer<typeof Exports>;

let instance: Exports | null = null;

function loaded(): Exports {
  if (!instance) {
    const path = new URL("../../../../composer/dist/composer.wasm", import.meta.url);
    if (!existsSync(path)) throw new Error(`composer.wasm is missing at ${path}: run bun run build:composer`);
    instance = Exports.parse(new WebAssembly.Instance(new WebAssembly.Module(readFileSync(path)), {}).exports);
  }
  return instance;
}

function writeStr(inst: Exports, s: string): [number, number] {
  const bytes = new TextEncoder().encode(s);
  const ptr = inst.composer_alloc(bytes.length);
  new Uint8Array(inst.memory.buffer).set(bytes, ptr);
  return [ptr, bytes.length];
}

function readAnswer(inst: Exports, r: bigint): unknown {
  const ptr = Number(r >> 32n);
  const len = Number(r & 0xffffffffn);
  const text = new TextDecoder().decode(new Uint8Array(inst.memory.buffer, ptr, len));
  inst.composer_free(ptr, len);
  return JSON.parse(text);
}

export const CheckAnswer = z.looseObject({
  passed: z.unknown().optional(),
  refusals: z.array(z.looseObject({ reason: z.string().optional() })).optional(),
});

export function composerCheck(file: string, surface: string): unknown {
  const inst = loaded();
  const [filePtr, fileLen] = writeStr(inst, file);
  const [surfacePtr, surfaceLen] = writeStr(inst, surface);
  const out = readAnswer(inst, inst.composer_check(filePtr, fileLen, surfacePtr, surfaceLen));
  inst.composer_free(filePtr, fileLen);
  inst.composer_free(surfacePtr, surfaceLen);
  return out;
}

export function composerOrderSchema(surface: string, trade: string, mode: string, orderType = ""): unknown {
  const inst = loaded();
  if (!inst.composer_order_schema) throw new Error("composer.wasm is missing composer_order_schema");
  const [surfacePtr, surfaceLen] = writeStr(inst, surface);
  const [tradePtr, tradeLen] = writeStr(inst, trade);
  const [modePtr, modeLen] = writeStr(inst, mode);
  const [otPtr, otLen] = writeStr(inst, orderType);
  const out = readAnswer(inst, inst.composer_order_schema(surfacePtr, surfaceLen, tradePtr, tradeLen, modePtr, modeLen, otPtr, otLen));
  inst.composer_free(surfacePtr, surfaceLen);
  inst.composer_free(tradePtr, tradeLen);
  inst.composer_free(modePtr, modeLen);
  inst.composer_free(otPtr, otLen);
  return out;
}

export type Outcome = { outcome: "fired" | "quiet" | "unknown"; reason?: string; value?: number };
export type Threshold = { id: string; code: string; effect: "reduce" | "flatten" };
export type Facts = { open_missions: number; fills: number; realized: Record<string, string> };

export const factVars = (f: Facts) => ({
  open_missions: f.open_missions,
  fills: f.fills,
  realized: Object.fromEntries(Object.entries(f.realized).map(([asset, amount]) => [asset, Number(amount)])),
});

const ThresholdAnswer = z.object({ result: z.union([z.boolean(), z.literal("cant_say")]), reason: z.string().optional() });

export function composerThreshold(formula: string, facts: Record<string, unknown>): Outcome {
  const inst = loaded();
  const [formulaPtr, formulaLen] = writeStr(inst, formula);
  const [factsPtr, factsLen] = writeStr(inst, JSON.stringify(facts));
  const out = readAnswer(inst, inst.composer_threshold(formulaPtr, formulaLen, factsPtr, factsLen));
  inst.composer_free(formulaPtr, formulaLen);
  inst.composer_free(factsPtr, factsLen);
  const parsed = ThresholdAnswer.parse(out);
  if (parsed.result === "cant_say") return { outcome: "unknown", reason: parsed.reason ?? "unknown" };
  return { outcome: parsed.result ? "fired" : "quiet" };
}

export async function refuseOverThreshold(
  list: readonly Threshold[],
  facts: Facts,
  say: (t: Threshold, vars: ReturnType<typeof factVars>) => Promise<Outcome>,
): Promise<void> {
  const vars = factVars({ ...facts, open_missions: facts.open_missions + 1 });
  for (const t of list) {
    let r: Outcome;
    try {
      r = await say(t, vars);
    } catch (error) {
      r = { outcome: "unknown", reason: (error as Error).message };
    }
    if (r.outcome === "unknown") throw new Refused("policy", `threshold ${t.id} can't be evaluated: ${r.reason}`);
    if (r.outcome !== "quiet") throw new Refused("policy", `this would violate threshold ${t.id}`);
  }
}

export type EvaluateThreshold = (
  block: { kind: "threshold"; code: string },
  input: { bars?: unknown; vars?: Record<string, unknown>; inputs?: unknown },
) => Promise<Outcome>;

export const evaluateThreshold: EvaluateThreshold = async (block, input) => composerThreshold(block.code, input.vars ?? {});

const COMPILE_ERRORS = ["it doesn't parse", "no matching overload", "undeclared reference", "no fact ", "it answered", "wasn't", "it calls "] as const;

export function thresholdCompiles(code: string): boolean {
  const r = composerThreshold(code, { open_missions: 0, fills: 0, realized: {} });
  return r.outcome !== "unknown" || !COMPILE_ERRORS.some((prefix) => (r.reason ?? "").startsWith(prefix));
}
