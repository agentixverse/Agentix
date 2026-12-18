/**
 * `agx build <thread-dir>`: bundles `<thread-dir>/src/worker.ts` into `<thread-dir>/logic/worker.js`
 * for workerd, strips harmless library doc URLs so `scan()` raises no false undeclared-address
 * flags, then reads the folder the way an install does (`readReleaseFolder`) and runs the same
 * manifest rules (`Manifest`) and `scan()`. Only `logic/worker.js` is written: any other file in
 * `logic/` (a `.wasm`, a hand-written helper) is left as it is.
 *
 * Ported from agentix-full/host-old/src/agx/build.ts; registry paths are this repo's
 * (`@agentix/sandbox` exports `Manifest`, `readReleaseFolder`, `text`, `scan`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { Manifest, readReleaseFolder, scan, text, type ScanReport } from "@agentix/sandbox";

const HARMLESS_DOC_URL_RE =
  /https?:\/\/(?:viem\.sh|abitype\.dev|docs\.soliditylang\.org|sola\.na|developer\.mozilla\.org|github\.com\/WICG\/webcrypto-secure-curves)[^\s"'`\\)]*/g;

/**
 * The Fiber node's wasm-bindgen glue and wasm (deploy/modal/build_fiber.py), which the sandbox embeds from logic/
 * by file name: left as imports, never bundled. Bun's `external` list doesn't match relative specifiers, so a
 * resolver marks exactly these two.
 */
export const FIBER_MODULES = /^\.\/fiber_wasm(\.js|_bg\.wasm)$/;
const keepFiberExternal: Bun.BunPlugin = {
  name: "keep-fiber-external",
  setup(build) {
    build.onResolve({ filter: FIBER_MODULES }, (args) => ({ path: args.path, external: true }));
  },
};

export interface BuildThreadResult {
  outPath: string;
  rawBytes: number;
  gzipBytes: number;
  scan: ScanReport;
  blockingFlags: string[];
}

export function stripHarmlessDocUrls(code: string): string {
  return code.replace(HARMLESS_DOC_URL_RE, "");
}

/** The flags that stop a release: code that builds code, or talks to an address agx.json never named. */
export function isBlocking(flag: string): boolean {
  return (
    flag.includes(": undeclared address ") ||
    flag.endsWith(": eval") ||
    flag.endsWith(": new Function") ||
    flag.endsWith(": dynamic import")
  );
}

export async function buildThread(folder: string): Promise<BuildThreadResult> {
  const dir = resolve(folder);
  const entry = join(dir, "src", "worker.ts");
  if (!existsSync(entry)) throw new Error(`missing entry file: ${entry}`);
  const manifestPath = join(dir, "agx.json");
  if (!existsSync(manifestPath)) throw new Error(`missing manifest: ${manifestPath}`);
  // Rules first: a manifest the registry would refuse isn't worth bundling.
  const manifest = Manifest.parse(JSON.parse(readFileSync(manifestPath, "utf8")));

  const built = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    minify: true,
    external: ["agentix:thread"],
    plugins: [keepFiberExternal],
  });
  if (!built.success) throw new Error(`Bun.build failed:\n${built.logs.map((l) => l.message).join("\n")}`);
  const output = built.outputs.find((o) => o.kind === "entry-point") ?? built.outputs[0];
  if (!output) throw new Error("Bun.build produced no output");

  const cleaned = stripHarmlessDocUrls(await output.text());
  const outDir = join(dir, "logic");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "worker.js");
  writeFileSync(outPath, cleaned, "utf8");

  const files = readReleaseFolder(dir, manifest);
  // The same call an install makes (registry/releases.ts `admit`): `scan()` skips .wasm and shown-only files itself.
  const report = scan(manifest, Object.fromEntries(Object.entries(files).map(([p, b]) => [p, text(b)])));
  return {
    outPath,
    rawBytes: Buffer.byteLength(cleaned, "utf8"),
    gzipBytes: gzipSync(cleaned).byteLength,
    scan: report,
    blockingFlags: report.flags.filter(isBlocking),
  };
}
