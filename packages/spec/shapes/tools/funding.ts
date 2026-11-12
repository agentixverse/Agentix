/**
 * `funding`: the next and past funding rates. Moved from host-old/src/threads/market.ts.
 *
 * Spec: docs/reference/threads/tools/funding.mdx
 */
import { z } from "zod";
import { AssetList, Time } from "../values";

/** Signed: positive means longs pay shorts. */
const Rate = z.string().regex(/^-?\d+(\.\d{1,18})?$/);

export const FundingInput = z.strictObject({ assets: AssetList.describe("The list."), from: Time.describe("The range's start."), to: Time.describe("The range's end.") }).meta({ title: "funding, input" });
export const Funding = z
  .object({
    next: z.object({ rate: Rate, at: Time.nullable().describe("`null` where funding accrues all the time."), interval_ms: Time }).describe("The next rate: `rate`, `at`, `interval_ms`."),
    past: z.array(z.object({ rate: Rate, at: Time })).describe("A list of `{ rate, at }`."),
  })
  .meta({ title: "Funding" });
