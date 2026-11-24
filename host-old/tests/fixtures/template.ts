// One way for every test to get a template version (10.1e): save a native strategy file. A template is its file,
// checked by the composer at save; nothing saves a placeholder blocks template just to get a version_id.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Host = { call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }> };
export type Saved = { id: number; version_id: number; hash: string; state: "draft" | "ready" };

let n = 0;
const cmd = () => `tpl-${process.pid}-${Date.now().toString(36)}-${(n++).toString(36)}`;

/** The native strategy files the tests share, by name: host-old/tests/fixtures/strategies/<name>.json. */
const STRATEGIES = join(import.meta.dir, "strategies");
export const strategy = (name: string): any => JSON.parse(readFileSync(join(STRATEGIES, `${name}.json`), "utf8"));

/**
 * Saves `file` as a template and answers what the route answered. A refusal comes back as it is (status and
 * body), so a test about the save itself (refused by name, idempotent on its command) reads it directly.
 */
export async function saveTemplate(h: Host, file: unknown, opts: { name?: string; command_id?: string } = {}) {
  const text = typeof file === "string" ? file : JSON.stringify(file);
  return h.call("POST", "/templates", { command_id: opts.command_id ?? cmd(), name: opts.name ?? "T", file: text });
}

// One saved version per host and file text: most tests only need *a* version to deploy their file under.
const cache = new WeakMap<Host, Map<string, Promise<Saved>>>();

/** A template version holding `file`, saved once per host. It throws if the save is refused, naming why. */
export async function template(h: Host, file: unknown, name = "T"): Promise<Saved> {
  const text = typeof file === "string" ? file : JSON.stringify(file);
  let mine = cache.get(h);
  if (!mine) cache.set(h, (mine = new Map()));
  let saved = mine.get(text);
  if (!saved) {
    saved = saveTemplate(h, text, { name }).then((r) => {
      if (r.status >= 300 || typeof r.body?.version_id !== "number") throw new Error(`template refused (${r.status}): ${JSON.stringify(r.body)}`);
      return r.body as Saved;
    });
    saved.catch(() => mine!.delete(text));
    mine.set(text, saved);
  }
  return saved;
}

/** Deploys `file` under its own template version: the one shape every deploy takes once the legacy path is gone (Q2). */
export async function deployFile(h: Host, file: any, where: { orb_id?: number; sector_id?: number; lanes?: Record<string, number> }, extra: Record<string, unknown> = {}) {
  const t = await template(h, file);
  return h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, file: JSON.stringify(file), ...where, ...extra });
}

/**
 * A copy of a shared strategy with its trade connection pointed at another thread and list (what start-trade.ts does to
 * one-trade.json today). Data and bar rooms written `{assets}` follow the list on their own.
 */
export function on(file: any, thread: string, assets: readonly string[], via = "venue") {
  const copy = structuredClone(file);
  copy.connections[via].trade = thread;
  copy.connections[via].assets = [...assets];
  for (const c of Object.values<any>(copy.connections)) if (typeof c.room === "string" && c.room.startsWith("market.")) {
    c.room = c.room.replace(/^market\.[^.]+\./, `market.${thread}.`);
    if (Array.isArray(c.assets)) c.assets = [[...assets]];
  }
  return copy;
}

/**
 * A copy of a shared strategy whose entry (`t_buy`) buys `units` of the base coin: the size a test's trade names. The
 * shared files buy 0.1, the size the studio's own runs use; a test sized in whole units passes its own.
 */
export function withQty(file: any, units: number | string) {
  const copy = structuredClone(file);
  const visit = (n: any): void => {
    if (n?.id === "t_buy") n.fields.qty = { cel: String(units) };
    for (const c of n?.children ?? []) visit(c);
  };
  visit(copy.tree);
  return copy;
}

/**
 * A copy of a shared strategy run at another interval: its own bar room (`bars`) and how often it explores. The shared
 * files run at 1m; a bar room it reads besides its own (`bars_<interval>`) keeps its interval.
 */
export function atInterval(file: any, interval: string) {
  const copy = structuredClone(file);
  if (copy.connections.bars?.room) copy.connections.bars.room = copy.connections.bars.room.replace(/\.bar\.[^.]+$/, `.bar.${interval}`);
  if (copy.explore?.every) copy.explore.every = interval;
  return copy;
}
