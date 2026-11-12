/**
 * What `threshold(formula, facts)` gives back: true, false, or can't say.
 *
 * Spec: context/build-plan.md, "The composer's calls", decision 30
 */
import { z } from "zod";

export const ThresholdResult = z
  .strictObject({
    result: z.union([z.boolean(), z.literal("cant_say")]).describe("`true`, `false`, or `cant_say` when a fact is missing or the formula errs."),
    reason: z.string().optional().describe("Why it can't say."),
  })
  .meta({ title: "What threshold gives back", description: "True, false, or can't say." });
