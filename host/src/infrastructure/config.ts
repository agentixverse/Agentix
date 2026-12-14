import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type ModelConfig = { id: `${string}/${string}`; url?: string; apiKey?: string } | null;

export type Config = {
  dataDir: string;
  threadsDir: string;
  templatesDir: string;
  appDistDir: string;
  hostname: string;
  port: number;
  drainMs: number;
  model: ModelConfig;
  devMode: boolean;
  defaultStartingUsdc: string;
};

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function integer(name: string, raw: string | undefined, fallback: number, min: number, max: number) {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${raw}"`);
  }
  return n;
}

function model(env: Record<string, string | undefined>): ModelConfig {
  const id = env.AGENTIX_MODEL?.trim();
  if (!id) return null;
  if (!/^[^/\s]+\/\S+$/.test(id)) throw new Error(`AGENTIX_MODEL must be provider/model, got "${id}"`);
  const url = env.AGENTIX_MODEL_URL?.trim();
  const provider = id.slice(0, id.indexOf("/"));
  if (!url && provider !== "openai") {
    throw new Error(`AGENTIX_MODEL provider "${provider}" requires AGENTIX_MODEL_URL`);
  }
  const apiKey = env.AGENTIX_MODEL_KEY?.trim() || (!url ? env.OPENAI_API_KEY?.trim() : undefined);
  return {
    id: id as `${string}/${string}`,
    ...(url ? { url } : {}),
    ...(apiKey ? { apiKey } : {}),
  };
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  return {
    dataDir: env.AGENTIX_DATA_DIR ? resolve(env.AGENTIX_DATA_DIR) : join(REPO_ROOT, ".data"),
    threadsDir: env.AGENTIX_THREADS_DIR ? resolve(env.AGENTIX_THREADS_DIR) : join(REPO_ROOT, "threads"),
    templatesDir: env.AGENTIX_TEMPLATES_DIR ? resolve(env.AGENTIX_TEMPLATES_DIR) : join(REPO_ROOT, "templates"),
    appDistDir: env.AGENTIX_APP_DIST ? resolve(env.AGENTIX_APP_DIST) : join(REPO_ROOT, "app", "dist"),
    hostname: env.AGENTIX_HOST?.trim() || "127.0.0.1",
    port: integer("AGENTIX_PORT", env.AGENTIX_PORT, 4848, 0, 65535),
    drainMs: integer("AGENTIX_DRAIN_MS", env.AGENTIX_DRAIN_MS, 5_000, 0, 600_000),
    model: model(env),
    devMode: env.AGENTIX_DEV_MODE === "1",
    defaultStartingUsdc: env.AGENTIX_STARTING_USDC?.trim() || "10000",
  };
}
