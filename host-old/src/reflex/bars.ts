import { z } from "zod";
import { canonicalHash } from "@agentix/kernel";

export type Bar = [t: number, o: number, h: number, l: number, c: number, v: number];

export const BarsReply = z.object({
  simulated: z.boolean().optional(),
  provenance: z.string().optional(),
  bars: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])),
});

const UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
export function intervalMs(interval: string): number {
  const m = /^(\d+)([smhdw])$/.exec(interval);
  if (!m) throw new Error(`no such interval: ${interval}`);
  return Number(m[1]) * UNITS[m[2]!]!;
}

export const barsUri = (pair: string, interval: string, from: number, to: number) => {
  const [base, quote = "USDC"] = pair.split("/");
  return `market://${encodeURIComponent(base!)}/${encodeURIComponent(quote)}/ohlc?interval=${interval}&from=${from}&to=${to}`;
};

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
export const segmentOf = (thread: string, pair: string, interval: string, bars: Bar[], from: number, to: number) => ({ bars, thread, uri: barsUri(pair, interval, from, to), fingerprint: canonicalHash({ thread, pair, interval, bars }) });

// Reads a range from the thread that trades it. Nothing is stored: the bars are the thread's, and
// a decision keeps only this fingerprint of what it read, so a later read can say they changed.
export async function readBars(
  read: (uri: string) => Promise<unknown>,
  thread: string,
  pair: string,
  interval: string,
  from: number,
  to: number
): Promise<{ bars: Bar[]; fingerprint: string; uri: string }> {
  const uri = barsUri(pair, interval, from, to);
  const parsed = BarsReply.safeParse(await read(uri));
  if (!parsed.success) throw new Error(`${thread} sent its bars in the wrong shape`);
  const bars = parsed.data.bars as Bar[];
  return { bars, fingerprint: canonicalHash({ thread, pair, interval, bars }), uri };
}
