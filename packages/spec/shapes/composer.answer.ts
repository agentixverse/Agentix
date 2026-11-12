/**
 * What `next()` and `answer(answers)` give back: idle, gather or commit.
 *
 * Spec: context/build-plan.md, "The composer's calls"; docs/reference/composer/runtime.mdx, rules 1, 7 and 8
 */
import { z } from "zod";

const Call = z.strictObject({
  connection: z.string().min(1).describe("The function connection asking."),
  tool: z.string().min(1).describe("The tool's name, such as `indicators.sma`."),
  input: z.unknown().describe("The input, or `{ jobs }`."),
  deadline_ms: z.int().min(1).describe("How long to wait for the answer."),
});

const Ask = z.strictObject({
  id: z.string().min(1).describe("A hash of the mission, the block's address, the event's id and the try."),
  mission: z.int().describe("The mission that asked."),
  block: z.string().min(1).describe("The block's number."),
  to: z.enum(["door", "scout", "journal"]).describe("The door for an order; the scout for a note or a question; the journal for a report such as `block.failed`."),
  body: z.unknown().describe("The order, the message, or the entry."),
});

export const Answer = z
  .union([
    z.strictObject({ answer: z.literal("idle").describe("Nothing is waiting: the host waits for the next event.") }).meta({ title: "idle" }),
    z.strictObject({ answer: z.literal("gather").describe("It needs these tool answers: the host calls the tools, then calls `answer`."), calls: z.array(Call).min(1).describe("The calls to make.") }).meta({ title: "gather" }),
    z.strictObject({
      answer: z.literal("commit").describe("Save this, then send that: the host saves, sends, then calls `next`."),
      save: z.unknown().describe("What to save, in one write: states, stores, last ids, the outbox. The host doesn't read inside it."),
      outbox: z.array(Ask).describe("What to send once it is saved."),
    }).meta({ title: "commit" }),
  ])
  .meta({ title: "An answer", description: "Idle, gather these tool answers, or save this and then send that." });
