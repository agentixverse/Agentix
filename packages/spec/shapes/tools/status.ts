/**
 * `status`: what happened to an action. The answer is a report.
 *
 * Spec: docs/reference/threads/tools/status.mdx
 */
import { z } from "zod";

export const StatusInput = z.strictObject({ action_id: z.string().min(1).max(32).describe("The action asked about: a trade, a cancel or a transfer.") }).meta({ title: "status, input" });
