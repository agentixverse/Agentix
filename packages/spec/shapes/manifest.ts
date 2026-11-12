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

const bool = (what: string) => z.boolean().optional().describe(`${what} Left out: \`false\`.`);

export const Capabilities = z.strictObject({
  simulated: bool("`true` means everything this thread says about money is made up."),
  market_data: z
    .strictObject({
      intervals: z.array(z.string().regex(INTERVAL)).optional().describe("Bar intervals: a whole number and `s`, `m`, `h`, `d` or `w`, such as `15m`. No months. Left out: no bars."),
      history_days: days.optional().describe("How many days of past it serves: a whole number, 0 or more. Required with `intervals`."),
      quotes: bool("It serves quotes."),
      sized_quotes: bool("Its quotes depend on the size asked, as a pool's do. Needs `quotes`."),
      depth: bool("It serves the order book."),
      marks: bool("It serves mark prices. Needs `perp`, `future` or `option`."),
      funding: bool("It serves funding rates. Needs `perp`."),
    })
    .optional()
    .describe("Market data: bars, quotes, depth, marks and funding."),
  data: z
    .strictObject({
      topics: some(z.strictObject({ name: z.string().regex(/^[a-z0-9-]+$/).describe("Lowercase letters, digits and `-`."), history_days: days.describe("How many days of past it serves. `0` means it only exists live.") })).describe("At least one topic."),
    })
    .optional()
    .describe("Data rooms of its own, by topic."),
  instruments: z.strictObject({ kinds: some(Kind).describe("At least one of `spot`, `perp`, `future`, `option`, `pool`, `outcome`.") }).optional().describe("What it lists as tradable."),
  trade: z
    .record(
      z.string(),
      z.looseObject({
        order_types: some(z.string().min(1)).describe("`market`, and any other type the mode's order lists. For `spot`: [the seven types](/reference/modes/spot/overview#what-each-type-needs)."),
        brackets: z.boolean().optional().describe("Its venue places attachments itself. Left out: `false`."),
      }),
    )
    .optional()
    .describe("One key per mode, at least one built mode (`spot` today). Anything else under a mode is what [that mode's spec](/modes/overview) says, and is checked by that mode."),
  statement: z
    .strictObject({
      lines: bool("The statement lists each movement, such as a deposit, a trade or a fee."),
      positions: bool("It lists the positions the account holds."),
      fees: bool("It gives the account's fee rates."),
    })
    .optional()
    .describe("It says what the account holds."),
  transfer: z.strictObject({ assets: some(z.string().regex(ASSET)).describe("At least one asset by its full name. No wildcard.") }).optional().describe("It moves money out, only through the door."),
  sign: z
    .strictObject({
      chains: some(z.string().regex(/^[a-z0-9-]+:[a-zA-Z0-9-]+$/)).describe("At least one chain, named the [CAIP-2](https://chainagnostic.org/CAIPs/caip-2) way, such as `eip155:1` for Ethereum."),
      standards: some(z.enum(["eip1559", "eip712", "eip191", "solana"])).describe("At least one of `eip1559`, `eip712`, `eip191`, `solana`."),
    })
    .optional()
    .describe("It signs with the wallet."),
  credentials: z.strictObject({ kinds: some(z.enum(["api_key", "cookie", "oauth_token"])).describe("At least one of `api_key`, `cookie`, `oauth_token`.") }).optional().describe("The secrets it needs from the user."),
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
    name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).describe("The thread's name."),
    version: z.string().regex(/^\d+\.\d+\.\d+/).describe("Its version."),
    author: z.string().describe("Its author."),
    group: z.string().optional().describe("The name of the group it installs with. Threads that share it are installed together."),
    network: z.strictObject({ id: z.string().min(1), custody: z.enum(["thread", "wallet"]) }).optional().describe("Makes this a network thread, which makes orbs. `custody: \"thread\"` means it holds the venue's credentials itself; `\"wallet\"` means it signs with [the wallet](/reference/threads/bindings/wallet)."),
    requires: z.strictObject({ network: z.string().regex(/^[a-z0-9-]+@.+$/) }).optional().describe("Makes this an extension, which goes only on orbs that network made. With neither `network` nor `requires`, it is a data thread."),
    capabilities: Capabilities.optional().describe("The one declaration. It drives the install screen, the door's checks, the agents' tools and the app's buttons. See [capabilities](/reference/threads/capabilities/overview). Left out, it declares nothing."),
    account: z.string().min(1).optional().describe("One plain sentence, shown at install, saying what it does with the user's account. It should agree with `capabilities`, but no check enforces that: the install screen shows the sentence beside the capabilities, and the user judges."),
    hosts: z.array(z.string()).describe("The origins it says it talks to, shown at install. See [hosts](/reference/threads/hosts). A thread with none reaches nothing."),
    permissions: z.array(z.enum(["storage::isolated", "storage::network", "store", "secrets", "read:orb", "journal:fills", "wallet"])).describe("Which modules it gets, each one a binding. See [bindings](/reference/threads/bindings/overview)."),
    rooms: z.record(z.string(), Room).optional().describe("[Rooms](/reference/threads/rooms/overview) of its own: each one's `body` schema, its `max` length, and the `history` tool that serves its past. The rooms a capability implies need no entry."),
    tools: z.record(z.string(), Tool).optional().describe("[Tools](/reference/threads/tools/overview) of its own: each one's `input` and `output` schema, and whether it is `pure`. They only read: a tool of its own can't move money."),
    listens: z.array(z.string()).optional().describe("The rooms it listens to, from the host and other threads, shown at install like any permission. `{orb}` is filled in when its sandbox starts."),
    calls: z.array(z.string()).optional().describe("The tools of other threads it calls, shown at install like any permission."),
    contributes: z.strictObject({ panels: z.unknown().optional(), blocks: z.unknown().optional(), journal_types: z.unknown().optional() }).optional().describe("Panels, and journal entry types of its own. A thread never adds blocks to the composer: a strategy connects to a thread through [a connection](/reference/composer/connections)."),
    ui: z.record(z.string(), z.unknown()).optional().describe("Panels, by slot. Each names the `rooms` it listens to and the `tools` it calls. See [panels](/reference/threads/panels). Planned."),
    publishes: z.array(z.string()).optional().describe("The old bus's. Gone in build plan 6.2b."),
    subscribes: z.array(z.string()).optional().describe("The old bus's. Gone in build plan 6.2b."),
    reads: z
      .array(z.strictObject({ name: z.string().regex(/^[a-z][a-z0-9_]*$/).max(40), uri_template: z.string(), description: z.string().min(1).max(300) }))
      .optional()
      .describe("The old bus's. Gone in build plan 6.2b."),
  })
  .meta({ title: "A manifest", description: "A thread's agx.json." });
