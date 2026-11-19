import { z } from "zod";
import { canonicalHash } from "@agentix/kernel";
import { Bars } from "@agentix/spec";
import type { AssetList } from "../modes/assets";

export type Bar = [t: number, o: number, h: number, l: number, c: number, v: number];

/** A thread's tool, asked: `(name, input)` gives its answer (build plan 6.2c). */
export type Ask = (tool: string, input: unknown) => Promise<unknown>;

const UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
export function intervalMs(interval: string): number {
  const m = /^(\d+)([smhdw])$/.exec(interval);
  if (!m) throw new Error(`no such interval: ${interval}`);
  return Number(m[1]) * UNITS[m[2]!]!;
}

/** What was asked, as a decision records it: the thread's `bars` tool and its input. */
export const barsAsked = (thread: string, assets: AssetList, interval: string, from: number, to: number) => `${thread}.bars ${JSON.stringify({ assets, interval, from, to })}`;

/** A bar is visible only once it has closed. This is the one place look-ahead is stopped. */
export const closedBy = (bars: Bar[], interval: string, now: number): Bar[] => {
  const ms = intervalMs(interval);
  return bars.filter((b) => b[0] + ms <= now);
};

/** Older than its interval allows, as of now. */
export function isStale(lastBarT: number | undefined, interval: string, now: number): boolean {
  const ms = intervalMs(interval);
  return lastBarT === undefined || now - (lastBarT + ms) > 2 * ms;
}

/** A bar arrived on the bus: where it goes in a window, or null if there is a hole and history has to fill it. */
export function appendBar(window: readonly Bar[], bar: Bar, ms: number): Bar[] | null {
  const last = window.at(-1);
  if (!last) return [bar];
  if (bar[0] <= last[0]) return [...window];
  if (bar[0] !== last[0] + ms) return null;
  return [...window, bar];
}

/** A window of bars, whichever way it arrived, under the same fingerprint. */
export const segmentOf = (thread: string, assets: AssetList, interval: string, bars: Bar[], from: number, to: number) => ({ bars, thread, uri: barsAsked(thread, assets, interval, from, to), fingerprint: canonicalHash({ thread, assets, interval, bars }) });

// Reads a range from the thread that trades it, with its `bars` tool. Nothing is stored here: the bars
// are the thread's, and a decision keeps only this fingerprint of what it read, so a later read can say
// they changed.
export async function readBars(
  ask: Ask,
  thread: string,
  assets: AssetList,
  interval: string,
  from: number,
  to: number
): Promise<{ bars: Bar[]; fingerprint: string; uri: string }> {
  const uri = barsAsked(thread, assets, interval, from, to);
  const bars: Bar[] = [];
  let end = to;
  for (let page = 0; page < 1000; page++) {
    const parsed = Bars.safeParse(await ask("bars", { assets, interval, from, to: end }));
    if (!parsed.success) throw new Error(`${thread} sent its bars in the wrong shape`);
    bars.push(...parsed.data.items.map((i): Bar => [i.time, i.body.open, i.body.high, i.body.low, i.body.close, i.body.volume]));
    const next = parsed.data.next;
    if (next === undefined) break;
    if (next <= from || next >= end) throw new Error(`${thread} sent an invalid bars page`);
    end = next;
    if (page === 999) throw new Error(`${thread} sent too many bars pages`);
  }
  bars.sort((a, b) => a[0] - b[0]);
  return { bars, fingerprint: canonicalHash({ thread, assets, interval, bars }), uri };
}
