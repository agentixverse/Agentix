import { z } from "zod";
import { AssetList } from "../modes/assets";

// What a thread answers for market data and instruments, per docs/reference/threads/capabilities/market-data.mdx.
// Prices and sizes are decimal strings, so nothing is lost to rounding.

export const DECIMAL = /^\d+(\.\d{1,18})?$/;

export const places = (d: string) => (d.split(".")[1] ?? "").length;
export const scaled = (d: string, to: number) => {
  const [whole, fraction = ""] = d.split(".");
  return BigInt(whole + fraction.padEnd(to, "0"));
};

/** Times a decimal string, keeping every digit. */
export function times(amount: bigint, decimals: number, by: string): { amount: bigint; decimals: number } {
  return { amount: amount * scaled(by, places(by)), decimals: decimals + places(by) };
}

const Decimal = z.string().regex(DECIMAL);
const At = z.number().int().positive();

export const Quote = z.object({
  bid: Decimal.nullable(),
  bid_size: Decimal.nullable().optional(),
  ask: Decimal.nullable(),
  ask_size: Decimal.nullable().optional(),
  as_of: At,
  size: Decimal.optional(),
  closed: z.boolean().optional(),
  simulated: z.boolean().optional(),
});
export type Quote = z.infer<typeof Quote>;

const Level = z.tuple([Decimal, Decimal]);
export const Depth = z.object({ bids: z.array(Level), asks: z.array(Level), as_of: At, simulated: z.boolean().optional() });

export const Mark = z.object({ mark: Decimal, index: Decimal.nullable(), as_of: At });

// A rate is signed: positive means longs pay shorts. `at` is null where funding accrues all the time.
const Rate = z.string().regex(/^-?\d+(\.\d{1,18})?$/);
export const Funding = z.object({
  next: z.object({ rate: Rate, at: At.nullable(), interval_ms: At }),
  past: z.array(z.object({ rate: Rate, at: At })),
});

export const Instrument = z
  .object({
    // What this is, as a list its mode reads, and a name for showing you. Nothing reads `display`.
    assets: AssetList,
    display: z.string().min(1),
    kind: z.enum(["spot", "perp", "future", "option", "pool", "outcome"]),
    base: z.string(),
    quote: z.string(),
    settle: z.string(),
    price_asset: z.string(),
    qty_asset: z.string(),
    contract_size: Decimal,
    contract_asset: z.string(),
    expiry: At.optional(),
    strike: Decimal.optional(),
    right: z.enum(["call", "put"]).optional(),
    lot_step: Decimal,
    min_qty: Decimal,
    min_notional: Decimal.optional(),
    tick_size: Decimal,
    max_leverage: z.number().optional(),
  })
  .refine((i) => !["future", "option", "outcome"].includes(i.kind) || i.expiry !== undefined, "this kind needs its expiry")
  .refine((i) => i.kind !== "perp" || i.expiry === undefined, "a perp has no expiry")
  .refine((i) => (i.kind === "option") === (i.strike !== undefined && i.right !== undefined), "only an option has a strike and a right");
export type Instrument = z.infer<typeof Instrument>;

export const DataItems = z.object({
  items: z.array(z.object({ id: z.string().min(1), time: At, visible_at: At, body: z.unknown() })),
  next: At.optional(),
  simulated: z.boolean().optional(),
});
