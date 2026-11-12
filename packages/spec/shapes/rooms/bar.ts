/** The bar room's body: one candle. Spec: docs/reference/threads/rooms/bar.mdx, "Schema" */
import { z } from "zod";

export const Bar = z
  .object({ open: z.number(), high: z.number(), low: z.number(), close: z.number(), volume: z.number() })
  .meta({ id: "bar", title: "A bar", description: "One candle over one interval. Plain numbers." });
