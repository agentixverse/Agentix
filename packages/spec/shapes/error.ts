/**
 * The one error shape a thread or the host gives, in place of an answer or a list.
 *
 * Spec: docs/reference/threads/errors.mdx, "Schema", "Fields", rule 1
 */
import { z } from "zod";

export const ThreadError = z
  .strictObject({
    error: z.strictObject({
      kind: z.enum(["rate_limited", "unauthorized", "venue_down", "refused", "invalid", "timeout"]).describe("A closed list. A thread says the first four; the host adds `invalid` and `timeout`."),
      message: z.string().describe("What went wrong, in words."),
      retry_after_ms: z.int().min(0).optional().describe("With `rate_limited`: how long the venue said to wait."),
    }).meta({ id: "error_body" }),
  })
  .meta({ title: "An error", description: "The one shape for a thread that can't answer." });
