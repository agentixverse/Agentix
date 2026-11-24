// Runs every strategy case through the built module, not only natively.
// proves: composer/strategy-file.3, composer/strategy-file.4, composer/strategy-file.5
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const WASM = join(import.meta.dir, "../../composer/dist/composer.wasm");
const CASES = join(import.meta.dir, "../cases");

// The steps whose checks `check` makes now, as in packages/composer/tests/cases.rs.
const BUILT = ["6.4a", "6.3", "6.4b", "6.6b"];

type Case = { name: string; strategy: unknown; refused_by?: string; step?: string };

function loadWasm() {
  if (!existsSync(WASM)) {
    throw new Error(`missing ${WASM}: run bun run build:composer`);
  }
  const bytes = readFileSync(WASM);
  const module = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(module);
  expect(imports).toEqual([]);
  const instance = new WebAssembly.Instance(module, {});
  return instance.exports as Record<string, any>;
}

describe("the strategy cases through the built module", () => {
  test("every strategy-*.json case gives through composer_check what cargo test expects", () => {
    const exports = loadWasm();
    const memory = exports.memory as WebAssembly.Memory;
    const enc = new TextEncoder();
    const dec = new TextDecoder();

    const take = (result: bigint): string => {
      const ptr = Number(result >> 32n);
      const len = Number(result & 0xffffffffn);
      const text = dec.decode(new Uint8Array(memory.buffer, ptr, len));
      exports.composer_free(ptr, len);
      return text;
    };

    const check = (file: string, surface: string): any => {
      const parts = [file, surface].map((text) => {
        const bytes = enc.encode(text);
        const ptr = exports.composer_alloc(bytes.length);
        new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
        return { ptr, len: bytes.length };
      });
      const result = exports.composer_check(...parts.flatMap((p) => [p.ptr, p.len])) as bigint;
      for (const p of parts) exports.composer_free(p.ptr, p.len);
      return JSON.parse(take(result));
    };

    const files = [...new Glob("strategy-*.json").scanSync(CASES)]
      // A file of strategies to check: strategy-tie.json (9.4b) is a replay's scenario, with no strategy to check (as cases.rs).
      .filter((f) => (JSON.parse(readFileSync(join(CASES, f), "utf8")) as { strategy?: unknown }[]).every((c) => c.strategy !== undefined))
      .sort();
    expect(files).toEqual([
      "strategy-breakout-fifty.json",
      "strategy-news-exit.json",
      "strategy-regime-switch.json",
      "strategy-trend-trade.json",
    ]);
    let n = 0;
    const wrong: string[] = [];
    for (const file of files) {
      const cases = JSON.parse(readFileSync(join(CASES, file), "utf8")) as Case[];
      for (const c of cases) {
        n += 1;
        const answer = check(JSON.stringify((c as any).strategy), "{}");
        const refused = (c as any).refused_by === "schema" || ((c as any).step && BUILT.includes((c as any).step));
        if (answer.passed === refused) {
          wrong.push(`${file}: ${(c as any).name}: ${JSON.stringify(answer)}`);
        }
      }
    }
    expect(n).toBeGreaterThanOrEqual(33);
    expect(wrong).toEqual([]);
  });
});
