import { z } from "zod";
import type { Manifest } from "../threads/manifest";
import { DataItems } from "../threads/market";
import type { Bar } from "./bars";

export type World = { market: Manifest | null; trade: Manifest["capabilities"]["trade"] | null; dataThreads: Manifest[] };

export type Item = { visible_at: number; fields: Record<string, number> };
// How far back the newest item is looked for, live and in a test, so both see the same.
export const DATA_WINDOW_MS = 7 * 86_400_000;
const MOST_PAGES = 1000;

/** A topic's items as they became known, oldest first, keeping only the numbers a block can read. */
export async function readData(ask: (tool: string, input: unknown) => Promise<unknown>, topic: string, from: number, to: number): Promise<Item[]> {
  const items: Item[] = [];
  let end = to;
  for (let page = 0; page < MOST_PAGES; page++) {
    const reply = DataItems.parse(await ask("items", { topic, from, to: end }));
    for (const i of reply.items) {
      const item = itemOf(i);
      if (item) items.push(item);
    }
    if (reply.next === undefined) break;
    if (reply.next <= from || reply.next >= end) throw new Error("invalid items page");
    end = reply.next;
    if (page === MOST_PAGES - 1) throw new Error("too many items pages");
  }
  return items.sort((a, b) => a.visible_at - b.visible_at);
}

export type LiveInputs = { others?: Record<string, Bar[]>; data?: Record<string, Item[]>; quote?: { bid?: number; ask?: number } };

/** One item as a block can read it: when it became known, and the numbers in it. */
export const itemOf = (raw: unknown): Item | null => {
  const i = DataItems.shape.items.element.safeParse(raw);
  if (!i.success) return null;
  return { visible_at: i.data.visible_at ?? i.data.time, fields: Object.fromEntries(Object.entries(z.record(z.string(), z.unknown()).catch({}).parse(i.data.body)).filter((e): e is [string, number] => typeof e[1] === "number")) };
};
