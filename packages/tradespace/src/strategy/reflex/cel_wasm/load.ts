/**
 * The typed way in to cel_wasm: start the module once, then check a block against its kind, or evaluate it on the bar that has just closed.
 *
 * Owns:    —
 * Offers:  load, wasmFile, CelWasm, BlockKind, Bar, Report, Answer
 * Asks:    ./dist/wasm_exec.js and ./dist/cel_wasm.wasm, written by make.sh (bun run build:cel)
 * Spec:    docs/concepts/strategies.mdx#a-block
 * Spec:    context/build-plan.md (S1: how it was chosen and measured)
 * Status:  built (2.3)
 */
import "./dist/wasm_exec.js";

export type BlockKind = "probe" | "condition" | "stop" | "target" | "auto_exit" | "threshold";
/** As the thread spec gives a bar. */
export type Bar = [t: number, open: number, high: number, low: number, close: number, volume: number];
export type Report = { ok: boolean; errors?: string[]; returns?: string; warm_up: number; inputs?: string[]; nodes: number; cost?: [number, number] };
/** Too few bars, or a block that fails its checks, is unknown: never false. */
export type Answer = { check: Report; value?: boolean | number; unknown?: string };
export type CelWasm = {
  check(kind: BlockKind, source: string): Report;
  evaluate(kind: BlockKind, source: string, bars: Bar[], vars?: Record<string, unknown>): Answer;
};

// Set by the module once it has started (main.go); answers are JSON strings.
declare global {
  var celCheck: ((kind: string, source: string) => string) | undefined;
  var celEvaluate: ((kind: string, source: string, bars: string, vars: string) => string) | undefined;
  var celReady: boolean | undefined;
  var Go: new () => { importObject: Parameters<typeof WebAssembly.instantiate>[1]; run(instance: WebAssembly.Instance): Promise<void> };
}

/** Where the built module is, for a runtime that reads it from disk (Bun). workerd imports it as a module instead. */
export const wasmFile = new URL("./dist/cel_wasm.wasm", import.meta.url);

let started: Promise<CelWasm> | undefined;

/** Starts the module once per isolate, from its compiled module (workerd) or its bytes (Bun). */
export function load(wasm: WebAssembly.Module | ArrayBuffer | Uint8Array): Promise<CelWasm> {
  started ??= (async () => {
    const go = new Go();
    const instance =
      wasm instanceof WebAssembly.Module ? await WebAssembly.instantiate(wasm, go.importObject) : (await WebAssembly.instantiate(wasm, go.importObject)).instance;
    void go.run(instance);
    while (!globalThis.celReady) await new Promise((r) => setTimeout(r, 0));
    const check = globalThis.celCheck;
    const evaluate = globalThis.celEvaluate;
    if (!check || !evaluate) throw new Error("cel_wasm started without its functions");
    return {
      check: (kind, source) => {
        const report: Report = JSON.parse(check(kind, source));
        return report;
      },
      evaluate: (kind, source, bars, vars = {}) => {
        const answer: Answer = JSON.parse(evaluate(kind, source, JSON.stringify(bars), JSON.stringify(vars)));
        return answer;
      },
    };
  })();
  return started;
}
