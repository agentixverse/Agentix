/**
 * `bars`: closed bars over a range, each an item of the bar room.
 *
 * Spec: docs/reference/threads/tools/bars.mdx; rooms/bar.mdx
 */
import { z } from "zod";
import { itemOf } from "../room";
import { Bar } from "../rooms/bar";
import { AssetList, Time } from "../values";

export const BarsInput = z
  .strictObject({
    assets: AssetList.describe("The list."),
    interval: z.string().regex(/^[1-9][0-9]*[smhdw]$/).describe("One of the thread's `intervals`."),
    from: Time.describe("The range's start. Required."),
    to: Time.describe("The range's end. Required."),
  })
  .meta({ title: "bars, input" });

export const Bars = z
  .object({
    items: z.array(itemOf(Bar)).describe("Closed bars, oldest first. Each is an item of the bar room, with the same `id`."),
    next: Time.optional().describe("The `from` of the next page, when the range is too long for one answer. Left out on the last page."),
    simulated: z.boolean().optional().describe("`true` when the bars are made up."),
  })
  .meta({ title: "Bars" });
