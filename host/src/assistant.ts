import { z } from "zod";
import type { AgentixStrategyFile } from "@agentix/harness";

// The client describes the selection. Balances, deployments, limits and mission
// history always come from the active sector on the host.
export const Question = z.object({
  sectorId: z.string().regex(/^\d+$/),
  prompt: z.string().trim().min(1).max(1500),
  view: z.enum(["home", "board", "composer", "orbs", "journal", "threads", "guards"]),
  tab: z.string().max(64).optional(),
  panel: z.string().max(32).optional(),
  selectedStep: z.string().max(250).optional(),
  orbId: z.string().regex(/^\d+$/).optional(),
  strategyId: z.number().int().positive().optional(),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4000) })).max(12).default([]),
  // A draft may have unsaved changes. Only pass the fields needed to explain it.
  draft: z.object({
    name: z.string().max(200),
    directions: z.string().max(4000).optional(),
    inputs: z.record(z.string(), z.object({ default: z.unknown().optional() })).optional(),
    tree: z.record(z.string(), z.unknown()),
  }).optional(),
  backtest: z.object({
    days: z.number().int(), totalReturnPct: z.number(), maxDrawdownPct: z.number(), feesUsd: z.number(),
    trades: z.number(), winRatePct: z.number(), benchmarkReturnPct: z.number().optional(), roundTrips: z.number().optional(),
  }).optional(),
});

export type QuestionInput = z.input<typeof Question>;

export function strategyContext(file: AgentixStrategyFile | NonNullable<QuestionInput["draft"]>, selectedStep?: string) {
  const rules: Record<string, unknown>[] = [];
  let selected: Record<string, unknown> | undefined;
  function visit(value: unknown, depth = 0) {
    if (!value || typeof value !== "object" || depth > 40) return;
    const node = value as Record<string, unknown>;
    const { id, title, kind, tool, if: condition, on } = node;
    const step = { id, title, kind, tool, condition, on };
    if (selectedStep && selectedStep === id) selected = { ...step, values: node.values, input: node.input };
    if (rules.length < 32) rules.push(step);
    for (const branch of [node.children, node.then, node.else]) {
      if (Array.isArray(branch)) for (const child of branch) visit(child, depth + 1);
    }
  }
  visit(file.tree);
  return {
    name: file.name,
    directions: file.directions,
    inputs: Object.fromEntries(Object.entries(file.inputs ?? {}).map(([k, v]) => [k, v.default])),
    selectedStep, selected, rules,
  };
}
