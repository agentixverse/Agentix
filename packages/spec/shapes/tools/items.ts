/**
 * `items`: a data room's past. Moved from host-old/src/threads/market.ts (`DataItems`).
 *
 * Spec: docs/reference/threads/tools/items.mdx; rooms/data.mdx, rule 3
 */
import { z } from "zod";
import { Item } from "../room";
import { Time } from "../values";

export const ItemsInput = z
  .strictObject({ topic: z.string().regex(/^[a-z0-9-]+$/).describe("One of the thread's topics."), from: Time, to: Time })
  .meta({ title: "items, input" });

export const Items = z
  .object({
    items: z.array(Item),
    next: Time.optional().describe("When present, the `from` of the next page."),
    simulated: z.boolean().optional(),
  })
  .meta({ title: "Items" });
