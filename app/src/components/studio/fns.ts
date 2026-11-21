/**
 * The studio's pure file ops (9.2e M1).
 *
 * Every read here works on the file itself — no Composer knowledge beyond
 * the shape. The host owns the checking; the app only moves strings around
 * and rewrites the file through them, and the host's `check()` says whether
 * the result is a strategy.
 */

export type Json = unknown;

export interface Leaf {
  path: (string | number)[];
  value: string;
}

/** Every string leaf of a node, in file order. The block panel edits these. */
export function stringLeaves(node: unknown): Leaf[] {
  const out: Leaf[] = [];
  const walk = (v: unknown, path: (string | number)[]) => {
    if (typeof v === "string") return void out.push({ path, value: v });
    if (Array.isArray(v)) return void v.forEach((x, i) => walk(x, [...path, i]));
    if (v && typeof v === "object") return void Object.entries(v as Record<string, unknown>).forEach(([k, x]) => walk(x, [...path, k]));
  };
  walk(node, []);
  return out;
}

/** A copy of `file` with the value at `path` replaced, creating what is missing. */
export function setAtPath(file: unknown, path: (string | number)[], value: unknown): any {
  const clone = JSON.parse(JSON.stringify(file)) as any;
  let cur: any = clone;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i];
    const next = path[i + 1];
    if (cur[key] === undefined || typeof cur[key] !== "object" || cur[key] === null) {
      cur[key] = typeof next === "number" ? [] : {};
    }
    cur = cur[key];
  }
  cur[path[path.length - 1]] = value;
  return clone;
}

export interface TradeConnection {
  via: string;
  trade: string;
  assets: string[];
  hasSnap: boolean;
}

/** The file's trade connections, with whether each carries an `out` modifier at all. */
export function tradeConnectionsOf(file: { connections?: Record<string, unknown> }): TradeConnection[] {
  const out: TradeConnection[] = [];
  for (const [via, c] of Object.entries(file.connections ?? {})) {
    if (!c || typeof c !== "object" || !("trade" in (c as Record<string, unknown>))) continue;
    const assets = (c as { assets?: unknown }).assets;
    if (!Array.isArray(assets) || !assets.every((a) => typeof a === "string")) continue;
    const outMods = (c as { modifiers?: { out?: unknown[] } }).modifiers?.out;
    out.push({ via, trade: (c as { trade: string }).trade, assets: assets as string[], hasSnap: Array.isArray(outMods) && outMods.length > 0 });
  }
  return out;
}

/**
 * The snap-to-the-tick formula for a pair with this tick (decision 42, the
 * tutorial's shape). LITERALS baked in, never names: it typechecks against
 * any venue without the file needing an `instruments` connection, and the
 * app only writes it when the tick is known (an unknown tick means "" here,
 * never a guessed step).
 */
export function snapPriceFormula(tick: string): string {
  // A whole tick arrives as an integer literal ("1"); CEL arithmetic only
  // accepts (double, int) for comparisons, so a whole tick is written as a
  // double ("1.0") or the formula is refused at save.
  const t = /^\d+$/.test(tick) ? `${tick}.0` : tick;
  const snap = `double(int(data.trigger_price / ${t} + 0.999999999)) * ${t}`;
  const withTrigger = `{'side': data.side, 'type': data.type, 'qty': data.qty, 'trigger_price': ${snap}}`;
  const priceSnap = `double(int(data.price / ${t} + 0.999999999)) * ${t}`;
  const withBoth = `{'side': data.side, 'type': data.type, 'qty': data.qty, 'price': ${priceSnap}, 'trigger_price': ${snap}}`;
  const withLimit = `{'side': data.side, 'type': data.type, 'qty': data.qty, 'price': ${priceSnap}}`;
  // A plain limit order carries `price`, never `trigger_price` — and only when
  // it carries one at all: has() keeps an absent price passing through.
  return (
    `data.type == 'limit' ? (has(data.price) ? ${withLimit} : data) : ` +
    `data.type == 'stop_loss' ? ${withTrigger} : ` +
    `data.type == 'take_profit' ? ${withTrigger} : ` +
    `data.type == 'stop_loss_limit' ? ${withBoth} : ` +
    `data.type == 'take_profit_limit' ? ${withBoth} : data`
  );
}

/** The file JSON with `formula` appended to connection `via`'s `out` modifiers. */
export function withSnapModifier(fileText: string, via: string, formula: string): string {
  const file = JSON.parse(fileText) as any;
  const out = file.connections?.[via]?.modifiers?.out;
  const next = Array.isArray(out) ? [...out, formula] : [formula];
  return JSON.stringify(setAtPath(file, ["connections", via, "modifiers", "out"], next));
}
