/**
 * `transfer`: money moved out, asked only by the door, and its report.
 *
 * Spec: docs/reference/threads/tools/transfer.mdx
 */
import { z } from "zod";
import { ActionId } from "./trade";
import { Money, Time } from "../values";

export const TransferInput = z
  .strictObject({
    action_id: ActionId,
    amount: Money.describe("What to move. The asset is one the thread declared under `transfer.assets`."),
    to: z.strictObject({ name: z.string().min(1), address: z.string().min(1) }).describe("An allowed destination, with the address the door looked up."),
  })
  .meta({ title: "transfer, input" });

export const TransferReport = z
  .object({
    action_id: z.string(),
    state: z.enum(["done", "pending", "rejected", "not_found"]),
    moved: Money.optional(),
    fee: Money.nullable().optional(),
    reference: z.string().optional().describe("The venue's own id, or the transaction's hash."),
    simulated: z.boolean().optional(),
    at: Time.optional(),
  })
  .meta({ title: "A transfer report" });
