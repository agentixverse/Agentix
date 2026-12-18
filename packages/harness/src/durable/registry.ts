import type { AgentRole, HookDef, PromptSection, ToolDef } from "./types";

/**
 * Role-scoped registry enforcing a positive allowlist on BOTH tool declaration
 * and tool invocation.
 */
export class HarnessRegistry {
  private readonly tools = new Map<string, ToolDef<any, any, any>>();
  private readonly sections: PromptSection[] = [];
  private readonly hooks: HookDef[] = [];

  registerTool<TInput, TStructured, TDetails>(
    tool: ToolDef<TInput, TStructured, TDetails>,
  ): this {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered`);
    }
    this.tools.set(tool.name, tool);
    return this;
  }

  registerSection(section: PromptSection): this {
    this.sections.push(section);
    return this;
  }

  registerHook(hook: HookDef): this {
    this.hooks.push(hook);
    return this;
  }

  /** Positive allowlist for model tool declarations. */
  getToolsForRole(role: AgentRole): ToolDef<any, any, any>[] {
    const out: ToolDef<any, any, any>[] = [];
    for (const tool of this.tools.values()) {
      if (tool.roles.includes(role)) {
        out.push(tool);
      }
    }
    return out;
  }

  /** Positive allowlist re-checked on every tool invocation. */
  resolveTool(role: AgentRole, name: string): ToolDef<any, any, any> | undefined {
    const tool = this.tools.get(name);
    if (!tool) return undefined;
    return tool.roles.includes(role) ? tool : undefined;
  }

  getSectionsForRole(role: AgentRole): PromptSection[] {
    return this.sections.filter((s) => !s.roles || s.roles.includes(role));
  }

  getHooksForRole(role: AgentRole): HookDef[] {
    return this.hooks.filter((h) => !h.roles || h.roles.includes(role));
  }
}
