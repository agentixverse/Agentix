import { DECIMAL, Instrument as SpecInstrument, Items } from "@agentix/spec";
import { z } from "zod";

// What a thread answers for market data and instruments, per docs/reference/threads/capabilities/market-data.mdx.
// Prices and sizes are decimal strings, so nothing is lost to rounding.

export { DECIMAL };

export const places = (d: string) => (d.split(".")[1] ?? "").length;
export const scaled = (d: string, to: number) => {
  const [whole, fraction = ""] = d.split(".");
  return BigInt(whole + fraction.padEnd(to, "0"));
};

/** Times a decimal string, keeping every digit. */
export function times(amount: bigint, decimals: number, by: string): { amount: bigint; decimals: number } {
  return { amount: amount * scaled(by, places(by)), decimals: decimals + places(by) };
}

// The shapes moved to @agentix/spec (build plan 6.1b). Their names stay here until 6.2a to 6.2d.
export { Depth, Funding, Instrument, Mark, Quote } from "@agentix/spec";
export const DataItems = Items;

/**
 * One list's instrument, from what a thread's `instruments` tool answers: everything it trades (build plan
 * 6.2c). Null when it trades no such list. An answer that isn't a list of instruments is refused.
 */
export function instrumentIn(listed: unknown, assets: readonly unknown[]): z.infer<typeof SpecInstrument> | null {
  const all = z.array(z.unknown()).parse(listed);
  const key = JSON.stringify(assets);
  for (const x of all) {
    const i = SpecInstrument.safeParse(x);
    if (i.success && JSON.stringify(i.data.assets) === key) return i.data;
  }
  return null;
}
