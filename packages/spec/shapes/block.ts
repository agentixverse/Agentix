/**
 * A block, the leaf of a strategy's tree: `logic`, `listen` or `order`.
 *
 * Spec: docs/reference/composer/strategy-file.mdx#a-block; docs/reference/composer/blocks/logic.mdx,
 * listen.mdx and order.mdx, "Fields"; docs/reference/composer/expectations.mdx, "A range"
 */
import { z } from "zod";
import { Cel, ConnectionName, Duration, Formula, Title } from "./common";
import { Amount, entryOnly, SpotOrder } from "./spot.order";

// ── An order block's fields, made from the spot order, not typed twice (order rule 2; spot rule 9) ──

/** Fields that stay plain values, because the save checks need them: the order type (order rule 1) and
 * the side, which tells an entry from an exit (order rule 4). `assets` comes from the `via` connection. */
const FIXED = new Set(["type", "side"]);

/** A field widened to "a value or `{ cel }`". An amount may also be a plain number (order rule 9). An
 * attachment's own fields are widened in turn. */
export function formulaOr(s: z.ZodType): z.ZodType {
  if (s instanceof z.ZodOptional) return formulaOr(s.unwrap() as z.ZodType).optional();
  if (s instanceof z.ZodObject && "amount" in s.shape) return z.union([Amount, z.number().positive(), Cel]).describe(s.description ?? "");
  if (s instanceof z.ZodObject) {
    const inner = z.strictObject(Object.fromEntries(Object.entries(s.shape).map(([k, v]) => [k, formulaOr(v as z.ZodType)])));
    return z.union([inner, Cel]).describe(s.description ?? "");
  }
  return z.union([s, Cel]).describe(s.description ?? "");
}

const variants = (SpotOrder.shape.spot as z.ZodUnion).options as z.ZodObject[];

export const SpotFields = z
  .union(
    variants.map((v) =>
      entryOnly(
        z.strictObject(
          Object.fromEntries(
            Object.entries(v.shape)
              .filter(([k]) => k !== "assets")
              .map(([k, f]) => [k, FIXED.has(k) ? f : formulaOr(f as z.ZodType)]),
          ),
        ),
        String(v.meta()?.title),
      ),
    ),
  )
  .meta({ id: "spot_fields" }).describe("The spot order's fields, less `assets`, which come from `via`. Each is a value or `{ cel }`; `type` and `side` are values.");

// ── What every block may carry ──

const Bound = z
  .union([
    z.literal("once"),
    z.strictObject({ max: z.int().min(1) }),
    z.strictObject({ ttl: Duration }),
    z.strictObject({ cooldown: Duration }),
  ])
  .describe("How often it may pass. Required on a block that can pass more than once.");

const Catch = z
  .union([
    z.strictObject({ retry: z.int().min(1) }),
    z.strictObject({ back: Title }),
    z.literal("end_group"),
    z.literal("up"),
  ])
  .describe("What a failed ask does: retry, go back to an earlier block, end the group, or fail upward.");

const Ask = z
  .strictObject({ deadline: Duration, catch: Catch })
  .describe("How long it waits for the door or the scout, and what it does when the ask fails.");

const SetCall = z
  .tuple([z.string().min(1), z.string().min(1), z.unknown()])
  .describe("`[selector, property, value]`.");

const common = {
  title: Title.optional(),
  tags: z.array(z.string().regex(/^[a-z][a-z0-9_-]*$/)).optional().describe("Labels, found as `.tag`."),
  bound: Bound.optional(),
  ask: Ask.optional(),
  directions: z.string().optional().describe("Prose for the scout, sent when this block notifies or asks."),
  on_pass: z.array(SetCall).optional().describe("Sets made when it passes, each `[selector, property, value]`."),
  keep: z
    .record(z.string().regex(/^[a-z][a-z0-9_]*$/), Formula)
    .refine((k) => Object.keys(k).length <= 16, "at most 16 values")
    .meta({ maxProperties: 16 })
    .optional()
    .describe("What to keep in its store when it passes: name → CEL. At most 16 values, each at most 1 KB of JSON."),
  no_return: z.literal(true).optional().describe("Once it passes, every block before it is `locked`."),
};

// ── Expectations, on an order block (expectations "A range", "The measures") ──

const Range = z
  .strictObject({
    normal: z.number().min(0).describe("The most the measure may be and still be met."),
    limit: z.number().min(0).describe("The most it may be at all."),
    on_miss: z.enum(["note", "issue", "wake"]).optional().describe("What a miss does. `note` when left out."),
    runs: z.strictObject({ of: z.int().min(1), drifted: z.int().min(1) }).optional().describe("When drifting too often counts as a miss."),
  })
  .refine((r) => r.normal <= r.limit, "normal must be at most limit");

const Expect = z
  .partialRecord(z.enum(["slippage_bps", "fill_seconds", "unfilled_pct", "stop_resting_seconds", "bar_late_seconds"]), Range)
  .describe("The ranges this order is measured against, by measure.");

// ── The three blocks ──

const Logic = z
  .strictObject({
    type: z.literal("logic"),
    ...common,
    pass: Formula.optional().describe("`true` passes. Left out, it passes when its turn comes and its ask, if any, is answered."),
    asks_scout: z.union([z.literal("go"), ConnectionName]).optional().describe("`go`, or the value connection the scout fills."),
    asks_user: z.literal("go").optional().describe("Asks you for a go or no-go, in place of the scout."),
  })
  .refine((b) => !(b.asks_scout !== undefined && b.asks_user !== undefined), "asks the scout or you, not both")
  .meta({ title: "logic", not: { required: ["asks_scout", "asks_user"] } });

const Listen = z
  .strictObject({
    type: z.literal("listen"),
    ...common,
    on: ConnectionName.describe("The connection whose new items it reacts to."),
    pass: Formula.describe("`true` passes."),
    notify: z.literal(true).optional().describe("Tell the scout when it passes."),
  })
  .meta({ title: "listen" });

const Order = z
  .strictObject({
    type: z.literal("order"),
    ...common,
    via: ConnectionName.describe("A `trade` connection. The order's mode and assets come from it."),
    fields: SpotFields,
    expect: Expect.optional(),
  })
  .meta({ title: "order" });

export const Block = z
  .union([Logic, Listen, Order])
  .meta({ id: "block", title: "A block", description: "A leaf of the tree: `logic`, `listen` or `order`." });

export type Block = z.infer<typeof Block>;
