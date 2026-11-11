/**
 * What a thread may be read for (docs/reference/threads/gateway.mdx). The declared surface is the
 * whole surface: a read comes from a capability, by the spec's table, or from the manifest's
 * `reads`, and what a thread lists at runtime changes nothing (from the old app's
 * `authorizeThreadTools`). Its manifest is pinned by hash, so it can't change after install.
 */
import type { Manifest } from "./manifest";

export type Read = {
  /** Part of the tool's name, so it says which read this is. */
  name: string;
  template: string;
  description: string;
  /** Arguments that must be given. A template's path parts always must. */
  required?: string[];
  /** The values an argument can take, when the manifest says. */
  oneOf?: Record<string, string[]>;
};

const STANDARD: { when: (c: Manifest["capabilities"]) => boolean; read: (c: Manifest["capabilities"]) => Read }[] = [
  {
    when: (c) => !!c.market_data?.intervals?.length,
    read: (c) => ({
      name: "bars",
      template: "market://{+assets}/ohlc{?interval,from,to}",
      description: "Closed bars, oldest first, for a list of assets given as its parts, such as binance:ETH/binance:USDT: [time, open, high, low, close, volume]. from and to are epoch ms.",
      required: ["interval", "from", "to"],
      oneOf: { interval: c.market_data!.intervals! },
    }),
  },
  { when: (c) => !!c.market_data?.quotes, read: () => ({ name: "quote", template: "market://{+assets}/quote{?at,size}", description: "The best bid and ask." }) },
  { when: (c) => !!c.market_data?.depth, read: () => ({ name: "depth", template: "market://{+assets}/depth", description: "The order book." }) },
  { when: (c) => !!c.market_data?.marks, read: () => ({ name: "mark", template: "market://{+assets}/mark{?at}", description: "The venue's mark and index price." }) },
  { when: (c) => !!c.market_data?.funding, read: () => ({ name: "funding", template: "market://{+assets}/funding{?from,to}", description: "Funding: past and next." }) },
  { when: (c) => !!c.instruments, read: () => ({ name: "instruments", template: "instruments://", description: "Everything this thread trades, each with its list of assets and its rules." }) },
  { when: (c) => !!c.instruments, read: () => ({ name: "instrument", template: "instruments://{+assets}", description: "One list of assets and its rules, or null if there is none." }) },
  { when: (c) => !!(c.trade || c.transfer), read: () => ({ name: "action", template: "status://action/{id}", description: "Where one action stands at the venue." }) },
  { when: (c) => !!c.statement, read: () => ({ name: "statement", template: "statement://orb{?after}", description: "What the venue says this orb's account holds, and what moved." }) },
];

/** Everything this thread can be read for. */
export function readsOf(m: Manifest): Read[] {
  const c = m.capabilities;
  return [
    ...STANDARD.filter((s) => s.when(c)).map((s) => s.read(c)),
    ...(c.data?.topics ?? []).map((t) => ({
      name: `data_${t.name.replaceAll("-", "_")}`,
      template: `data://${t.name}{?from,to}`,
      description: `Items on ${t.name}, in the order they became known. from and to are epoch ms.`,
      required: ["from", "to"],
    })),
    ...(m.reads ?? []).map((r) => ({ name: r.name, template: r.uri_template, description: r.description })),
  ];
}

const PART = /\{(\+?)([a-z_]+)\}/g;
const QUERY = /\{\?([a-z_,]+)\}$/;
const escape = (literal: string) => literal.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** A template's path parts, then its query's names. */
export function argumentsOf(template: string): { path: string[]; query: string[] } {
  return { path: [...template.matchAll(PART)].map((m) => m[2]!), query: QUERY.exec(template)?.[1]!.split(",") ?? [] };
}

/** Whether this uri is what this template describes. A query name the template doesn't have isn't. */
export function matches(template: string, uri: string): boolean {
  const { query } = argumentsOf(template);
  const [path, asked] = [uri.split("?")[0]!, uri.includes("?") ? uri.slice(uri.indexOf("?") + 1) : null];
  const pattern = template
    .replace(QUERY, "")
    .split(/(\{\+?[a-z_]+\})/)
    .map((piece) => (piece.startsWith("{+") ? ".+" : piece.startsWith("{") ? "[^/?]+" : escape(piece)))
    .join("");
  if (!new RegExp(`^${pattern}$`).test(path)) return false;
  return asked === null || [...new URLSearchParams(asked).keys()].every((k) => query.includes(k));
}

export const declared = (m: Manifest, uri: string): Read | null => readsOf(m).find((r) => matches(r.template, uri)) ?? null;

/** The uri for these arguments. A `+` part keeps its slashes, as a list of assets' parts do. */
export function expand(template: string, args: Record<string, unknown>): string {
  const q = argumentsOf(template).query.filter((k) => args[k] !== undefined);
  const path = template.replace(QUERY, "").replace(PART, (_all, plus: string, name: string) => {
    const value = String(args[name]);
    return plus ? value.split("/").map(encodeURIComponent).join("/") : encodeURIComponent(value);
  });
  return q.length ? `${path}?${q.map((k) => `${k}=${encodeURIComponent(String(args[k]))}`).join("&")}` : path;
}

/** What a paper entry answers on any thread, whatever its manifest says. */
export const MONEY_READS: Read[] = [
  { name: "statement", template: "statement://orb{?after}", description: "What this orb's simulated account holds, and what moved." },
  { name: "action", template: "status://action/{id}", description: "Where one action stands." },
];
