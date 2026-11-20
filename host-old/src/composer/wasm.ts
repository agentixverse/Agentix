// The deploy-time check (build plan 6.8b, Q1): the composer's `composer_check`, run in
// Bun. The module imports nothing, so one instance serves every check in this process.
import { existsSync, readFileSync } from "node:fs";

let instance: WebAssembly.Instance | null = null;

function loaded(): WebAssembly.Instance {
  if (!instance) {
    const path = new URL("../../../packages/composer/dist/composer.wasm", import.meta.url);
    if (!existsSync(path)) throw new Error(`composer.wasm is missing at ${path}: run bun run build:composer`);
    instance = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(path)), {});
  }
  return instance;
}

function writeStr(inst: WebAssembly.Instance, s: string): [number, number] {
  const bytes = new TextEncoder().encode(s);
  const alloc = inst.exports.composer_alloc as (len: number) => number;
  const ptr = alloc(bytes.length);
  new Uint8Array((inst.exports.memory as WebAssembly.Memory).buffer).set(bytes, ptr);
  return [ptr, bytes.length];
}

function readAnswer(inst: WebAssembly.Instance, r: bigint): unknown {
  const ptr = Number(r >> 32n);
  const len = Number(r & 0xffffffffn);
  const text = new TextDecoder().decode(new Uint8Array((inst.exports.memory as WebAssembly.Memory).buffer, ptr, len));
  (inst.exports.composer_free as (ptr: number, len: number) => void)(ptr, len);
  return JSON.parse(text);
}

/** Runs `composer_check(file, surface)` and returns its parsed JSON. */
export function composerCheck(file: string, surface: string): unknown {
  const inst = loaded();
  const [filePtr, fileLen] = writeStr(inst, file);
  const [surfacePtr, surfaceLen] = writeStr(inst, surface);
  const check = inst.exports.composer_check as (filePtr: number, fileLen: number, surfacePtr: number, surfaceLen: number) => bigint;
  const out = readAnswer(inst, check(filePtr, fileLen, surfacePtr, surfaceLen));
  (inst.exports.composer_free as (ptr: number, len: number) => void)(filePtr, fileLen);
  (inst.exports.composer_free as (ptr: number, len: number) => void)(surfacePtr, surfaceLen);
  return out;
}
