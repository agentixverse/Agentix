// The deploy-time check (build plan 6.8b, Q1): the composer's `composer_check`, run in
// Bun. The module imports nothing, so one instance serves every check in this process.
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";

const fn = <F>() => z.custom<F>((f) => typeof f === "function");
// The module's exports, checked once when it loads: its memory and the three calls the host makes.
const Exports = z.object({
  memory: z.instanceof(WebAssembly.Memory),
  composer_alloc: fn<(len: number) => number>(),
  composer_free: fn<(ptr: number, len: number) => void>(),
  composer_check: fn<(filePtr: number, fileLen: number, surfacePtr: number, surfaceLen: number) => bigint>(),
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
