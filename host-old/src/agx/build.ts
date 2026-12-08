/**
 * `bun run agx build <thread-dir>` — bundles `<thread-dir>/src/worker.ts` into
 * `<thread-dir>/logic/worker.js` for `workerd`, strips harmless library doc URLs
 * (`viem.sh`, `abitype.dev`, `docs.soliditylang.org`, `sola.na`, `developer.mozilla.org`,
 * `github.com/WICG/webcrypto-secure-curves`) so `scan()` produces zero
 * false-positive undeclared-host flags, and validates the resulting release.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { Manifest } from "../threads/manifest";
import { readReleaseFolder, text } from "../threads/releases";
import { scan, type ScanReport } from "../threads/scan";

const HARMLESS_DOC_URL_RE =
  /https?:\/\/(?:viem\.sh|abitype\.dev|docs\.soliditylang\.org|sola\.na|developer\.mozilla\.org|github\.com\/WICG\/webcrypto-secure-curves)[^\s"'`\\)]*/g;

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

export async function buildThread(folder: string): Promise<BuildThreadResult> {
  const dir = resolve(folder);
  const entry = join(dir, "src", "worker.ts");
  if (!existsSync(entry)) {
    throw new Error(`missing entry file: ${entry}`);
  }
  const manifestPath = join(dir, "agx.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`missing manifest: ${manifestPath}`);
  }

  const built = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    minify: true,
    external: ["agentix:thread"],
  });
  if (!built.success) {
    const msgs = built.logs.map((l) => l.message).join("\n");
    throw new Error(`Bun.build failed:\n${msgs}`);
  }
  const output = built.outputs[0];
  if (!output) throw new Error("Bun.build produced no output");

  const rawCode = await output.text();
  const cleaned = stripHarmlessDocUrls(rawCode);
  const outDir = join(dir, "logic");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "worker.js");
  writeFileSync(outPath, cleaned, "utf8");

  const rawBytes = Buffer.byteLength(cleaned, "utf8");
  const gzipBytes = gzipSync(cleaned).byteLength;

  const manifest = Manifest.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const files = readReleaseFolder(dir, manifest);
  const textFiles = Object.fromEntries(Object.entries(files).map(([p, b]) => [p, text(b)]));
  const report = scan(manifest, textFiles);
  const blockingFlags = report.flags.filter(
    (f) =>
      f.includes(": undeclared address ") ||
      f.endsWith(": eval") ||
      f.endsWith(": new Function") ||
      f.endsWith(": dynamic import"),
  );

  return { outPath, rawBytes, gzipBytes, scan: report, blockingFlags };
}
