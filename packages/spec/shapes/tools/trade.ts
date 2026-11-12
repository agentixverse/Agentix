/**
 * `trade`: an order, sent only by the door, and the report a thread answers with.
 * The report moved from host-old/src/trading/trading.ts, which adds its own few fields to it.
 *
 * Spec: docs/reference/threads/tools/trade.mdx; modes/spot/overview.mdx, "The order"
 */
import { z } from "zod";
import { SpotOrder } from "../spot.order";
import { Money, Time } from "../values";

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
  })
  .meta({ id: "report", title: "A report", description: "What a thread says about an action." });
