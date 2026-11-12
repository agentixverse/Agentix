/**
 * The spot order: one shape, whose `type` says which fields it needs.
 *
 * This file is the one source. The JSON Schema in schemas/spot.order.schema.json, the TypeScript
 * type below, the fields on the spot page and the composer's Rust structs are all made from it.
 *
 * Spec: docs/reference/modes/spot/overview.mdx#the-order
 */
import { z } from "zod";

const decimal = z.string().regex(/^[0-9]+(\.[0-9]+)?$/);

export const Amount = z
  .strictObject({
    amount: z.string().regex(/^[0-9]+$/).describe("A whole number in a string: the amount in the asset's smallest unit."),
    asset: z.string().min(1).describe("The asset's full name, such as `binance:SOL`."),
    decimals: z.int().min(0).describe("How many decimal places the asset has."),
  })
  .describe("An amount of one asset.");

const Attachment = z
  .strictObject({
    trigger_price: decimal.describe("The price that fires it."),
    price: decimal.optional().describe("Given, it fires as a limit at this price. Left out, it fires at market."),
  })
  .describe("An order the venue places when this one fills, for the quantity that filled.");

/** An attachment rides only on a buy, the entry: a sell is of what is held (rule 4), so nothing is left to
 * guard. Said twice: as a zod check, and as a `not` in the JSON Schema, so the schema file refuses it too. */
const NO_SELL_ATTACHMENT = { not: { properties: { side: { const: "sell" } }, required: ["side"], anyOf: [{ required: ["stop_loss"] }, { required: ["take_profit"] }] } };
const buyOnly = (o: Record<string, unknown>) => o.side === "buy" || (o.stop_loss === undefined && o.take_profit === undefined);
const ATTACHED_TO_SELL = "an attachment rides only on a buy";

/** The one condition: a variant whose `stop_loss` and `take_profit` are attachments, so it has them and its
 * side is open. An oco's are its own two legs, on a sell; "market, by what to spend" is a buy already. */
export const carriesAttachments = (v: z.ZodObject) => "stop_loss" in v.shape && !(v.shape.side instanceof z.ZodLiteral);

/** The one place the buy-only check is put on a variant: the zod check and the schema's `not`, together,
 * and only where `carriesAttachments` says. The order block's fields call it too. */
export const entryOnly = <T extends z.ZodObject>(v: T, title: string) =>
  carriesAttachments(v) ? v.refine(buyOnly, ATTACHED_TO_SELL).meta({ title, ...NO_SELL_ATTACHMENT }) : v.meta({ title });

const kind = <T extends string>(t: T) => z.literal(t).describe(`Which order this is: \`${t}\`.`);

const base = {
  assets: z.array(z.string().min(1)).length(2).describe("`[base, quote]`, each by its full name, such as `binance:SOL`."),
  side: z.enum(["buy", "sell"]).describe("`buy` or `sell`. A sell is only of what is held."),
};
const qty = Amount.describe("How much of the base.");
const quote_qty = Amount.describe("How much of the quote to spend. A market buy only.");
const price = decimal.describe("A limit price, in the quote.");
const trigger_price = decimal.describe("The price that wakes a resting order.");
const time_in_force = z.enum(["gtc", "ioc", "fok"]).optional().describe("How long a limit rests. Left out, it is `gtc`.");
const post_only = z.boolean().optional().describe("Refuse a limit that would fill at once.");
const stop_loss = Attachment.optional().describe("A stop the venue places when this order fills. Needs a thread that declares `brackets`.");
const take_profit = Attachment.optional().describe("A take profit the venue places when this order fills. Needs a thread that declares `brackets`. With both attached, one filling cancels the other.");

export const SpotOrder = z
  .strictObject({
    spot: z
      .union([
        entryOnly(z.strictObject({ ...base, type: kind("market"), qty, stop_loss, take_profit }), "market, by quantity"),
        z.strictObject({ ...base, side: z.literal("buy").describe("`buy`. Only a buy spends a set amount."), type: kind("market"), quote_qty, stop_loss, take_profit }).meta({ title: "market, by what to spend" }),
        entryOnly(z.strictObject({ ...base, type: kind("limit"), qty, price, time_in_force, post_only, stop_loss, take_profit }), "limit"),
        z.strictObject({ ...base, type: kind("stop_loss"), qty, trigger_price }).meta({ title: "stop_loss" }),
        z.strictObject({ ...base, type: kind("stop_loss_limit"), qty, trigger_price, price, time_in_force }).meta({ title: "stop_loss_limit" }),
        z.strictObject({ ...base, type: kind("take_profit"), qty, trigger_price }).meta({ title: "take_profit" }),
        z.strictObject({ ...base, type: kind("take_profit_limit"), qty, trigger_price, price, time_in_force }).meta({ title: "take_profit_limit" }),
        z.strictObject({ ...base, side: z.literal("sell").describe("`sell`. An oco guards what is held."), type: kind("oco"), qty, stop_loss: Attachment, take_profit: Attachment }).meta({ title: "oco" }),
      ])
      .describe("The order. Its `type` decides which fields it needs."),
  })
  .meta({ title: "The spot order", description: "One shape for every order in spot mode. Its type says which fields it needs." });

export type SpotOrder = z.infer<typeof SpotOrder>;
