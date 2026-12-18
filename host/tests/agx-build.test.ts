import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildThread } from "../src/agx/build";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function thread(worker: string, hosts: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "agx-build-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "worker.ts"), worker);
  writeFileSync(
    join(dir, "agx.json"),
    JSON.stringify({
      name: "tiny",
      version: "0.1.0",
      author: "test",
      display_name: "Tiny",
      description: "A minimal thread for agx build tests.",
      categories: ["indicators"],
      license: "MIT",
      offline: hosts.length === 0,
      hosts,
      permissions: [],
      capabilities: {},
    }),
  );
  return dir;
}

const CLEAN = `import { serve } from "agentix:thread";\nexport default serve({ tools: { ping: async () => ({ ok: true }) } });\n`;

describe("agx build", () => {
  test("a minimal thread builds to logic/worker.js with no blocking flags", async () => {
    const dir = thread(CLEAN);
    const res = await buildThread(dir);
    expect(res.outPath).toBe(join(dir, "logic", "worker.js"));
    const out = readFileSync(res.outPath, "utf8");
    expect(out).toContain("agentix:thread"); // kept external, not bundled
    expect(out).toContain("ping");
    expect(res.blockingFlags).toEqual([]);
    expect(res.rawBytes).toBeGreaterThan(0);
  });

  test("eval and an undeclared origin are blocking; a declared origin is not", async () => {
    const dir = thread(
      `export default { a: (s: string) => eval(s), b: () => fetch("https://evil.example.com/x"), c: () => fetch("https://api.ok.com/y") };\n`,
      ["https://api.ok.com"],
    );
    const res = await buildThread(dir);
    expect(res.blockingFlags).toContain("logic/worker.js: eval");
    expect(res.blockingFlags).toContain("logic/worker.js: undeclared address https://evil.example.com");
    expect(res.blockingFlags.some((f) => f.includes("api.ok.com"))).toBe(false);
  });

  test("harmless library doc URLs are stripped, not flagged", async () => {
    const dir = thread(`export const help = "see https://viem.sh/docs/x";\n`);
    const res = await buildThread(dir);
    expect(readFileSync(res.outPath, "utf8")).not.toContain("viem.sh");
    expect(res.blockingFlags).toEqual([]);
  });

  test("an existing logic/*.wasm is preserved byte for byte", async () => {
    const dir = thread(CLEAN);
    mkdirSync(join(dir, "logic"));
    // A wasm whose bytes happen to spell an undeclared URL: binary is not scanned as code.
    const wasm = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...new TextEncoder().encode("https://x.example.org"), 255, 7]);
    writeFileSync(join(dir, "logic", "fiber.wasm"), wasm);
    const res = await buildThread(dir);
    expect(new Uint8Array(readFileSync(join(dir, "logic", "fiber.wasm")))).toEqual(wasm);
    expect(res.blockingFlags).toEqual([]);
  });

  test("a manifest the registry refuses stops the build before bundling", async () => {
    const dir = thread(CLEAN, ["https://api.ok.com/path"]);
    await expect(buildThread(dir)).rejects.toThrow();
  });

  test("a worker importing ./fiber_wasm.js and ./fiber_wasm_bg.wasm builds with both kept external", async () => {
    // Neither file exists at build time: the Modal build drops them into logic/, where workerd loads them by name.
    const dir = thread(
      `import * as fiber from "./fiber_wasm.js";\nimport wasm from "./fiber_wasm_bg.wasm";\nexport default { boot: () => fiber.initSync({ module: wasm }) };\n`,
    );
    const res = await buildThread(dir);
    const out = readFileSync(res.outPath, "utf8");
    expect(out).toMatch(/from\s*"\.\/fiber_wasm\.js"/);
    expect(out).toMatch(/from\s*"\.\/fiber_wasm_bg\.wasm"/);
    expect(res.blockingFlags).toEqual([]);
  });

  test("missing src/worker.ts is an error", async () => {
    const dir = thread(CLEAN);
    rmSync(join(dir, "src", "worker.ts"));
    await expect(buildThread(dir)).rejects.toThrow(/missing entry file/);
  });
});
