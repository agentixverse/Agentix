/**
 * harness's public surface: the agents, calling models through the AI SDK (build plan decision 29), so no agent code reaches the money code.
 *
 * Owns:    —
 * Offers:  createRunner, Runner, Run, Said, ModelSpec, tool, stepCountIs, ToolSet, ModelMessage
 * Asks:    kernel; the AI SDK; ports.ts, which host fills in
 * Was:     interfaces/neural/index.ts (the Mastra instance and both agents)
 * Status:  built (6.7b)
 */
export {
  createRunner,
  stepCountIs,
  tool,
  type ModelMessage,
  type ModelSpec,
  type Run,
  type Runner,
  type RunnerToolCall,
  type Said,
  type ToolSet,
} from "./runner";
