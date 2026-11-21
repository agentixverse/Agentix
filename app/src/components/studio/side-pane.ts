/**
 * The block side pane's static read (9.2e M2), the same five things the
 * scout's `read` tool gives: fields, properties, store, directions, and the
 * last trace lines. Everything except the trace is computable from the file
 * plus the check answer's `names` (typed paths) — no runtime needed. The
 * trace lines are the mission journal's block.* entries (the journal is the
 * runtime's durable account of a block: `content.block` is the block's
 * NUMBER, `content.id` its stable id); a draft that never ran has none, and
 * the pane says so instead of inventing one.
 */
import { stringLeaves } from "./fns";

export interface TraceLine {
  type: string;
  at: number;
  text: string;
}

export interface SidePaneData {
  number: string;
  title: string;
  type: string;
  fields: Record<string, string>;
  properties: Record<string, unknown>;
  directions: string;
  store: string[];
  trace: TraceLine[];
}

type Node = Record<string, unknown> & { id?: string };

/**
 * Shape the side pane's read. `names` is the check answer's typed-path map
 * (its keys). `journal` rows are raw journal entries ({ type, at, content }),
 * richest first or last — we sort ours.
 */
export function sidePaneData(
  node: unknown,
  number: string,
  names: string[] | Record<string, unknown>,
  journal: Array<{ type?: string; at?: number; content?: Record<string, unknown> }>,
): SidePaneData {
  const n = (node ?? {}) as Node & { title?: string; type?: string; directions?: string };

  const fields: Record<string, string> = {};
  for (const leaf of stringLeaves(n)) {
    if (leaf.path[0] === "id") continue;
    fields[leaf.path.join(".")] = leaf.value;
  }

  const properties: Record<string, unknown> = {};
  for (const key of ["bound", "via", "pass", "notify", "tools"]) {
    if (n[key] !== undefined) properties[key] = n[key];
  }

  // Store is the block's own typed paths: names under `<number>.store.`.
  const nameList = Array.isArray(names) ? names : Object.keys(names);
  const store = nameList
    .filter((name) => name.startsWith(`${number}.store.`))
    .map((name) => name.slice(number.length + ".store.".length));

  const trace: TraceLine[] = [];
  for (const row of journal) {
    if (!row || typeof row.type !== "string" || !row.type.startsWith("block.")) continue;
    const content = (row.content ?? {}) as Record<string, unknown>;
    if (content.block !== number) continue;
    const extra =
      typeof content.title === "string" ? ` — ${content.title}`
      : typeof content.to === "string" ? ` (${content.to})`
      : typeof (content.error as { message?: string } | undefined)?.message === "string" ? ` — ${(content.error as { message: string }).message}`
      : "";
    trace.push({ type: row.type, at: typeof row.at === "number" ? row.at : 0, text: `${row.type}${extra}` });
  }
  trace.sort((a, b) => a.at - b.at);

  return {
    number,
    title: typeof n.title === "string" ? n.title : "",
    type: typeof n.type === "string" ? n.type : "group",
    fields,
    properties,
    directions: typeof n.directions === "string" ? n.directions : "",
    store,
    trace: trace.slice(-16),
  };
}
