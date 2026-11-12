/**
 * A connection: a named source the blocks read. Exactly one of `value`, `room`, `function` or `trade`.
 *
 * Spec: docs/reference/composer/strategy-file.mdx#a-connection; docs/reference/composer/connections.mdx,
 * "The four kinds", "Who sets a value", "The wake rules", "In a test"
 */
import { z } from "zod";
import { ConnectionName, Duration, Formula } from "./common";
import { SpotOrder } from "./spot.order";

const in_test = z
  .enum(["pass", "block"])
  .optional()
  .describe("How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.");

const schema = z.record(z.string(), z.unknown()).describe("A JSON Schema for the value.");

const Value = z.union([
  z.strictObject({ value: schema, set_by: z.literal("written").describe("Fixed in the file."), is: z.unknown().describe("The value."), in_test }).meta({ title: "value, written" }),
  z.strictObject({ value: schema, set_by: z.literal("open").describe("Filled by the user or the scout before deploy."), in_test }).meta({ title: "value, open" }),
  z.strictObject({ value: schema, set_by: z.literal("scout").describe("Picked by the scout when a block asks, inside the schema's bounds."), in_test }).meta({ title: "value, scout" }),
]);

const Wake = z
  .union([
    z.literal("each"),
    z.strictObject({ every: Duration }),
    z.strictObject({ all: Duration }),
  ])
  .describe("When its messages wake a block: `each` item, `{ every }` so often, or `{ all }` coins with a deadline.");

const Pair = z.array(z.string().min(1)).min(1).describe("One list of assets, by full name, such as `[binance:SOL, binance:USDT]`.");

const Room = z
  .strictObject({
    room: z.string().min(1).describe("The room's name, with `{assets}` in place of the list of assets."),
    assets: z.array(Pair).min(1).max(1000).optional().describe("The lists of assets, one room per list. At most 1,000."),
    last: z.int().min(1).describe("How many items it wants. Required."),
    wake: Wake.optional().describe("When its messages wake a block. `each` when left out."),
    in_test,
  })
  .meta({ title: "room" });

const Function = z
  .strictObject({
    function: z.string().min(1).describe("The tool's name, such as `indicators.sma`."),
    when: ConnectionName.describe("The room connection it follows."),
    input: Formula.describe("A CEL formula giving the tool's input."),
    deadline: Duration.optional().describe("How long to wait for the answer. 2 seconds when left out."),
    in_test,
  })
  .meta({ title: "function" });

/** A trade connection is a union on its mode, so each mode brings its own list, taken from its own
 * order rather than typed again. `spot` is the one mode in the first version. */
const spotAssets = ((SpotOrder.shape.spot as z.ZodUnion).options[0] as z.ZodObject).shape.assets as z.ZodType;

const Trade = z.union([
  z.strictObject({
    trade: z.string().min(1).describe("The trading thread."),
    mode: z.literal("spot").describe("The portfolio mode."),
    assets: spotAssets.optional().describe("The spot order's list, `[base, quote]`. Refused inside a group with `each`, whose copy gives its own."),
    in_test,
  }).meta({ title: "trade, spot" }),
]);

export const Connection = z
  .union([...Value.options, Room, Function, ...Trade.options])
  .meta({ title: "A connection", description: "A named source the blocks read: a value, a room, a tool's answer, or the thread its orders go to." });

export type Connection = z.infer<typeof Connection>;
