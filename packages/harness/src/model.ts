import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

export type HarnessLanguageModel = LanguageModel;

export type ReasoningEffort = "minimal" | "low" | "medium" | "high";

export interface ModelConfig {
  providerName: string;
  modelId: string;
  baseURL: string;
  apiKey: string;
  reasoningEffort?: ReasoningEffort;
}

const VALID_EFFORTS = new Set<ReasoningEffort>(["minimal", "low", "medium", "high"]);

function parseEffort(raw: string | undefined): ReasoningEffort | undefined {
  const v = raw?.trim().toLowerCase();
  return v && VALID_EFFORTS.has(v as ReasoningEffort) ? (v as ReasoningEffort) : undefined;
}

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MODEL_ID = "gpt-4o-mini";

/**
 * Load OpenAI-compatible LLM configuration from environment variables.
 *
 * Supported combinations:
 * - `AGENTIX_MODEL` + `OPENAI_API_KEY` (optional `OPENAI_BASE_URL` / `AGENTIX_MODEL_URL`)
 * - `AGENTIX_MODEL_URL` + `AGENTIX_MODEL_KEY` (optional `AGENTIX_MODEL`)
 *
 * Returns `null` cleanly when unconfigured so the harness runs 100% offline.
 */
export function loadModelConfig(
  env: Record<string, string | undefined> = process.env,
): ModelConfig | null {
  const customUrl = env.AGENTIX_MODEL_URL?.trim();
  const customKey = env.AGENTIX_MODEL_KEY?.trim();
  const openaiKey = env.OPENAI_API_KEY?.trim();
  const openaiBaseUrl = env.OPENAI_BASE_URL?.trim();
  const explicitModel = env.AGENTIX_MODEL?.trim();
  const reasoningEffort = parseEffort(env.AGENTIX_MODEL_EFFORT);

  if (customUrl && customKey) {
    return {
      providerName: "agentix-custom",
      modelId: explicitModel || DEFAULT_MODEL_ID,
      baseURL: customUrl,
      apiKey: customKey,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };
  }

  if (explicitModel && openaiKey) {
    return {
      providerName: "agentix-openai",
      modelId: explicitModel,
      baseURL: customUrl || openaiBaseUrl || DEFAULT_OPENAI_BASE_URL,
      apiKey: openaiKey,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };
  }

  return null;
}

/**
 * Instantiate an AI SDK LanguageModel for a single bounded turn.
 */
export function createLanguageModel(config: ModelConfig): LanguageModel {
  const effort = config.reasoningEffort;
  const customFetch: typeof fetch | undefined = effort
    ? (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (init && typeof init.body === "string") {
          try {
            const parsed = JSON.parse(init.body) as Record<string, unknown>;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.reasoning_effort === undefined) {
              parsed.reasoning_effort = effort;
              return fetch(input, { ...init, body: JSON.stringify(parsed) });
            }
          } catch {
            // Non-JSON body: pass through untouched.
          }
        }
        return fetch(input, init);
      }) as typeof fetch
    : undefined;

  const provider = createOpenAICompatible({
    name: config.providerName,
    baseURL: config.baseURL,
    apiKey: config.apiKey,
    ...(customFetch ? { fetch: customFetch } : {}),
  });
  return provider.chatModel(config.modelId);
}
