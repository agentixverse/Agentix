/**
 * `statement`: what the account holds at one moment. Moved from host-old/src/sandbox/sandboxes.ts,
 * which adds its own few fields to it.
 *
 * Spec: docs/reference/threads/tools/statement.mdx; laws/reconciliation.mdx
 */
import { z } from "zod";
import { AssetList, Money, Time } from "../values";

export const StatementInput = z.strictObject({ after: z.string().optional().describe("The `next` of the last statement.") }).meta({ title: "statement, input" });

export const Statement = z
  .object({
    as_of: Time.describe("The moment it is of."),
    next: z.string().optional().describe("Where the next statement starts."),
    balances: z.array(Money),
    positions: z.array(z.object({ assets: AssetList, side: z.enum(["long", "short"]), qty: Money })).optional(),
    open_orders: z.array(z.object({ client_id: z.string() }).loose()).optional(),
    fees: z.object({ maker_bps: z.number().optional(), taker_bps: z.number().optional() }).optional().describe("In basis points, when the venue says them."),
    lines: z
      .array(z.object({ id: z.string(), at: z.number().optional(), client_id: z.string().optional(), kind: z.string().describe("The platform's own word."), moved: z.array(Money), note: z.string().optional() }))
      .optional()
      .describe("The venue's own record since `after`."),
  })
  .meta({ id: "statement", title: "A statement" });
export type Statement = z.infer<typeof Statement>;
