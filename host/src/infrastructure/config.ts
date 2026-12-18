import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type ReasoningEffort = "minimal" | "low" | "medium" | "high";
export type ModelConfig = { id: `${string}/${string}`; url?: string; apiKey?: string; reasoningEffort?: ReasoningEffort } | null;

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
  requireToken: boolean;
  apiToken?: string;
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
  const rawId = env.AGENTIX_MODEL?.trim();
  const customUrl = env.AGENTIX_MODEL_URL?.trim();
  const openaiBaseUrl = env.OPENAI_BASE_URL?.trim();
  const url = customUrl || openaiBaseUrl || undefined;
  const customKey = env.AGENTIX_MODEL_KEY?.trim();
  const openaiKey = env.OPENAI_API_KEY?.trim();
  const apiKey = customKey || openaiKey || undefined;

  // Match @agentix/harness loadModelConfig:
  // - AGENTIX_MODEL_URL (+ optional AGENTIX_MODEL_KEY / OPENAI_API_KEY; keyless local endpoints allowed)
  // - AGENTIX_MODEL + (OPENAI_API_KEY | AGENTIX_MODEL_KEY | custom/openai URL)
  if (!rawId && !customUrl) return null;
  if (!rawId && customUrl && !apiKey && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(customUrl)) {
    // Allow keyless local endpoints OR AGENTIX_MODEL_URL + key
    if (!customKey && !openaiKey) {
      // Still allow any explicit AGENTIX_MODEL_URL (e.g. Ollama/vLLM on LAN/container)
    }
  }

  let normalizedId: `${string}/${string}`;
  if (!rawId) {
    normalizedId = "openai/gpt-4o-mini";
  } else if (rawId.includes("/")) {
    if (!/^[^/\s]+\/\S+$/.test(rawId)) {
      throw new Error(`AGENTIX_MODEL must be provider/model, got "${rawId}"`);
    }
    normalizedId = rawId as `${string}/${string}`;
  } else if (url) {
    normalizedId = `openai/${rawId}`;
  } else {
    throw new Error(`AGENTIX_MODEL must be provider/model, got "${rawId}"`);
  }

  const provider = normalizedId.slice(0, normalizedId.indexOf("/"));
  if (!url && provider !== "openai") {
    throw new Error(`AGENTIX_MODEL provider "${provider}" requires AGENTIX_MODEL_URL`);
  }
  const rawEffort = env.AGENTIX_MODEL_EFFORT?.trim().toLowerCase();
  const reasoningEffort =
    rawEffort === "minimal" || rawEffort === "low" || rawEffort === "medium" || rawEffort === "high"
      ? rawEffort
      : undefined;
  return {
    id: normalizedId,
    ...(url ? { url } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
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
    requireToken: env.AGENTIX_REQUIRE_TOKEN === "1",
    ...(env.AGENTIX_API_TOKEN?.trim() ? { apiToken: env.AGENTIX_API_TOKEN.trim() } : {}),
    defaultStartingUsdc: env.AGENTIX_STARTING_USDC?.trim() || "10000",
  };
}
