import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Config = { dataDir: string; threadsDir: string; port: number; drainMs: number };

// Anchored to this file, not the cwd: the old app opened a brand-new empty database whenever
// it was started from the wrong folder, and everything then "worked".
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function integer(name: string, raw: string | undefined, fallback: number, min: number, max: number) {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${raw}"`);
  }
  return n;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  return {
    dataDir: env.AGENTIX_DATA_DIR ? resolve(env.AGENTIX_DATA_DIR) : join(REPO_ROOT, ".data"),
    threadsDir: env.AGENTIX_THREADS_DIR ? resolve(env.AGENTIX_THREADS_DIR) : join(REPO_ROOT, "threads"),
    port: integer("AGENTIX_PORT", env.AGENTIX_PORT, 4848, 0, 65535),
    drainMs: integer("AGENTIX_DRAIN_MS", env.AGENTIX_DRAIN_MS, 10_000, 0, 600_000),
  };
}
