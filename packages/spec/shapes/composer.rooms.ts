/**
 * What `load(file, saved)` gives back: the rooms to join, each with how many items it wants.
 *
 * Spec: context/build-plan.md, "The composer's calls"; docs/reference/composer/runtime.mdx, rules 11 and 14
 */
import { z } from "zod";

export const Rooms = z
  .strictObject({
    rooms: z
      .array(z.strictObject({
        room: z.string().min(1).describe("The room's full name, its assets joined in, such as `market.binance.SOL-USDT.bar.1h`."),
        last: z.int().min(1).describe("How many items to ask for: the longest any connection on it wants."),
      }))
      .describe("Every room to join. `clock.1s` is always among them."),
    refused: z
      .array(z.string().min(1))
      .optional()
      .describe("Why the file can't run here, when it can't: a group that runs `each` (6.6b's copies, after spike 3) or a connection that waits `all`. Its rooms are not joined."),
  })
  .meta({ title: "The rooms to join", description: "What load gives back." });
