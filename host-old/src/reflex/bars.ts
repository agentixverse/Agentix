import { z } from "zod";
import { canonicalHash } from "@agentix/kernel";

export type Bar = [t: number, o: number, h: number, l: number, c: number, v: number];

const BarsReply = z.object({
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

// Reads a range from the thread that trades it. Nothing is stored: the bars are the thread's, and
// a decision keeps only this fingerprint of what it read, so a later read can say they changed.
export async function readBars(
  call: (method: string, params: unknown) => Promise<unknown>,
  thread: string,
  pair: string,
  interval: string,
  from: number,
  to: number
): Promise<{ bars: Bar[]; fingerprint: string; uri: string }> {
  const uri = barsUri(pair, interval, from, to);
  const parsed = BarsReply.safeParse(await call("resources/read", { uri }));
  if (!parsed.success) throw new Error(`${thread} sent its bars in the wrong shape`);
  const bars = parsed.data.bars as Bar[];
  return { bars, fingerprint: canonicalHash({ thread, pair, interval, bars }), uri };
}
