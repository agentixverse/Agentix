/**
 * The trace of one cycle, returned with its commit: which blocks moved, and what the runtime said.
 *
 * Spec: docs/reference/composer/runtime.mdx, Fields ("Trace"); context/build-plan.md, 6.6a
 */
import { z } from "zod";

export const BlockState = z.enum(["idle", "listening", "waiting", "passed", "spent", "locked", "failed"]).meta({ title: "block state" });

export const Trace = z
  .strictObject({
    event: z.string().min(1).describe("The event this cycle took."),
    lines: z
      .array(z.strictObject({
        mission: z.int().describe("The mission the block is in."),
        block: z.string().min(1).describe("The block's number."),
        from: BlockState.describe("Its state when the cycle began."),
        to: BlockState.describe("Its state when the cycle committed."),
      }))
      .describe("One line for each block that moved in this cycle, in mission order and then tree order."),
    notes: z.array(z.string()).describe("What the runtime said this cycle: a block that held and why, a group that ended, an answer that came too late, a connection that can't say."),
  })
  .meta({ title: "The trace of a cycle", description: "The blocks that moved, and what the runtime said, for one event." });
