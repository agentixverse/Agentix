import { z } from "zod";

// The one declaration, per docs/threads/spec.mdx#capabilities. A closed list: a name or a field not
// on that page refuses the release.
const INTERVAL = /^[1-9]\d*[smhdw]$/;
const Kind = z.enum(["spot", "perp", "future", "option", "pool", "outcome"]);
const ASSET = /^[a-z0-9_-]+:[^*\s]+$/;
const some = <T extends z.ZodType>(item: T) => z.array(item).min(1);
const days = z.number().int().min(0);

const Capabilities = z.strictObject({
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
  trade: z
    .strictObject({
      order_types: some(z.enum(["market", "limit", "stop"])),
      sides: some(z.enum(["long", "short"])),
      reduce_only: z.boolean().optional(),
      brackets: z.boolean().optional(),
    })
    .optional(),
  statement: z.strictObject({ lines: z.boolean().optional(), positions: z.boolean().optional(), fees: z.boolean().optional() }).optional(),
  transfer: z.strictObject({ assets: some(z.string().regex(ASSET)) }).optional(),
  sign: z.strictObject({ chains: some(z.string().regex(/^[a-z0-9-]+:[a-zA-Z0-9-]+$/)), standards: some(z.enum(["eip1559", "eip712", "eip191", "solana"])) }).optional(),
  credentials: z.strictObject({ kinds: some(z.enum(["api_key", "cookie", "oauth_token"])) }).optional(),
});
export type Capabilities = z.infer<typeof Capabilities>;

// The shape alone. A stored release keeps this; a new one must also pass the rules below.
const Shape = z.strictObject({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  version: z.string().regex(/^\d+\.\d+\.\d+/),
  author: z.string(),
  group: z.string().optional(),
  network: z.strictObject({ id: z.string().min(1), custody: z.enum(["thread", "wallet"]) }).optional(),
  requires: z.strictObject({ network: z.string().regex(/^[a-z0-9-]+@.+$/) }).optional(),
  capabilities: Capabilities.default({}),
  account: z.string().min(1).optional(),
  hosts: z.array(z.string()),
  permissions: z.array(z.enum(["storage", "store", "secrets", "read:orb", "journal:fills", "wallet"])),
  // The subjects it may publish and read on the bus. {orb} is filled in when its sandbox starts.
  publishes: z.array(z.string()).optional(),
  subscribes: z.array(z.string()).optional(),
  contributes: z.strictObject({ panels: z.unknown().optional(), blocks: z.unknown().optional(), journal_types: z.unknown().optional() }).optional(),
  ui: z.record(z.string(), z.unknown()).optional(),
  // Reads beyond what its capabilities imply: each becomes a tool. Pinned with the manifest, shown at install.
  reads: z.array(z.strictObject({ name: z.string().regex(/^[a-z][a-z0-9_]*$/).max(40), uri_template: z.string(), description: z.string().min(1).max(300) })).optional(),
});
export type Manifest = z.infer<typeof Shape>;

const RESERVED_SCHEMES = ["market", "instruments", "data", "status", "statement", "journal"];

/** What is wrong with a manifest, per the spec's tables. Each answer is one rule. */
function broken(m: Manifest): string[] {
  const c = m.capabilities;
  const kinds = c.instruments?.kinds ?? [];
  const md = c.market_data;
  const has = (...k: string[]) => k.some((x) => (kinds as string[]).includes(x));
  const can = m.permissions as string[];
  const shape = m.network ? "network" : m.requires ? "extension" : "data";
  const wrong: [boolean, string][] = [
    // who can declare what
    [shape === "data" && !!(c.trade || c.transfer), "a data thread has no orb, so it can't trade or transfer"],
    [shape === "data" && !!c.sign, "a data thread can't sign"],
    [shape === "data" && !!c.instruments && !md, "a data thread declares instruments only with market_data"],
    [shape === "network" && !c.statement && c.simulated !== true, "a network thread must declare statement"],
    [shape !== "network" && !!c.statement, "only a network thread declares statement: an orb has one account"],
    [m.network?.custody === "wallet" && !c.sign, 'custody: "wallet" must declare sign'],
    [m.network?.custody === "thread" && !!c.sign, 'custody: "thread" holds its own keys, so it can\'t declare sign'],
    // what must go together
    [!!c.trade && !c.instruments, "trade needs instruments"],
    [!!c.trade && !c.trade.order_types.includes("market"), "order_types must include market, so a kill can always close"],
    [!!c.trade?.sides.includes("short") && !c.trade.reduce_only, "sides with short needs reduce_only"],
    [!!c.trade && has("perp", "future", "option") && !c.trade.reduce_only, "contracts need reduce_only"],
    [!!c.trade?.brackets && !c.trade.order_types.includes("stop"), "brackets need stop"],
    [!!md?.sized_quotes && !md.quotes, "sized_quotes needs quotes"],
    [has("pool") && !md?.sized_quotes && !!md, "a pool's price depends on the size, so it needs sized_quotes"],
    [has("pool") && kinds.length === 1 && !!md?.depth, "a pool has no book, so it can't declare depth"],
    [!!md?.marks && !has("perp", "future", "option"), "marks need perp, future or option"],
    [!!md?.funding && !has("perp"), "funding needs perp"],
    [!!md && !md.intervals?.length && !md.quotes, "market_data must declare intervals or quotes"],
    [!!md?.intervals?.length && md.history_days === undefined, "intervals need history_days"],
    [c.simulated === true && !!c.transfer, "a simulated thread moves no real money, so it can't declare transfer"],
    [!!c.credentials && !can.includes("secrets"), "credentials need the secrets permission"],
    [!!c.sign && !can.includes("wallet"), "sign needs the wallet permission"],
    [m.network?.custody === "thread" && c.simulated !== true && !c.credentials, "a live thread-custody network needs credentials"],
    [!!c.data && !(m.publishes ?? []).includes(`data.${m.name}.*`), `data must publish under data.${m.name}.*`],
    // A read of its own can't stand in for a capability, which has its own rules and its own line at install.
    [(m.reads ?? []).some((r) => !/^[a-z][a-z0-9+.-]*:\/\//.test(r.uri_template)), "a read's uri_template must start with a scheme"],
    [(m.reads ?? []).some((r) => RESERVED_SCHEMES.includes(r.uri_template.split("://")[0]!)), `a read can't use ${RESERVED_SCHEMES.join(", ")}: those come from capabilities`],
    [new Set((m.reads ?? []).map((r) => r.name)).size !== (m.reads ?? []).length, "two reads have the same name"],
    // What it declares, it broadcasts (docs/threads/bus.mdx#a-thread-broadcasts-and-listeners-consume).
    [!!c.statement && !((m.publishes ?? []).includes("statement.{orb}") && (m.subscribes ?? []).includes("schedule.recheck")), "statement must publish statement.{orb} and hear schedule.recheck"],
    [!!md?.intervals?.length && !((m.publishes ?? []).includes(`market.${m.name}.*`) && (m.subscribes ?? []).includes("bar.*") && (m.subscribes ?? []).includes(`wanted.${m.name}`)), `intervals must publish market.${m.name}.* and hear bar.* and wanted.${m.name}`],
    [!!(c.statement || c.trade || c.transfer || c.sign) && !m.account, "it touches your account, so it must say how in account"],
    // the bus
    [[...(m.publishes ?? []), ...(m.subscribes ?? [])].some((s) => ["mcp", "_inbox", "*"].includes(s.split(".")[0]!)), "a thread can't name mcp or _inbox subjects, or begin one with a wildcard"],
    [[...(m.publishes ?? []), ...(m.subscribes ?? [])].some((s) => /^(orders|statement)\./.test(s) && s.split(".")[1] !== "{orb}"), "a thread's orders and statement subjects name {orb}: it can only speak for its own"],
    [!!m.network && !!m.requires, "a thread is a network or an extension, not both"],
  ];
  return wrong.filter(([bad]) => bad).map(([, why]) => why);
}

// agx.json, per docs/threads/spec.mdx#the-manifest. Unknown keys are refused, because a key this code
// silently ignores is a promise nobody is keeping.
export const Manifest = Shape.superRefine((m, ctx) => {
  for (const message of broken(m)) ctx.addIssue({ code: "custom", message });
});

const Before15 = z.looseObject({
  implements: z.array(z.string()).optional(),
  tape: z.object({ simulated: z.boolean() }).optional(),
  contributes: z.object({ actions: z.array(z.string()).optional() }).optional(),
  permissions: z.array(z.string()),
});

/**
 * A release already stored. It can't change, because it is named by its bytes, so one from before
 * build plan 1.5 is read in today's words. It isn't held to today's rules: an orb may be pinned to it.
 */
export function parseStored(raw: unknown): Manifest {
  const raw_ = z.looseObject({}).parse(raw);
  if ("capabilities" in raw_ || !("implements" in raw_)) return Shape.parse(raw_);
  const { implements: declared = [], tape, contributes: _, permissions, ...rest } = Before15.parse(raw_);
  const trades = declared.includes("trade");
  const bars = declared.includes("ohlc");
  const quotes = declared.includes("quote");
  return Shape.parse({
    ...rest,
    permissions: permissions.filter((p) => p !== "actions:trade"),
    capabilities: {
      ...(tape?.simulated ? { simulated: true } : {}),
      ...("network" in rest ? { statement: {} } : {}),
      ...(bars || quotes ? { market_data: { ...(bars ? { intervals: ["1m", "1h"], history_days: 0 } : {}), ...(quotes ? { quotes: true } : {}) } } : {}),
      ...(trades ? { instruments: { kinds: ["spot"] }, trade: { order_types: ["market", "stop"], sides: ["long", "short"], reduce_only: true } } : {}),
    },
  });
}

export const kindOf = (m: Manifest) => (m.network ? "network" : m.requires ? "extension" : "data");
export const isSimulated = (m: Manifest) => m.capabilities.simulated === true;
/** A simulated network with a statement is a venue of its own, such as a testnet. Every other paper orb uses the paper venue. */
export const isOwnVenue = (network: Manifest) => isSimulated(network) && !!network.capabilities.statement;
export const servesQuotes = (m: Manifest) => m.capabilities.market_data?.quotes === true;

/** Does this extension go on an orb made by that network thread? */
export function fitsNetwork(extension: Manifest, network: Manifest): boolean {
  if (!extension.requires || !network.network) return false;
  const at = extension.requires.network.indexOf("@");
  const id = extension.requires.network.slice(0, at);
  const range = extension.requires.network.slice(at + 1);
  return id === network.network.id && Bun.semver.satisfies(network.version, range);
}

/** True if this release asks for nothing the installed one didn't have, per the spec's table. */
export function asksForNothingNew(next: Manifest, installed: Manifest): boolean {
  const within = (a: readonly string[] = [], b: readonly string[] = []) => a.every((x) => b.includes(x));
  const [n, i] = [next.capabilities, installed.capabilities];
  const turnsOn = (a?: boolean, b?: boolean) => a === true && b !== true;
  return (
    within(next.hosts, installed.hosts) &&
    within(next.permissions, installed.permissions) &&
    within(next.publishes, installed.publishes) &&
    within(next.subscribes, installed.subscribes) &&
    next.network?.custody === installed.network?.custody &&
    (n.simulated === true) === (i.simulated === true) &&
    within(n.instruments?.kinds, i.instruments?.kinds) &&
    (!n.trade || !!i.trade) &&
    within(n.trade?.order_types, i.trade?.order_types) &&
    within(n.trade?.sides, i.trade?.sides) &&
    !turnsOn(n.trade?.reduce_only, i.trade?.reduce_only) &&
    !turnsOn(n.trade?.brackets, i.trade?.brackets) &&
    (!n.transfer || !!i.transfer) &&
    within(n.transfer?.assets, i.transfer?.assets) &&
    (!n.sign || !!i.sign) &&
    within(n.sign?.chains, i.sign?.chains) &&
    within(n.sign?.standards, i.sign?.standards) &&
    (!n.credentials || !!i.credentials) &&
    within(n.credentials?.kinds, i.credentials?.kinds)
  );
}
