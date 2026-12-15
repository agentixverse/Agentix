import type { AgentixStrategyFile } from "../types";

/**
 * What "+" opens: a strategy with nothing in it yet (docs/reference/composer/uses-inputs-rooms.mdx): no connectors,
 * inputs or rooms, and one empty line of steps. You add each from the Setup card; the host's check says what is
 * still missing (a description, a connector, a first step).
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
