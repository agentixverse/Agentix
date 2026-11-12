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
    assets: AssetList,
    display: z.string().min(1).describe("Its shown name. Nothing reads it."),
    kind: z.enum(["spot", "perp", "future", "option", "pool", "outcome"]),
    base: z.string(),
    quote: z.string(),
    settle: z.string().describe("What profit and loss are paid in."),
    price_asset: z.string(),
    qty_asset: z.string(),
    contract_size: Decimal,
    contract_asset: z.string(),
    expiry: Time.optional(),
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
  .refine((i) => (i.kind === "option") === (i.strike !== undefined && i.right !== undefined), "only an option has a strike and a right")
  .meta({ id: "instrument", title: "An instrument" });
export type Instrument = z.infer<typeof Instrument>;

export const Instruments = z.array(Instrument).meta({ title: "Instruments" });
