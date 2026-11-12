/**
 * `quote`: the best bid and ask. Moved from host-old/src/threads/market.ts.
 *
 * Spec: docs/reference/threads/tools/quote.mdx, "Schema", "Fields"
 */
import { z } from "zod";
import { AssetList, Decimal, Time } from "../values";

export const QuoteInput = z
  .strictObject({
    assets: AssetList.describe("The list."),
    at: Time.optional().describe("A past time. Left out, it means now."),
    size: Decimal.optional().describe("The quantity to price, where the price depends on it."),
  })
  .meta({ title: "quote, input" });

export const Quote = z
  .object({
    bid: Decimal.nullable().describe("`null` for an empty side."),
    bid_size: Decimal.nullable().optional(),
    ask: Decimal.nullable(),
    ask_size: Decimal.nullable().optional(),
    as_of: Time.describe("When this was true at the venue. Required."),
    size: Decimal.optional().describe("Echoed when asked."),
    closed: z.boolean().optional().describe("`true` when the market isn't trading."),
    simulated: z.boolean().optional().describe("Marks made-up data."),
  })
  .meta({ title: "A quote" });
export type Quote = z.infer<typeof Quote>;
