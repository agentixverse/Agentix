// Agentix is local-first. Mastra reports usage to a third party unless told not to, so this is
// set before any agent exists. It is read when an event would be sent, so here is early enough.
process.env.MASTRA_TELEMETRY_DISABLED = "1";

import type { ModelConfig } from "../infrastructure/config";

/** The model as Mastra takes it: a router string, or an OpenAI-compatible endpoint. */
export type Model = string | { id: `${string}/${string}`; url?: string; apiKey?: string };

export const toModel = (m: ModelConfig): Model | null => (m === null ? null : m.url || m.apiKey ? m : m.id);
