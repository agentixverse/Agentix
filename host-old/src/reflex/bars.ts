import { z } from "zod";
import { canonicalHash } from "@agentix/kernel";
import { Bars } from "@agentix/spec";
import type { AssetList } from "../modes/assets";

export type Bar = [t: number, o: number, h: number, l: number, c: number, v: number | null]; // v: null when the venue reports no trade sizes (room.bar)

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


// Reads a range from the thread that trades it, with its `bars` tool. Nothing is stored here: the bars
// are the thread's, and a decision keeps only this fingerprint of what it read, so a later read can say
// they changed.
export async function readBars(
  ask: Ask,
  thread: string,
  assets: AssetList,
  interval: string,
  from: number,
  to: number,
  opts?: { skipFingerprint?: boolean },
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
  return { bars, fingerprint: opts?.skipFingerprint ? "" : canonicalHash({ thread, assets, interval, bars }), uri };
}
