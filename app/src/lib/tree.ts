import type { AgentixNode, AgentixStrategyFile } from "../types";

/**
 * Hand edits to a strategy's tree (docs/reference/composer/blocks/overview.mdx): 5 groups (line, if, all, race,
 * watch) and 4 leaves (wait, let, set, call). Every function returns a new file; the host checks the result.
 */

export type Kind = AgentixNode["kind"];

/** The kinds, in the order the "add a step" menu offers them, with what each does in plain words. */
export const KINDS: { kind: Kind; label: string; hint: string }[] = [
  { kind: "wait", label: "Wait until", hint: "Pause until a condition is true" },
  { kind: "call", label: "Do something", hint: "Place an order or use a tool" },
  { kind: "let", label: "Name a value", hint: "Work out a number once and name it" },
  { kind: "set", label: "Update a value", hint: "Change something this strategy tracks" },
  { kind: "if", label: "If / else", hint: "Take one path or the other" },
  { kind: "line", label: "Steps in order", hint: "A group that runs one step after another" },
  { kind: "race", label: "First to happen wins", hint: "Run several; the first to finish wins" },
  { kind: "all", label: "All at once", hint: "Run several side by side" },
  { kind: "watch", label: "Watch for changes", hint: "Re-run its steps each time something changes" },
];

export const GROUP_KINDS: Kind[] = ["line", "all", "race", "watch", "if"];
export const isGroup = (n: AgentixNode) => GROUP_KINDS.includes(n.kind);

/** The lists of steps a node holds: `children`, or an if's `then` and `else`. */
function lists(n: AgentixNode): AgentixNode[][] {
  if (n.kind === "if") return [n.then, ...(n.else ? [n.else] : [])];
  if ("children" in n) return [n.children];
  return [];
}

function every(n: AgentixNode, out: AgentixNode[] = []): AgentixNode[] {
  out.push(n);
  for (const l of lists(n)) for (const k of l) every(k, out);
  return out;
}

/** A node and the list that holds it (undefined for the root). */
export function find(tree: AgentixNode, id: string): { node: AgentixNode; list?: AgentixNode[]; index: number } | null {
  if (tree.id === id) return { node: tree, index: -1 };
  for (const l of lists(tree)) {
    for (let i = 0; i < l.length; i++) {
      if (l[i]!.id === id) return { node: l[i]!, list: l, index: i };
      const deeper = find(l[i]!, id);
      if (deeper) return deeper;
    }
  }
  return null;
}

/** An id no other node has: the kind, then the lowest free number (ids match ^[a-z][a-z0-9_-]*$). */
export function freshId(tree: AgentixNode, kind: Kind): string {
  const used = new Set(every(tree).map((n) => n.id));
  for (let i = 1; ; i++) if (!used.has(`${kind}_${i}`)) return `${kind}_${i}`;
}

/** A new block of a kind, with its required fields present but empty, so the check says what to fill in. */
export function newNode(tree: AgentixNode, kind: Kind): AgentixNode {
  const id = freshId(tree, kind);
  switch (kind) {
    case "wait":
      return { id, kind, if: "" };
    case "let":
      return { id, kind, values: { value: "" } };
    case "set":
      return { id, kind, values: {} };
    case "call":
      return { id, kind, tool: "", input: {} };
    case "if":
      return { id, kind, if: "", then: [] };
    case "watch":
      return { id, kind, on: "", children: [] };
    default:
      return { id, kind, children: [] };
  }
}

const edit = (file: AgentixStrategyFile, fn: (tree: AgentixNode) => void): AgentixStrategyFile => {
  const next = structuredClone(file);
  fn(next.tree);
  return next;
};

/** Put `node` right after `id` in the same list; after the root means at the end of the root's steps. */
export function addAfter(file: AgentixStrategyFile, id: string, node: AgentixNode): AgentixStrategyFile {
  return edit(file, (tree) => {
    const at = find(tree, id);
    if (!at) return;
    if (!at.list) {
      lists(tree)[0]?.push(node);
      return;
    }
    at.list.splice(at.index + 1, 0, node);
  });
}

/** Put `node` at the end of a group's steps (an if's `then`, or its `else` when `branch` says so). */
export function addInside(file: AgentixStrategyFile, id: string, node: AgentixNode, branch: "then" | "else" = "then"): AgentixStrategyFile {
  return edit(file, (tree) => {
    const at = find(tree, id);
    if (!at) return;
    const n = at.node;
    if (n.kind === "if") {
      if (branch === "else") (n.else ??= []).push(node);
      else n.then.push(node);
    } else if ("children" in n) n.children.push(node);
  });
}

export function remove(file: AgentixStrategyFile, id: string): AgentixStrategyFile {
  return edit(file, (tree) => {
    const at = find(tree, id);
    if (at?.list) at.list.splice(at.index, 1);
  });
}

/** One place up or down within its own list. */
export function move(file: AgentixStrategyFile, id: string, by: -1 | 1): AgentixStrategyFile {
  return edit(file, (tree) => {
    const at = find(tree, id);
    if (!at?.list) return;
    const to = at.index + by;
    if (to < 0 || to >= at.list.length) return;
    const [n] = at.list.splice(at.index, 1);
    at.list.splice(to, 0, n!);
  });
}

/** Swap a node for a changed copy of itself (same place, children kept as the copy has them). */
export function replace(file: AgentixStrategyFile, id: string, node: AgentixNode): AgentixStrategyFile {
  return edit(file, (tree) => {
    const at = find(tree, id);
    if (!at) return;
    if (!at.list) {
      Object.keys(tree).forEach((k) => delete (tree as unknown as Record<string, unknown>)[k]);
      Object.assign(tree, node);
      return;
    }
    at.list[at.index] = node;
  });
}

/** Where a node sits in its list: can it go up, down? */
export function position(tree: AgentixNode, id: string): { first: boolean; last: boolean; root: boolean } {
  const at = find(tree, id);
  if (!at?.list) return { first: true, last: true, root: true };
  return { first: at.index === 0, last: at.index === at.list.length - 1, root: false };
}
