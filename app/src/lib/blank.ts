import type { AgentixStrategyFile } from "../types";

/**
 * What "+" opens: a strategy with nothing in it yet (docs/reference/composer/uses-inputs-rooms.mdx): no handles in uses,
 * inputs or rooms, and one empty line of steps. You add each from the Setup card; the host's check says what is
 * still missing (a description, a first step).
 */
export function blankStrategy(): AgentixStrategyFile {
  return {
    agentix: 2,
    name: "untitled-strategy",
    directions: "",
    uses: {},
    inputs: {},
    tree: { id: "root", kind: "line", children: [] },
  };
}

/**
 * First-class incomplete draft check matching the host's draft revision contract:
 * a draft with an empty root line or empty directions is editable in Tree/JSON
 * without pretending to be deploy-ready or forcing a fabricated summary graph.
 */
export function isIncompleteDraft(strategy: AgentixStrategyFile | null | undefined): boolean {
  if (!strategy || typeof strategy !== "object" || !strategy.tree) return true;
  if (strategy.tree.kind === "line" && (!Array.isArray(strategy.tree.children) || strategy.tree.children.length === 0)) {
    return true;
  }
  return typeof strategy.directions !== "string" || strategy.directions.trim().length === 0;
}

export function newOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `op-${crypto.randomUUID()}`;
  }
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function newDraftId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `draft-${crypto.randomUUID()}`;
  }
  return `draft-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A name from what someone typed: lower case, words joined by hyphens, as strategy files name themselves. */
export function slugName(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "untitled-strategy"
  );
}
