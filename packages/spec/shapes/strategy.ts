/**
 * The strategy file: one JSON file holding a strategy's connections and its tree.
 *
 * Spec: docs/reference/composer/strategy-file.mdx, "The top", rules 4, 6, 7, 8 and 9
 */
import { z } from "zod";
import { ConnectionName, Duration } from "./common";
import { Connection } from "./connection";
import { Group } from "./group";

/** Every title in a tree, of blocks, groups and branches, in tree order. */
function titles(node: any, out: string[] = []): string[] {
  if (node.title !== undefined) out.push(node.title.toLowerCase().replace(/ /g, "-"));
  for (const c of node.children ?? []) titles(c, out);
  return out;
}

/** Two titles alike anywhere in the tree are refused (rule 8). JSON Schema can't say it, so the composer's `check`
 * says it again (build plan 6.4a). */
export const Strategy = z
  .strictObject({
    agentix: z.literal(1).describe("The file format's number."),
    name: z.string().regex(/^[a-z0-9-]+$/).describe("Lowercase letters, digits and `-`."),
    directions: z.string().optional().describe("How the user trades, in their own words. The scout reads it."),
    explore: z
      .union([z.strictObject({ every: Duration }), z.literal("once")])
      .optional()
      .describe("How often to check whether to start an exploration, such as `{ \"every\": \"2s\" }`, or `once`: one exploration in the deployment's life. Read once, at deploy, and it can be changed for one deployment without a new version."),
    connections: z.record(ConnectionName, Connection).describe("Name → connection."),
    tree: Group.describe("One group, holding blocks and groups."),
  })
  .superRefine((s, ctx) => {
    const seen = new Set<string>();
    for (const t of titles(s.tree)) {
      if (seen.has(t)) ctx.addIssue({ code: "custom", message: `two parts of the tree are titled "${t}"`, path: ["tree"] });
      seen.add(t);
    }
  })
  .meta({ title: "The strategy file", description: "One strategy: its connections and its tree of blocks." });

export type Strategy = z.infer<typeof Strategy>;
