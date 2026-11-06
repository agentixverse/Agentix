import type { Manifest } from "../threads/manifest";
import { DataItems } from "../threads/market";
import { z } from "zod";
import { Refusal } from "../tradespace/errors";
import type { Bar } from "./bars";
import type { Block, Entry, Read } from "./blocks";

// What a strategy needs (docs/concepts/strategies.mdx#what-a-block-needs-and-what-a-test-can-give).
// The checker reads what a block uses; a strategy only says what it can't: which topic a role is,
// and how a gate behaves in a test that can't give it. One table says who offers each input and
// whether it has a past, so a new kind of input is a new row and nothing else.

export const Need = z.strictObject({
  data: z.string().regex(/^[a-z0-9-]+$/).optional(),
  quotes: z.literal(true).optional(),
  bars: z.string().optional(),
  trade: z.strictObject({ order_types: z.array(z.enum(["market", "limit", "stop"])).optional(), sides: z.array(z.enum(["long", "short"])).optional() }).optional(),
  in_test: z.enum(["pass", "block"]).optional(),
});
export type Need = z.infer<typeof Need>;
export const Needs = z.record(z.string().regex(/^[a-z][a-z0-9_-]*$/), Need);
export type Needs = z.infer<typeof Needs>;

export type World = { market: Manifest | null; trade: Manifest["capabilities"]["trade"] | null; dataThreads: Manifest[] };
const topicOf = (m: Manifest, topic: string) => m.capabilities.data?.topics.find((t) => t.name === topic);

const INPUTS: Record<Read["kind"], { name(r: Read, n: Need | undefined): string; offered(r: Read, n: Need | undefined, w: World): boolean; hasPast(r: Read, n: Need | undefined, w: World): boolean }> = {
  bars: {
    name: (r) => `${r.interval} bars`,
    offered: (r, _n, w) => !!w.market?.capabilities.market_data?.intervals?.includes(r.interval!),
    hasPast: (_r, _n, w) => (w.market?.capabilities.market_data?.history_days ?? 0) > 0,
  },
  data: {
    name: (r, n) => `the ${n?.data ?? r.role} topic`,
    offered: (_r, n, w) => w.dataThreads.some((m) => topicOf(m, n!.data!)),
    // A topic with `history_days: 0` only exists live, as the thread spec says.
    hasPast: (_r, n, w) => w.dataThreads.some((m) => (topicOf(m, n!.data!)?.history_days ?? 0) > 0),
  },
  quote: {
    name: () => "a quote",
    offered: (_r, _n, w) => w.market?.capabilities.market_data?.quotes === true,
    // A quote is now. No thread serves a past one, so a test can't give it.
    hasPast: () => false,
  },
};

const needOf = (r: Read, needs: Needs): Need | undefined => {
  if (r.kind === "data") return needs[r.role!];
  if (r.kind === "quote") return Object.values(needs).find((n) => n.quotes);
  return Object.values(needs).find((n) => n.bars === r.interval);
};

const readsOf = (blocks: readonly Pick<Block, "name" | "reads">[], entry: Pick<Entry, "reads">) => [
  ...blocks.flatMap((b) => (b.reads ?? []).map((r) => ({ where: b.name, r, level: false }))),
  ...(entry.reads ?? []).map((r) => ({ where: "the entry", r, level: true })),
];

/** At save: a block can only read what its strategy declared, so nothing it needs is a surprise later. */
export function requireDeclared(blocks: readonly Pick<Block, "name" | "reads">[], entry: Pick<Entry, "reads">, needs: Needs) {
  for (const { where, r } of readsOf(blocks, entry)) {
    if (r.kind === "bars") continue; // named in the block, and nothing more to say
    const n = needOf(r, needs);
    if (r.kind === "data" && !n?.data) throw new Refusal(400, `${where} reads data("${r.role}", …), and needs has no ${r.role} with a data topic`);
    if (r.kind === "quote" && !n) throw new Refusal(400, `${where} reads a quote, and needs has nothing with quotes: true`);
  }
}

/** At deploy: every need is met by something in the sector, or it is refused by name. */
export function matchAtDeploy(blocks: readonly Pick<Block, "name" | "reads">[], entry: Pick<Entry, "reads" | "stop" | "side">, needs: Needs, w: World) {
  for (const { where, r } of readsOf(blocks, entry)) {
    const n = needOf(r, needs);
    if (!INPUTS[r.kind].offered(r, n, w)) throw new Refusal(400, `${where} needs ${INPUTS[r.kind].name(r, n)}, and nothing here offers it`);
  }
  const wanted = Object.entries(needs).flatMap(([role, n]) => (n.trade ? [{ role, ...n.trade }] : []));
  if (entry.stop) wanted.push({ role: "the entry's stop", order_types: ["stop"] });
  if (entry.side === "sell") wanted.push({ role: "a short entry", sides: ["short"] });
  for (const t of wanted) {
    for (const o of t.order_types ?? []) if (!w.trade?.order_types.includes(o)) throw new Refusal(400, `${t.role} needs ${o} orders, and the orb's thread doesn't declare them`);
    for (const s of t.sides ?? []) if (!w.trade?.sides.includes(s)) throw new Refusal(400, `${t.role} needs ${s}, and the orb's thread doesn't declare it`);
  }
}

/**
 * In a test: what can't be given is disarmed the way its need says. With nothing said, the test is
 * refused, since quietly passing would make it bolder than live. An entry's stop can't be disarmed:
 * there is no such trade.
 */
export function matchInTest(blocks: readonly Pick<Block, "name" | "reads">[], entry: Pick<Entry, "reads">, needs: Needs, w: World) {
  const disarmed: { block: string; in_test: "pass" | "block"; why: string }[] = [];
  for (const { where, r, level } of readsOf(blocks, entry)) {
    const n = needOf(r, needs);
    const input = INPUTS[r.kind];
    if (input.offered(r, n, w) && input.hasPast(r, n, w)) continue;
    const why = `${input.name(r, n)} has no past to replay`;
    if (level) throw new Refusal(400, `${where} reads ${input.name(r, n)}, and a test can't give it`);
    if (!n?.in_test) throw new Refusal(400, `${where} needs ${input.name(r, n)}, which a test can't give, and its need doesn't say in_test`);
    if (!disarmed.some((d) => d.block === where)) disarmed.push({ block: where, in_test: n.in_test, why });
  }
  return disarmed;
}

export type Item = { visible_at: number; fields: Record<string, number> };
// How far back the newest item is looked for, live and in a test, so both see the same.
export const DATA_WINDOW_MS = 7 * 86_400_000;
const MOST_PAGES = 1000;

/** A topic's items as they became known, oldest first, keeping only the numbers a block can read. */
export async function readData(read: (uri: string) => Promise<unknown>, topic: string, from: number, to: number): Promise<Item[]> {
  const items: Item[] = [];
  let at = from;
  for (let page = 0; page < MOST_PAGES; page++) {
    const reply = DataItems.parse(await read(`data://${topic}?from=${at}&to=${to}`));
    for (const i of reply.items) {
      const item = itemOf(i);
      if (item) items.push(item);
    }
    if (reply.next === undefined) break;
    at = reply.next;
  }
  return items.sort((a, b) => a.visible_at - b.visible_at);
}

export type LiveInputs = { others?: Record<string, Bar[]>; data?: Record<string, Item[]>; quote?: { bid?: number; ask?: number } };

/** One item as a block can read it: when it became known, and the numbers in it. */
export const itemOf = (raw: unknown): Item | null => {
  const i = DataItems.shape.items.element.safeParse(raw);
  if (!i.success) return null;
  return { visible_at: i.data.visible_at, fields: Object.fromEntries(Object.entries(z.record(z.string(), z.unknown()).catch({}).parse(i.data.body)).filter((e): e is [string, number] => typeof e[1] === "number")) };
};
