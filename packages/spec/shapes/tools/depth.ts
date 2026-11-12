/**
 * `depth`: the order book now. Moved from host-old/src/threads/market.ts.
 *
 * Spec: docs/reference/threads/tools/depth.mdx; rooms/depth.mdx
 */
import { z } from "zod";
import { AssetList, Decimal, Time } from "../values";

export const DepthInput = z.strictObject({ assets: AssetList }).meta({ title: "depth, input" });

const Level = z.tuple([Decimal, Decimal]).describe("`[price, size]`.");
export const Depth = z
  .object({
    bids: z.array(Level).describe("Best price first."),
    asks: z.array(Level).describe("Best price first."),
    as_of: Time,
    simulated: z.boolean().optional(),
  })
  .meta({ title: "The order book" });
