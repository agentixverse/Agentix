/**
 * `mark`: the mark and index price. Moved from host-old/src/threads/market.ts.
 *
 * Spec: docs/reference/threads/tools/mark.mdx
 */
import { z } from "zod";
import { AssetList, Decimal, Time } from "../values";

export const MarkInput = z.strictObject({ assets: AssetList, at: Time.optional() }).meta({ title: "mark, input" });
export const Mark = z.object({ mark: Decimal, index: Decimal.nullable().describe("`null` if the venue has none."), as_of: Time }).meta({ title: "A mark" });
