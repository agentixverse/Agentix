/**
 * `trade`: an order, sent only by the door, and the report a thread answers with.
 * The report moved from host-old/src/trading/trading.ts (build plan 6.1b), host-old's own fields with it (6.2e).
 *
 * Spec: docs/reference/threads/tools/trade.mdx; modes/spot/overview.mdx, "The order"
 */
import { z } from "zod";
import { SpotOrder } from "../spot.order";
import { AssetList, Money, Time } from "../values";

export const ActionId = z.string().min(1).max(32).describe("The idempotency key, and the venue's own order id. 32 characters or fewer.");

/** One mode today; each mode added brings its own order, under its own name. */
export const TradeInput = z.strictObject({ action_id: ActionId, spot: SpotOrder.shape.spot.describe("The mode's own order, under the mode's name: for `spot`, the spot order.") }).meta({ title: "trade, input" });

export const Report = z
  .object({
    action_id: z.string().describe("The same."),
    state: z.enum(["filled", "cancelled", "rejected", "resting", "not_found"]).describe("Where the order is."),
    filled: Money.optional().describe("The running total."),
    price: z.string().regex(/^\d+(\.\d+)?$/).optional().describe("The fill's price."),
    fee: Money.optional().describe("The fill's fee."),
    pnl: Money.optional().describe("The fill's profit or loss."),
    moved: z.array(Money).optional().describe("What it moved."),
    simulated: z.boolean().optional().describe("Whether it is made up."),
    at: Time.optional().describe("When."),
    reason: z.string().optional().describe("Why, in the venue's words, for an order it rejected."),
    side: z.string().optional().describe("The side the venue says it traded. The door checks it against what it sent."),
    assets: AssetList.optional().describe("The list the venue says it traded. The door checks it against what it sent."),
    basis: z.record(z.string(), z.unknown()).optional().describe("What a simulated fill was priced from, such as the bar or the quote, for the record."),
    gap: z.boolean().optional().describe("A simulated stop that filled past its trigger, because the price gapped over it."),
  })
  .meta({ id: "report", title: "A report", description: "What a thread says about an action." });
