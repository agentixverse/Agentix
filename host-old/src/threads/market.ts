import { DECIMAL, Items } from "@agentix/spec";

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
