/**
 * A group, a node of the tree that holds blocks and groups: `line`, `if` or `all`.
 *
 * Spec: docs/reference/composer/strategy-file.mdx#a-group; docs/reference/composer/groups/line.mdx,
 * if.mdx and all.mdx, "Fields"; if rule 2
 */
import { z } from "zod";
import { Block } from "./block";
import { ConnectionName, Formula, Title } from "./common";

const common = {
  title: Title.optional(),
  each: ConnectionName.optional().describe("A room connection: one copy of this group per list of assets on it."),
  copied_from: z
    .strictObject({ version: z.string().min(1), path: z.string() })
    .optional()
    .describe("The template version and JSON Pointer it was copied from. Never read by the runtime."),
};

const Line = z.strictObject({
  type: z.literal("line").describe("`line`: its children run in order; when one passes, the next listens."),
  ...common,
  get children(): z.ZodType {
    return z.array(Node).min(1).describe("Blocks and groups, in order.");
  },
}).meta({ title: "line" });

const All = z.strictObject({
  type: z.literal("all").describe("`all`: its children listen at the same time."),
  ...common,
  get children(): z.ZodType {
    return z.array(Node).min(1).describe("Blocks and groups, listening at the same time.");
  },
}).meta({ title: "all" });

const Branch = z.strictObject({
  title: Title.optional(),
  guard: Formula.optional().describe("A CEL guard. The last branch has none: it is the `else`."),
  get children(): z.ZodType {
    return z.array(Node).min(1);
  },
});

/** Only the last branch lacks a guard. JSON Schema can't say it, so the composer's `check` also does
 * (runtime rule 15, "Every `if` ends in an `else`"). */
const If = z.strictObject({
  type: z.literal("if").describe("`if`: its children are branches, read top to bottom; the first whose guard is true runs."),
  ...common,
  get children(): z.ZodType {
    return z
      .array(Branch)
      .min(2)
      .refine((b) => b.every((x, i) => (i === b.length - 1 ? x.guard === undefined : x.guard !== undefined)), "every branch has a guard but the last, which is the else")
      .describe("Branches, read top to bottom. The last has no guard: it is the `else`.");
  },
}).meta({ title: "if" });

export const Group = z
  .union([Line, If, All])
  .meta({ id: "group", title: "A group", description: "A node of the tree: `line`, `if` or `all`." });

export const Node = z.union([Block, Group]).meta({ id: "node" });

export type Group = z.infer<typeof Group>;
