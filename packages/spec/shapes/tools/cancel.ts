/**
 * `cancel`: a resting order cancelled, asked only by the door. The answer is a report.
 *
 * Spec: docs/reference/threads/tools/cancel.mdx
 */
import { z } from "zod";
import { ActionId } from "./trade";

export const CancelInput = z.strictObject({ action_id: ActionId.describe("This cancel's own id."), target: ActionId.describe("The resting order's `action_id`.") }).meta({ title: "cancel, input" });
