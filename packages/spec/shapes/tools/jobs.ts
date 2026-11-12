/**
 * Many jobs in one call: `{ jobs: [...] }`, answered in the same order.
 *
 * Spec: docs/reference/threads/tools/overview.mdx, "Many jobs in one call", rule 3
 */
import { z } from "zod";
import { ThreadError } from "../error";

export const Jobs = <T extends z.ZodType>(job: T) => z.strictObject({ jobs: z.array(job).min(1).describe("The jobs, answered in this order.") });

/** The answer to `{ jobs }`: one answer or one error per job, in order. */
export const JobAnswers = <T extends z.ZodType>(answer: T) => z.strictObject({ jobs: z.array(z.union([answer, ThreadError])) });
