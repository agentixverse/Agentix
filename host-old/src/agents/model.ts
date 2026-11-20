import type { ModelSpec } from "@agentix/harness";
import type { ModelConfig } from "../infrastructure/config";

export type Model = ModelSpec;

const OPENAI_URL = "https://api.openai.com/v1";

/** Maps config's `provider/model` into an OpenAI-compatible endpoint spec. */
export function toModel(m: ModelConfig): Model | null {
  if (m === null) return null;
  const url = m.url ?? OPENAI_URL;
  const id = m.url ? m.id : m.id.slice(m.id.indexOf("/") + 1);
  return {
    id,
    url,
    ...(m.apiKey ? { apiKey: m.apiKey } : {}),
  };
}
