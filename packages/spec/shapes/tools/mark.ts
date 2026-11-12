/**
 * `mark`: the mark and index price. Moved from host-old/src/threads/market.ts.
 *
 * Spec: docs/reference/threads/tools/mark.mdx
 */
import { z } from "zod";
import { AssetList, Decimal, Time } from "../values";

export const MarkInput = z.strictObject({ assets: AssetList.describe("The list."), at: Time.optional().describe("A time, in epoch ms.") }).meta({ title: "mark, input" });
export const Mark = z.object({ mark: Decimal.describe("The mark price, a decimal string."), index: Decimal.nullable().describe("The index price. `null` if the venue has none."), as_of: Time.describe("The time this was true.") }).meta({ title: "A mark" });
