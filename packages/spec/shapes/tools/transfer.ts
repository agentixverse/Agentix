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
    action_id: ActionId.describe("Its id. Asking again with the same id never acts twice. 32 characters or fewer."),
    amount: Money.describe("What to move, with `amount` a whole number in a string. The asset is one the thread declared under `transfer.assets`."),
    to: z.strictObject({ name: z.string().min(1), address: z.string().min(1) }).describe("A destination the user has allowed, by its name, with the address the door looked up. Whoever asks the door gives only the name."),
  })
  .meta({ title: "transfer, input" });

export const TransferReport = z
  .object({
    action_id: z.string().describe("The same."),
    state: z.enum(["done", "pending", "rejected", "not_found"]).describe("`pending` while the venue or chain is still working."),
    moved: Money.optional().describe("What left the account."),
    fee: Money.nullable().optional().describe("What the venue or network charged, or `null`."),
    reference: z.string().optional().describe("The venue's own id, or the transaction's hash."),
    simulated: z.boolean().optional().describe("Whether it is made up."),
    at: Time.optional().describe("When."),
  })
  .meta({ title: "A transfer report" });
