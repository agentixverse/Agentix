import { describe, expect, test } from "bun:test";
import { Manifest } from "../src/threads/manifest";
import { scan } from "../src/registry/scan";

const manifest = Manifest.parse({
  name: "tiny",
  version: "0.1.0",
  author: "test",
  display_name: "Tiny",
  description: "A minimal thread for scan tests.",
  categories: ["indicators"],
  license: "MIT",
  offline: false,
  hosts: ["https://api.ok.com"],
  permissions: [],
  capabilities: {},
});

// What an install does to a release: every file decoded as text (registry/releases.ts `admit`).
const asText = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const wasm = asText(
  new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...new TextEncoder().encode("https://x.example.org eval( import( new Function("), 255]),
);

describe("scan() and compiled wasm", () => {
  test("logic/*.wasm is skipped and reported, with no false flags", () => {
    const r = scan(manifest, { "logic/fiber_wasm_bg.wasm": wasm, "logic/worker.js": "export default {}" });
    expect(r.flags).toEqual([]);
    expect(r.skipped).toEqual(["logic/fiber_wasm_bg.wasm"]);
    expect(r.not_checked.some((n) => n.includes("wasm"))).toBe(true);
  });

  test("logic/*.js is still scanned for eval, new Function, dynamic import and undeclared addresses", () => {
    const js = 'eval(a); new Function("x"); import("y"); fetch("https://evil.example.com/x"); fetch("https://api.ok.com/y")';
    const r = scan(manifest, { "logic/worker.js": js, "logic/fiber_wasm_bg.wasm": wasm });
    expect(r.flags).toEqual([
      "logic/worker.js: eval",
      "logic/worker.js: new Function",
      "logic/worker.js: dynamic import",
      "logic/worker.js: undeclared address https://evil.example.com",
    ]);
  });

  test("a .wasm name only counts at the end of the path", () => {
    const r = scan(manifest, { "logic/fake.wasm.js": "eval(x)" });
    expect(r.flags).toEqual(["logic/fake.wasm.js: eval"]);
    expect(r.skipped).toBeUndefined();
  });

  test("shown-only files are still skipped as before", () => {
    const r = scan(manifest, { "README.md": "https://evil.example.com eval(", "logic/worker.js": "1" });
    expect(r.flags).toEqual([]);
    expect(r.skipped).toEqual(["README.md"]);
  });
});
