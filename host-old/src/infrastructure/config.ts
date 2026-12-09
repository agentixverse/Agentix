import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseMasterKey } from "../sandbox/secrets";

/** The model agents think with. Unset means no agent runs: a scout that is on says no to everything. */
export type ModelConfig = { id: `${string}/${string}`; url?: string; apiKey?: string } | null;
export type Config = {
  dataDir: string;
  threadsDir: string;
  hostname?: string;
  port: number;
  drainMs: number;
  model: ModelConfig;
  scoutMs: number;
  devMode: boolean;
  masterKey?: string | null;
  demoMaxTrades?: number | null;
};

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

function optionalInteger(name: string, raw: string | undefined, min: number, max: number): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${raw}"`);
  }
  return n;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const masterKey = env.AGENTIX_MASTER_KEY?.trim() || null;
  if (masterKey) parseMasterKey(masterKey);
  return {
    dataDir: env.AGENTIX_DATA_DIR ? resolve(env.AGENTIX_DATA_DIR) : join(REPO_ROOT, ".data"),
    threadsDir: env.AGENTIX_THREADS_DIR ? resolve(env.AGENTIX_THREADS_DIR) : join(REPO_ROOT, "threads"),
    hostname: env.AGENTIX_HOST?.trim() || "127.0.0.1",
    port: integer("AGENTIX_PORT", env.AGENTIX_PORT, 4848, 0, 65535),
    drainMs: integer("AGENTIX_DRAIN_MS", env.AGENTIX_DRAIN_MS, 10_000, 0, 600_000),
    model: model(env),
    scoutMs: integer("AGENTIX_SCOUT_MS", env.AGENTIX_SCOUT_MS, 10_000, 100, 60_000),
    devMode: env.AGENTIX_DEV_MODE === "1",
    masterKey,
    demoMaxTrades: optionalInteger("AGENTIX_DEMO_MAX_TRADES", env.AGENTIX_DEMO_MAX_TRADES, 1, 1_000_000),
  };
}

// `provider/model` router string: `openai/<model>` maps to https://api.openai.com/v1 with OPENAI_API_KEY;
// any other provider requires AGENTIX_MODEL_URL (and optional AGENTIX_MODEL_KEY) as an OpenAI-compatible endpoint.
function model(env: Record<string, string | undefined>): ModelConfig {
  const id = env.AGENTIX_MODEL?.trim();
  if (!id) return null;
  if (!/^[^/\s]+\/\S+$/.test(id)) throw new Error(`AGENTIX_MODEL must be provider/model, got "${id}"`);
  const url = env.AGENTIX_MODEL_URL;
  const provider = id.slice(0, id.indexOf("/"));
  if (!url && provider !== "openai") {
    throw new Error(`AGENTIX_MODEL provider "${provider}" requires AGENTIX_MODEL_URL`);
  }
  return {
    id: id as `${string}/${string}`,
    ...(url ? { url } : {}),
    ...(env.AGENTIX_MODEL_KEY ? { apiKey: env.AGENTIX_MODEL_KEY } : !url && env.OPENAI_API_KEY ? { apiKey: env.OPENAI_API_KEY } : {}),
  };
}
