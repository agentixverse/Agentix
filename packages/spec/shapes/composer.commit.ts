/**
 * What `next()` and `answer(answers)` give back when a cycle commits: save this, send that, then call `next`.
 *
 * Spec: context/build-plan.md, "The composer's calls"; docs/reference/composer/runtime.mdx, rules 6, 7 and 8
 */
import { z } from "zod";
import { Trace } from "./composer.trace";

export const Ask = z.strictObject({
  id: z.string().min(1).describe("A hash of the mission, the block's address, the event's id and the try."),
  mission: z.int().describe("The mission that asked."),
  block: z.string().min(1).describe("The block's number, or `-` for a journal entry no block made."),
  to: z.enum(["door", "scout", "journal"]).describe("The door for an order; the scout for a note or a question; the journal for a report such as `block.failed`."),
  body: z.unknown().describe("The order, the message, or the entry."),
});

export const Commit = z
  .strictObject({
    answer: z.literal("commit").describe("Save this, then send that: the host saves, sends, then calls `next`."),
    save: z.unknown().describe("What to save, in one write: every mission's states and stores, the last item posted per connection, the outbox still to send. The host doesn't read inside it."),
    outbox: z.array(Ask).describe("What to send once it is saved."),
    trace: Trace.describe("The cycle's trace."),
  })
  .meta({ title: "commit", description: "Save this, then send that." });
