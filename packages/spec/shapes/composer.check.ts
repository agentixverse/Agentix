/**
 * What `check(file, surface)` gives back: passed, with the type of every name a formula can read, or each
 * refusal with its block's number and reason.
 *
 * Spec: context/build-plan.md, "The composer's calls"; docs/reference/composer/runtime.mdx, rule 15
 */
import { z } from "zod";

const Refusal = z.strictObject({
  block: z.string().regex(/^[0-9]+[a-z]?([.·][0-9]+[a-z]?)*$/).nullable().describe("The block's or group's number, such as `1.3a` or `1a.1`, or null for the file's top."),
  pointer: z.string().describe("A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`."),
  reason: z.string().min(1).describe("Why, in plain words."),
});

export const CheckResult = z
  .union([
    z
      .strictObject({
        passed: z.literal(true).describe("The file passed every check."),
        names: z
          .record(z.string(), z.record(z.string(), z.unknown()))
          .describe(
            "Every name a formula in this file can read, by its path, such as `sol.latest.body.close`, each with its JSON Schema from the surface: each connection's `latest`, `range`, `as_of` and `age`, `self`, `event`, what each `$()` reads, and each block's store. What an editor and the scout complete and type-check from ([connections](/reference/composer/connections#the-type-of-every-name)).",
          ),
      })
      .meta({ title: "passed" }),
    z.strictObject({ passed: z.literal(false).describe("Refused."), refusals: z.array(Refusal).min(1).describe("Every refusal, each with its block's number and the reason.") }).meta({ title: "refused" }),
  ])
  .meta({ title: "What check gives back", description: "Passed, or every refusal with its block's number and the reason." });
