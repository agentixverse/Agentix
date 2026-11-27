import type { ModelSpec } from "@agentix/harness";
import type { ModelConfig } from "../infrastructure/config";

export type Model = ModelSpec;

const OPENAI_URL = "https://api.openai.com/v1";

function normalizeBaseUrl(raw: string): string {
  return raw
    .trim()
    .replace(/\/+(chat\/completions|responses)\/?$/i, "")
    .replace(/\/+$/, "");
}

/** Maps config's `provider/model` into an OpenAI-compatible endpoint spec. */
export function toModel(m: ModelConfig): Model | null {
  if (m === null) return null;
  const url = normalizeBaseUrl(m.url ?? OPENAI_URL);
  const slash = m.id.indexOf("/");
  const id = slash > 0 ? m.id.slice(slash + 1) : m.id;
  return {
    id,
    url,
    ...(m.apiKey ? { apiKey: m.apiKey } : {}),
  };
}
