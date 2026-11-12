/** The bar room's body: one candle. Spec: docs/reference/threads/rooms/bar.mdx, "Schema" */
import { z } from "zod";

export const Bar = z
  .object({
    open: z.number().describe("The first price over the interval."),
    high: z.number().describe("The highest price."),
    low: z.number().describe("The lowest price."),
    close: z.number().describe("The last price."),
    volume: z.number().describe("The volume traded."),
  })
  .meta({ id: "bar", title: "A bar", description: "One candle over one interval. Plain numbers." });
