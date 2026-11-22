// Zero-copy symlinked threads directory cache for Tier 2b and Tier 3 tests.
// Avoids repeating `cpSync(threads, tmp)` (~1.8 MB × 350+ boots) when tests only read releases.
import { cpSync, existsSync, mkdtempSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const REPO_ROOT = join(import.meta.dir, "../../..");
export const SHIPPED_THREADS = join(REPO_ROOT, "threads");
export const FIXTURES_DIR = import.meta.dir;

export type ThreadBundleName =
  | "shipped"
  | "fault-threads"
  | "paper-threads"
  | "parity-threads"
  | "ledger-threads"
  | "quote-threads"
  | "rule-threads";

const cache = new Map<string, string>();

function dirFor(bundle: ThreadBundleName): string {
  return bundle === "shipped" ? SHIPPED_THREADS : join(FIXTURES_DIR, bundle);
}

/**
 * Returns a cached read-only directory containing symlinks to every thread in `bundles`.
 * Later bundles in the list override earlier ones on name collision.
 */
export function threadsBundle(bundles: readonly ThreadBundleName[] = ["shipped"]): string {
  const key = `${tmpdir()}::${bundles.join("+")}`;
  const hit = cache.get(key);
  if (hit && existsSync(hit)) return hit;

  const dir = mkdtempSync(join(tmpdir(), "agx-tb-"));
  const seen = new Set<string>();
  // Apply in reverse so later bundles win on duplicate names.
  for (const b of [...bundles].reverse()) {
    const src = dirFor(b);
    if (!existsSync(src)) continue;
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      if (!entry.isDirectory() || seen.has(entry.name)) continue;
      seen.add(entry.name);
      symlinkSync(join(src, entry.name), join(dir, entry.name), "dir");
    }
  }
  cache.set(key, dir);
  return dir;
}

/**
 * Returns a fresh writable copy of `bundles` for tests that mutate release files on disk
 * (e.g., byte-tamper or release-swap tests).
 */
export function writableThreadsDir(bundles: readonly ThreadBundleName[] = ["shipped"]): string {
  const dir = mkdtempSync(join(tmpdir(), "agx-tw-"));
  for (const b of bundles) {
    const src = dirFor(b);
    if (existsSync(src)) cpSync(src, dir, { recursive: true });
  }
  return dir;
}
