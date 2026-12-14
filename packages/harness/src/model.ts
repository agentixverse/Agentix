import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

export interface ModelConfig {
  providerName: string;
  modelId: string;
  baseURL: string;
  apiKey: string;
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

  if (customUrl && customKey) {
    return {
      providerName: "agentix-custom",
      modelId: explicitModel || DEFAULT_MODEL_ID,
      baseURL: customUrl,
      apiKey: customKey,
    };
  }

  if (explicitModel && openaiKey) {
    return {
      providerName: "agentix-openai",
      modelId: explicitModel,
      baseURL: customUrl || openaiBaseUrl || DEFAULT_OPENAI_BASE_URL,
      apiKey: openaiKey,
    };
  }

  return null;
}

/**
 * Instantiate an AI SDK LanguageModel for a single bounded turn.
 */
export function createLanguageModel(config: ModelConfig): LanguageModel {
  const provider = createOpenAICompatible({
    name: config.providerName,
    baseURL: config.baseURL,
    apiKey: config.apiKey,
  });
  return provider.chatModel(config.modelId);
}
