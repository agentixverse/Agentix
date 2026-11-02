import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash } from "../infrastructure/canonical";

export type Bar = [t: number, o: number, h: number, l: number, c: number, v: number];

const TapeReply = z.object({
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

export const tapeUri = (pair: string, interval: string, from: number, to: number) => {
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

// Reads a range from the thread that trades it, and keeps the segment under its hash. Decisions
// cite the segment and never copy its bars.
export async function readSegment(
  db: Database,
  call: (method: string, params: unknown) => Promise<unknown>,
  thread: string,
  pair: string,
  interval: string,
  from: number,
  to: number
): Promise<{ bars: Bar[]; hash: string; uri: string }> {
  const uri = tapeUri(pair, interval, from, to);
  const parsed = TapeReply.safeParse(await call("resources/read", { uri }));
  if (!parsed.success) throw new Error(`${thread} sent its tape in the wrong shape`);
  const bars = parsed.data.bars as Bar[];
  const hash = canonicalHash({ thread, pair, interval, bars });
  db.query("INSERT OR IGNORE INTO tape (hash, thread, uri, from_ms, to_ms, bars, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    hash, thread, uri, from, to, JSON.stringify(bars), Date.now()
  );
  return { bars, hash, uri };
}
