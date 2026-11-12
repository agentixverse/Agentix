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
    assets: AssetList,
    interval: z.string().regex(/^[1-9][0-9]*[smhdw]$/).describe("One of the thread's `intervals`."),
    from: Time,
    to: Time,
  })
  .meta({ title: "bars, input" });

export const Bars = z
  .object({
    items: z.array(itemOf(Bar)).describe("Closed bars, oldest first."),
    next: Time.optional().describe("The `from` of the next page. Left out on the last."),
    simulated: z.boolean().optional(),
  })
  .meta({ title: "Bars" });
