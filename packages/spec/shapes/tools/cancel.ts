/**
 * `cancel`: a resting order cancelled, asked only by the door. The answer is a report.
 *
 * Spec: docs/reference/threads/tools/cancel.mdx
 */
import { z } from "zod";
import { ActionId } from "./trade";

export const CancelInput = z.strictObject({ action_id: ActionId.describe("This cancel's own id. Asking again with the same id never cancels twice. 32 characters or fewer."), target: ActionId.describe("The `action_id` of the resting order to cancel.") }).meta({ title: "cancel, input" });
