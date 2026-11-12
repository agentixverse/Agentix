/**
 * A thread's manifest, `agx.json`, as a shape. Moved from host-old/src/threads/manifest.ts, which now
 * imports it and keeps the rules that cross fields (`broken`).
 *
 * `order_types` is a list of names here: which names a mode allows is the mode's own check, run by the
 * host. `publishes`, `subscribes` and `reads` are the old bus's, kept until build plan 6.2b removes them.
 *
 * Spec: docs/reference/threads/manifest.mdx, "Schema", "Fields", "Refused when";
 * docs/reference/threads/capabilities/overview.mdx, "Schema"
 */
import { z } from "zod";

const INTERVAL = /^[1-9]\d*[smhdw]$/;
const Kind = z.enum(["spot", "perp", "future", "option", "pool", "outcome"]);
const ASSET = /^[a-z0-9_-]+:[^*\s]+$/;
const some = <T extends z.ZodType>(item: T) => z.array(item).min(1);
const days = z.number().int().min(0);

export const Capabilities = z.strictObject({
  simulated: z.boolean().optional(),
  market_data: z
    .strictObject({
      intervals: z.array(z.string().regex(INTERVAL)).optional(),
      history_days: days.optional(),
      quotes: z.boolean().optional(),
      sized_quotes: z.boolean().optional(),
      depth: z.boolean().optional(),
      marks: z.boolean().optional(),
      funding: z.boolean().optional(),
    })
    .optional(),
  data: z.strictObject({ topics: some(z.strictObject({ name: z.string().regex(/^[a-z0-9-]+$/), history_days: days })) }).optional(),
  instruments: z.strictObject({ kinds: some(Kind) }).optional(),
  trade: z.record(z.string(), z.looseObject({ order_types: some(z.string().min(1)), brackets: z.boolean().optional() })).optional().describe("One key per mode, checked by that mode."),
  statement: z.strictObject({ lines: z.boolean().optional(), positions: z.boolean().optional(), fees: z.boolean().optional() }).optional(),
  transfer: z.strictObject({ assets: some(z.string().regex(ASSET)) }).optional(),
  sign: z.strictObject({ chains: some(z.string().regex(/^[a-z0-9-]+:[a-zA-Z0-9-]+$/)), standards: some(z.enum(["eip1559", "eip712", "eip191", "solana"])) }).optional(),
  credentials: z.strictObject({ kinds: some(z.enum(["api_key", "cookie", "oauth_token"])) }).optional(),
});

const JsonSchema = z.record(z.string(), z.unknown()).describe("A JSON Schema.");

const Room = z.strictObject({
  body: JsonSchema.describe("The schema of each item's body. Required."),
  max: z.int().min(1).optional().describe("The longest list a listener may ask for. 1,000 when left out."),
  history: z.string().min(1).optional().describe("The tool that serves its past."),
});

const Tool = z.strictObject({
  input: JsonSchema,
  output: JsonSchema,
  pure: z.boolean().optional().describe("The same input always gives the same answer."),
});

export const Manifest = z
  .strictObject({
    name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    version: z.string().regex(/^\d+\.\d+\.\d+/),
    author: z.string(),
    group: z.string().optional().describe("The group it installs with."),
    network: z.strictObject({ id: z.string().min(1), custody: z.enum(["thread", "wallet"]) }).optional(),
    requires: z.strictObject({ network: z.string().regex(/^[a-z0-9-]+@.+$/) }).optional(),
    capabilities: Capabilities.optional().describe("The one declaration. Left out, it declares nothing."),
    account: z.string().min(1).optional().describe("One plain sentence on what it does with the user's account."),
    hosts: z.array(z.string()).describe("The origins it says it talks to."),
    permissions: z.array(z.enum(["storage::isolated", "storage::network", "store", "secrets", "read:orb", "journal:fills", "wallet"])),
    rooms: z.record(z.string(), Room).optional().describe("Rooms of its own, beyond what its capabilities imply."),
    tools: z.record(z.string(), Tool).optional().describe("Tools of its own. They only read."),
    listens: z.array(z.string()).optional().describe("Rooms it listens to."),
    calls: z.array(z.string()).optional().describe("Tools of other threads it calls."),
    contributes: z.strictObject({ panels: z.unknown().optional(), blocks: z.unknown().optional(), journal_types: z.unknown().optional() }).optional(),
    ui: z.record(z.string(), z.unknown()).optional().describe("Panels, by slot. Planned."),
    publishes: z.array(z.string()).optional().describe("The old bus's. Gone in build plan 6.2b."),
    subscribes: z.array(z.string()).optional().describe("The old bus's. Gone in build plan 6.2b."),
    reads: z
      .array(z.strictObject({ name: z.string().regex(/^[a-z][a-z0-9_]*$/).max(40), uri_template: z.string(), description: z.string().min(1).max(300) }))
      .optional()
      .describe("The old bus's. Gone in build plan 6.2b."),
  })
  .meta({ title: "A manifest", description: "A thread's agx.json." });
