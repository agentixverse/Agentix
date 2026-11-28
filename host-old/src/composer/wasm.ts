// The deploy-time check (build plan 6.8b, Q1): the composer's `composer_check`, run in
// Bun. The module imports nothing, so one instance serves every check in this process.
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { Refused } from "../trading/engine";

const fn = <F>() => z.custom<F>((f) => typeof f === "function");
// The module's exports, checked once when it loads: its memory and the three calls the host makes.
const Exports = z.object({
  memory: z.instanceof(WebAssembly.Memory),
  composer_alloc: fn<(len: number) => number>(),
  composer_free: fn<(ptr: number, len: number) => void>(),
  composer_check: fn<(filePtr: number, fileLen: number, surfacePtr: number, surfaceLen: number) => bigint>(),
  composer_order_schema: fn<(surfacePtr: number, surfaceLen: number, tradePtr: number, tradeLen: number, modePtr: number, modeLen: number, orderTypePtr: number, orderTypeLen: number) => bigint>().optional(),
  composer_threshold: fn<(formulaPtr: number, formulaLen: number, factsPtr: number, factsLen: number) => bigint>(),
});
type Exports = z.infer<typeof Exports>;

let instance: Exports | null = null;

function loaded(): Exports {
  if (!instance) {
    const path = new URL("../../../packages/composer/dist/composer.wasm", import.meta.url);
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

/** What `composer_check` answers: whether the file passed, and why not. */
export const CheckAnswer = z.looseObject({ passed: z.unknown().optional(), refusals: z.array(z.looseObject({ reason: z.string().optional() })).optional() });

/** Runs `composer_check(file, surface)` and returns its parsed JSON. */
export function composerCheck(file: string, surface: string): unknown {
  const inst = loaded();
  const [filePtr, fileLen] = writeStr(inst, file);
  const [surfacePtr, surfaceLen] = writeStr(inst, surface);
  const out = readAnswer(inst, inst.composer_check(filePtr, fileLen, surfacePtr, surfaceLen));
  inst.composer_free(filePtr, fileLen);
  inst.composer_free(surfacePtr, surfaceLen);
  return out;
}

/** Runs `composer_order_schema(surface, trade, mode, orderType)` and returns its progressive sparse schema descriptor. */
export function composerOrderSchema(surface: string, trade: string, mode: string, orderType = ""): unknown {
  const inst = loaded();
  if (!inst.composer_order_schema) throw new Error("composer.wasm is missing composer_order_schema: run bun run build:composer");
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
// Thresholds through the composer's `threshold` call (build plan 6.10a, decision 30):
// what the Go CEL provided until it left, the composerCheck shape above not withstanding.
// `composer_threshold(formula, facts)` answers true, false, or can't say (cel rule 7):
// JSON `{result: true|false|"cant_say", reason?}` walked back here.
// No sandbox per key; one instance serves every ask in this process.
//
// Types carried from the old step/blocks machinery: `Outcome` is what any caller of
// `evaluateThreshold` reads; `Threshold`/`Facts` are the sector policy shape.
export type Outcome = { outcome: "fired" | "quiet" | "unknown"; reason?: string; value?: number };
export type Threshold = { id: string; code: string; effect: "reduce" | "flatten" };
export type Facts = { open_missions: number; fills: number; realized: Record<string, string> };

/** What a threshold sees: the sector's facts, as numbers. Money is whole units per asset, never added across assets. */
export const factVars = (f: Facts) => ({
  open_missions: f.open_missions,
  fills: f.fills,
  realized: Object.fromEntries(Object.entries(f.realized).map(([asset, amount]) => [asset, Number(amount)])),
});

type ThresholdResult = { result: true | false | "cant_say"; reason?: string };
const ThresholdAnswer = z.object({ result: z.union([z.boolean(), z.literal("cant_say")]), reason: z.string().optional() });

/** Runs `composer_threshold(formula, facts)` and maps the answer onto an `Outcome`. A formula
 * that can't compile, names a fact nobody gave, or crashes at run time (1 / 0) all answer
 * `cant_say` in Rust: here they are `unknown`, and callers treat unknown as violated. */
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

/** The door's threshold check: a threshold on what is known before the trade, read as if this
 * one had opened. A crash counts as violated. */
export async function refuseOverThreshold(list: readonly Threshold[], facts: Facts, say: (t: Threshold, vars: ReturnType<typeof factVars>) => Promise<Outcome>) {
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

/** The evaluate shape trading, the thresholds runner and the replay hand the composer.
 * Not the whole `Evaluate` (the old sandbox answered bars too) — the composer's
 * `threshold` only sees a formula and its facts. */
export type EvaluateThreshold = (block: { kind: "threshold"; code: string }, input: { bars?: unknown; vars?: Record<string, unknown>; inputs?: unknown }) => Promise<Outcome>;

export const evaluateThreshold: EvaluateThreshold = async (block, input) => composerThreshold(block.code, input.vars ?? {});

// Compile-time cant_say reasons: a formula that can't be compiled, as opposed to one that
// compiles but crashes when run (1 / 0) or reads facts it doesn't have at run time. The door
// treats those crashes as violations; a policy write treats them as fine — they come to
// cant_say with a run-time reason, which these prefixes tell apart from parse/overload:
const COMPILE_ERRORS = ["it doesn't parse", "no matching overload", "undeclared reference", "no fact ", "it answered", "wasn't", "it calls "] as const;

/** Whether a policy write can accept this formula: it must compile. Run-time failures are
 * still refused when they happen, with `threshold <id> can't be evaluated` (decision 30). */
export function thresholdCompiles(code: string): boolean {
  const r = composerThreshold(code, { open_missions: 0, fills: 0, realized: {} });
  return r.outcome !== "unknown" || !COMPILE_ERRORS.some((prefix) => (r.reason ?? "").startsWith(prefix));
}
