/**
 * `instruments`: what a venue trades, with its limits. Moved from host-old/src/threads/market.ts.
 *
 * Spec: docs/reference/threads/tools/instruments.mdx
 */
import { z } from "zod";
import { AssetList, Decimal, Time } from "../values";

export const InstrumentsInput = z.strictObject({}).meta({ title: "instruments, input" });

export const Instrument = z
  .object({
    assets: AssetList.describe("The list."),
    display: z.string().min(1).describe("Its shown name. Nothing reads it."),
    kind: z.enum(["spot", "perp", "future", "option", "pool", "outcome"]).describe("What it is."),
    base: z.string().describe("The list's first part."),
    quote: z.string().describe("The list's second part."),
    settle: z.string().describe("What profit and loss are paid in. For spot and a pool, the quote."),
    price_asset: z.string().describe("What its prices are in. Usually the quote. A Deribit option is `ETH/USD`, with a strike in dollars and a price in ETH."),
    qty_asset: z.string().describe("The asset `qty` counts. For spot and a pool, the base. For a contract, `contract:<assets>`."),
    contract_size: Decimal.describe("What one unit of `qty` is. On Binance's ETH perpetual, one contract is `\"1\"` ETH; on Deribit's, settled in the coin, `\"1\"` US dollar. For spot, `\"1\"` of the base."),
    contract_asset: z.string().describe("The asset `contract_size` is counted in."),
    expiry: Time.optional().describe("When a future or option expires, or an outcome resolves, in epoch ms."),
    strike: Decimal.optional().describe("An option's strike."),
    right: z.enum(["call", "put"]).optional().describe("An option's right."),
    lot_step: Decimal.describe("The venue's own limit: the smallest step of a quantity."),
    min_qty: Decimal.describe("The venue's own limit: the smallest quantity."),
    min_notional: Decimal.optional().describe("The venue's own limit: the smallest value of an order."),
    tick_size: Decimal.describe("The venue's own limit: the smallest step of a price."),
    max_leverage: z.number().optional().describe("The venue's own limit: the most leverage."),
  })
  .refine((i) => !["future", "option", "outcome"].includes(i.kind) || i.expiry !== undefined, "this kind needs its expiry")
  .refine((i) => i.kind !== "perp" || i.expiry === undefined, "a perp has no expiry")
  .refine((i) => (i.kind === "option") === (i.strike !== undefined && i.right !== undefined), "only an option has a strike and a right")
  .meta({ id: "instrument", title: "An instrument" });
export type Instrument = z.infer<typeof Instrument>;

export const Instruments = z.array(Instrument).meta({ title: "Instruments" });
