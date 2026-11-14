/**
 * What the host gives back for a `gather` answer: each call's output, or its error, and when it arrived.
 *
 * Spec: context/build-plan.md, "The composer's calls"; docs/reference/composer/runtime.mdx, rules 5 and 6
 */
import { z } from "zod";

const time = z.int().describe("Milliseconds since the epoch: when the answer arrived, in the same clock as an item's time.");
const error = z.strictObject({ kind: z.string().min(1), message: z.string() });

export const Answers = z
  .strictObject({
    answers: z
      .array(
        z.union([
          z.strictObject({ connection: z.string().min(1).describe("The function connection that asked."), answered_at: time, output: z.unknown().describe("The tool's output.") }),
          z.strictObject({ connection: z.string().min(1).describe("The function connection that asked."), answered_at: time, error: error.describe("The tool's error, in place of an output.") }),
        ]),
      )
      .describe("One answer for each call of the gather answer. A call with no answer is one that gave none."),
  })
  .meta({ title: "The tool answers", description: "The answers to a gather answer's calls." });
