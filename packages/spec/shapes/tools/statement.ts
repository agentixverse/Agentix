/**
 * `statement`: what the account holds at one moment. Moved from host-old/src/sandbox/sandboxes.ts (build
 * plan 6.1b), host-old's own fields with it (6.2e).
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
    balances: z.array(Money).describe("What the account holds."),
    positions: z.array(z.object({ assets: AssetList, side: z.enum(["long", "short"]), qty: Money })).optional().describe("Its positions, if the platform has them."),
    open_orders: z.array(z.object({ client_id: z.string() }).loose()).optional().describe("Its orders still open."),
    address: z.string().nullable().optional().describe("The account's address on its network, when it has one."),
    simulated: z.boolean().optional().describe("Whether it is made up."),
    fees: z.object({ maker_bps: z.number().optional(), taker_bps: z.number().optional(), fee_in: z.enum(["received", "quote"]).optional().describe("What a fee is taken in: what the trade received, or the quote asset.") }).optional().describe("The account's fee rates, in basis points (100 is 1%), when the venue says them. A maker order waits in the book; a taker order fills against one already there."),
    lines: z
      .array(
        z.object({
          id: z.string(),
          at: z.number().optional(),
          client_id: z.string().optional().describe("The Agentix action id, sent with every order as the platform's own order id. It matches a line to an action. 32 characters or fewer."),
          kind: z.string().describe("The platform's own word, such as `trade`, `funding` or `liquidation`. Agentix keeps no list of kinds."),
          moved: z.array(Money).describe("The amounts the line moved."),
          note: z.string().optional(),
        }),
      )
      .optional()
      .describe("The venue's own record since `after`: trades, fees, funding, liquidations, transfers."),
  })
  .meta({ id: "statement", title: "A statement" });
export type Statement = z.infer<typeof Statement>;
