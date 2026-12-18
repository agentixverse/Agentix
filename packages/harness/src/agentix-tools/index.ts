import { HarnessRegistry } from "../durable/registry";
import type { HookDef } from "../durable/types";
import type { AgentixDomainPorts } from "./ports";
import { createAgentixPromptSections } from "./prompts";
import { assertSafeRegistryToolName } from "./security";
import { createAgentixTools, type AgentixToolsOptions } from "./tools";

export * from "./ports";
export * from "./security";
export * from "./composer-ref";
export * from "./indicators";
export * from "./tools";
export * from "./prompts";

export interface AgentixRegistryOptions extends AgentixToolsOptions {
  hooks?: readonly HookDef[];
}

/**
 * Assemble a complete, role-scoped `HarnessRegistry` with all Agentix domain tools
 * and prompt sections. Enforces the positive security allowlist at registration time.
 */
export function createAgentixHarnessRegistry(
  ports: AgentixDomainPorts,
  options?: AgentixRegistryOptions,
): HarnessRegistry {
  const registry = new HarnessRegistry();

  for (const tool of createAgentixTools(ports, options)) {
    assertSafeRegistryToolName(tool.name);
    registry.registerTool(tool);
  }

  for (const section of createAgentixPromptSections(ports)) {
    registry.registerSection(section);
  }

  if (options?.hooks) {
    for (const hook of options.hooks) {
      registry.registerHook(hook);
    }
  }

  return registry;
}
