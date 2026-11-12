/**
 * `depth`: the order book now. Moved from host-old/src/threads/market.ts.
 *
 * Spec: docs/reference/threads/tools/depth.mdx; rooms/depth.mdx
 */
import { z } from "zod";
import { AssetList, Decimal, Time } from "../values";

export const DepthInput = z.strictObject({ assets: AssetList.describe("The list.") }).meta({ title: "depth, input" });

const Level = z.tuple([Decimal, Decimal]).describe("`[price, size]`.");
export const Depth = z
  .object({
    bids: z.array(Level).describe("A list of `[price, size]`, best price first. Decimal strings, as in a quote."),
    asks: z.array(Level).describe("A list of `[price, size]`, best price first. Decimal strings, as in a quote."),
    as_of: Time.describe("The time this was true at the venue, in epoch ms."),
    simulated: z.boolean().optional().describe("Marks made-up data."),
  })
  .meta({ title: "The order book" });
