/**
 * What `next()` and `answer(answers)` give back: idle, gather, commit, or refused (a commit too large for one write).
 *
 * Spec: context/build-plan.md, "The composer's calls"; docs/reference/composer/runtime.mdx, rules 1, 7 and 8
 */
import { z } from "zod";
import { Commit } from "./composer.commit";

const Call = z.strictObject({
  connection: z.string().min(1).describe("The function connection asking."),
  tool: z.string().min(1).describe("The tool's name, such as `indicators.sma`."),
  input: z.unknown().describe("The input, or `{ jobs }`."),
  deadline_ms: z.int().min(1).describe("How long to wait for the answer."),
});

/** A commit over the host's limit on one write: nothing is saved or sent (runtime rule 17). */
const Refused = z
  .strictObject({
    answer: z.literal("refused").describe("The commit is over the host's limit on one write, so nothing is saved or sent. The host stops the strategy with the error named here; a restart resumes from the last save."),
    error: z.literal("commit_too_large").describe("The named error."),
    reason: z.string().min(1).describe("What is over, in words."),
    bytes: z.int().min(0).describe("The save's size, in UTF-16 code units, as the host counts a write."),
    limit: z.int().min(1).describe("The most one write holds."),
  })
  .meta({ title: "refused" });

export const Answer = z
  .union([
    z.strictObject({ answer: z.literal("idle").describe("Nothing is waiting: the host waits for the next event.") }).meta({ title: "idle" }),
    z.strictObject({ answer: z.literal("gather").describe("It needs these tool answers: the host calls the tools, then calls `answer`."), calls: z.array(Call).min(1).describe("The calls to make.") }).meta({ title: "gather" }),
    Commit,
    Refused,
  ])
  .meta({ title: "An answer", description: "Idle, gather these tool answers, save this and then send that, or refuse a commit too large to save." });
