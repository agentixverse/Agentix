/**
 * A money view: a sum in US dollars from the books, with when it was true and what it covers.
 * Written in 6.1c so the valuation page's example is checked; build plan 8.1a builds the views on it.
 *
 * Spec: docs/reference/laws/valuation.mdx, "Schema", rules 1 to 4
 */
import { z } from "zod";
import { Money, Time } from "./values";

export const MoneyView = z
  .strictObject({
    usd: Money.describe("The sum of what was priced only. Nothing unpriced is counted."),
    as_of: Time.describe("The oldest price it used."),
    source: z.string().min(1).describe("Your price source."),
    coverage: z.strictObject({
      priced: z.array(z.string()).describe("The assets it priced."),
      unpriced: z.array(z.strictObject({ asset: z.string(), why: z.string().min(1) })).describe("Each asset it couldn't price, with the reason."),
    }),
    closed: z.literal(true).optional().describe("The market is closed, so an older price stands."),
  })
  .meta({ title: "A money view" });
