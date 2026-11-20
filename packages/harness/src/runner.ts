import { generateText, Output, stepCountIs, tool, type ModelMessage, type ToolSet } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

// One runner for every agent (build plan 6.7b, decision 29): calls the model through the AI SDK
// directly, keeps one hourly model budget per role, and builds no local memory database.

const HOUR_MS = 3_600_000;

export type ModelSpec = { id: string; url: string; apiKey?: string };
export type RunnerToolCall = { toolName: string; input: unknown; output?: unknown };
export type Said = { text: string; toolCalls?: RunnerToolCall[] } | { reason: string };
export type Run = {
  role: string;
  sectorId: number;
  instructions: string;
  messages: ModelMessage[];
  tools?: ToolSet;
  steps?: number;
  abortSignal?: AbortSignal;
};

export { tool, stepCountIs, type ToolSet, type ModelMessage };

export function createRunner(deps: { model: ModelSpec | null; budgetPerHour?: number }) {
  const budget = deps.budgetPerHour ?? 120;
  const spent = new Map<string, number[]>();
  const languageModel = deps.model
    ? createOpenAICompatible({
        name: "agentix",
        baseURL: deps.model.url,
        supportsStructuredOutputs: true,
        ...(deps.model.apiKey ? { apiKey: deps.model.apiKey } : {}),
      }).chatModel(deps.model.id)
    : null;

  return {
    available: () => languageModel !== null,
    /** Null means it wasn't run: no budget left this hour, so it stays where it is. */
    async run(r: Run): Promise<Said | null> {
      if (!languageModel) return { reason: "no model is set" };
      const key = `${r.role}:${r.sectorId}`;
      const recent = (spent.get(key) ?? []).filter((at) => Date.now() - at < HOUR_MS);
      if (recent.length >= budget) return null;
      spent.set(key, [...recent, Date.now()]);
      try {
        const answer = await generateText({
          model: languageModel,
          system: r.instructions,
          messages: r.messages,
          ...(r.tools && Object.keys(r.tools).length ? { tools: r.tools, stopWhen: stepCountIs(r.steps ?? 6) } : {}),
          ...(r.abortSignal ? { abortSignal: r.abortSignal } : {}),
        });
        const toolCalls: RunnerToolCall[] = answer.steps.flatMap((step) =>
          step.toolCalls.map((call, idx) => ({
            toolName: call.toolName,
            input: call.input,
            output: step.toolResults[idx]?.output,
          }))
        );
        return { text: answer.text.trim() || "(nothing to say)", ...(toolCalls.length ? { toolCalls } : {}) };
      } catch (error) {
        return { reason: (error as Error).message.slice(0, 300) };
      }
    },
    async judge<T>(r: { instructions: string; prompt: string; schema: Parameters<typeof Output.object<T>>[0]["schema"]; tools?: ToolSet; steps?: number; abortSignal?: AbortSignal }): Promise<T | null> {
      if (!languageModel) return null;
      const answer = await generateText({
        model: languageModel,
        system: r.instructions,
        prompt: r.prompt,
        output: Output.object({ schema: r.schema }),
        ...(r.tools && Object.keys(r.tools).length ? { tools: r.tools, stopWhen: stepCountIs(r.steps ?? 4) } : {}),
        ...(r.abortSignal ? { abortSignal: r.abortSignal } : {}),
      });
      return answer.output;
    },
  };
}

export type Runner = ReturnType<typeof createRunner>;
