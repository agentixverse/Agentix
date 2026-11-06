import { join } from "node:path";
import { Agent, type ToolsInput } from "@mastra/core/agent";
import { LibSQLStore } from "@mastra/libsql";
import { Memory } from "@mastra/memory";
import type { Model } from "./model";

// One way to run an agent (docs/concepts/agents.mdx#what-an-agent-is): what it listens to is the
// role's, and everything else is here. One model budget per role caps how much it can run: past it
// or with the model down, nothing moves on, so it looks again later, and what it was asked waits safely.

const HOUR_MS = 3_600_000;

export type Said = { text: string } | { reason: string };
export type Run = { role: string; sectorId: number; instructions: string; conversation: string; message: string; tools?: ToolsInput; steps?: number };

export function createRunner(deps: { model: Model | null; dataDir: string; budgetPerHour?: number }) {
  const budget = deps.budgetPerHour ?? 120;
  const memory = deps.model ? new Memory({ storage: new LibSQLStore({ id: "agentix-memory", url: `file:${join(deps.dataDir, "memory.db")}` }) }) : null;
  const spent = new Map<string, number[]>();
  return {
    available: () => memory !== null,
    /** Null means it wasn't run: no budget left this hour, so it stays where it is. */
    async run(r: Run): Promise<Said | null> {
      const key = `${r.role}:${r.sectorId}`;
      const recent = (spent.get(key) ?? []).filter((at) => Date.now() - at < HOUR_MS);
      if (recent.length >= budget) return null;
      spent.set(key, [...recent, Date.now()]);
      try {
        const agent = new Agent({ id: r.role, name: r.role, instructions: r.instructions, model: deps.model!, memory: memory! });
        const answer = await agent.generate(r.message, { memory: { thread: r.conversation, resource: `sector:${r.sectorId}` }, ...(r.tools ? { toolsets: { work: r.tools } } : {}), maxSteps: r.steps ?? 6 });
        return { text: answer.text.trim() || "(nothing to say)" };
      } catch (error) {
        return { reason: (error as Error).message.slice(0, 300) };
      }
    },
  };
}
export type Runner = ReturnType<typeof createRunner>;
