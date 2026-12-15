import type { AgentixStrategyFile } from "../types";

/**
 * What "+" opens: a strategy with nothing in it yet but its connectors (docs/reference/composer/uses-inputs-rooms.mdx).
 * `main` is bound to the orb you're on, so orders have somewhere to go; `indicators` to the indicators thread, if
 * installed. The tree is one empty line; the host's check says what is still missing (a description, a first step).
 */
export function blankStrategy(orbThread: string | undefined, hasIndicators: boolean): AgentixStrategyFile {
  return {
    agentix: 2,
    name: "untitled-strategy",
    directions: "",
    uses: {
      ...(orbThread ? { main: { orb: orbThread } } : {}),
      ...(hasIndicators ? { indicators: { thread: "indicators" } } : {}),
    },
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
