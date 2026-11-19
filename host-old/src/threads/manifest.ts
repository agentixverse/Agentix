import { z } from "zod";
import { Capabilities as SpecCapabilities, Manifest as SpecManifest, SHAPES } from "@agentix/spec";
import { modeProblem, OrderType, type Trade } from "../modes";

// The shape moved to @agentix/spec (build plan 6.1b), and is imported here. This file keeps the rules
// that cross fields (`broken`), and narrows `order_types` to the names the built modes have.
const some = <T extends z.ZodType>(item: T) => z.array(item).min(1);

const Capabilities = SpecCapabilities.extend({
  // One key per mode. What's under each is checked by that mode, in `broken`.
  trade: z.record(z.string(), z.looseObject({ order_types: some(OrderType), brackets: z.boolean().optional() })).optional(),
});
export type Capabilities = z.infer<typeof Capabilities>;

// The shape alone. A stored release keeps this; a new one must also pass the rules below.
const Shape = SpecManifest.extend({ capabilities: Capabilities.default({}) });
export type Manifest = z.infer<typeof Shape>;

const isOrigin = (h: string) => {
  try {
    const u = new URL(h);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin === h;
  } catch {
    return false;
  }
};

/** The tools capabilities own (capabilities "What each capability must serve"). A tool of its own can't take one of these names. */
export const CAPABILITY_TOOLS: readonly string[] = ["bars", "quote", "depth", "mark", "funding", "items", "instruments", "trade", "cancel", "status", "statement", "transfer"];
/** The tools that move money: only the door calls them (tools rule 1). */
export const MONEY_TOOLS: readonly string[] = ["trade", "cancel", "transfer"];

const isEmpty = (schema: unknown) => typeof schema === "object" && schema !== null && Object.keys(schema).length === 0;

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
    [!!c.trade && !Object.keys(c.trade).length, "trade needs at least one mode"],
    ...Object.entries(c.trade ?? {}).flatMap(([name, settings]): [boolean, string][] => [
      [!settings.order_types.includes("market"), `${name}'s order_types must include market, so a kill can always close`],
      [!!settings.brackets && !settings.order_types.includes("stop_loss"), `${name}'s brackets need stop_loss`],
      [!!modeProblem(name, settings, kinds), modeProblem(name, settings, kinds) ?? ""],
    ]),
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
    // An origin and nothing else: where a thread says it talks to, which you see at install.
    [m.hosts.some((h) => !isOrigin(h)), "hosts lists origins, such as https://api.example.com: a scheme of http or https, a name, and a port if it isn't the default"],
    [!!(c.statement || c.trade || c.transfer || c.sign) && !m.account, "it touches your account, so it must say how in account"],
    [!!m.network && !!m.requires, "a thread is a network or an extension, not both"],
    // rooms, tools, listens and calls (manifest "Refused when"; build plan 6.2b)
    ...Object.keys(m.rooms ?? {}).map((room): [boolean, string] => [room.split(".")[1] !== m.name, `${room}: a thread publishes only under its own name, as <kind>.${m.name}.…`]),
    // An empty schema takes anything, so it types nothing (rooms rule 13). Checked here, on a new release
    // only: a stored release keeps the shape it was released with (parseStored).
    ...Object.entries(m.rooms ?? {}).map(([room, r]): [boolean, string] => [isEmpty(r.body), `${room}: an empty schema takes anything: declare the item's shape (rooms rule 13)`]),
    ...(c.data?.topics ?? []).map((t): [boolean, string] => [isEmpty(t.body), `data.${m.name}.${t.name}: an empty schema takes anything: declare the item's shape (rooms rule 13)`]),
    ...Object.entries(m.tools ?? {}).flatMap(([tool, t]) => (["input", "output"] as const).map((k): [boolean, string] => [isEmpty((t as Record<string, unknown>)[k]), `${tool}: an empty ${k} schema takes anything: declare its shape (rooms rule 13)`])),
    ...Object.keys(m.tools ?? {}).map((tool): [boolean, string] => [CAPABILITY_TOOLS.includes(tool), `${tool}: a tool of its own can't take a name a capability owns`]),
    ...(m.calls ?? []).map((tool): [boolean, string] => [!/^[a-z0-9][a-z0-9-]*\.[a-z_][a-z0-9_]*$/.test(tool), `${tool}: a call names a tool as <thread>.<tool>`]),
    ...(m.calls ?? []).map((tool): [boolean, string] => [MONEY_TOOLS.includes(tool.split(".")[1] ?? ""), `${tool}: only the door calls a tool that moves money`]),
  ];
  return wrong.filter(([bad]) => bad).map(([, why]) => why);
}

// agx.json, per docs/reference/threads/manifest.mdx. Unknown keys are refused, because a key this code
// silently ignores is a promise nobody is keeping.
export const Manifest = Shape.superRefine((m, ctx) => {
  for (const message of broken(m)) ctx.addIssue({ code: "custom", message });
});

/** A release already stored. It isn't held to today's rules: an orb may be using it, and it can't change, because it is named by its bytes. */
export const parseStored = (raw: unknown): Manifest => {
  const was = BeforeModes.safeParse(raw);
  return Shape.parse(withoutOldBus(was.success ? was.data : raw));
};
/**
 * A release stored before build plan 6.2e may name the old bus's subjects and reads, which nothing reads
 * any more, and call spot's stop `stop`, which is `stop_loss` now, as the spot order says.
 */
function withoutOldBus(raw: unknown): unknown {
  const m = z.record(z.string(), z.unknown()).safeParse(raw);
  if (!m.success) return raw;
  const { publishes: _p, subscribes: _s, reads: _r, ...rest } = m.data;
  // A topic stored before build plan 6.3b may have no body schema. It stays readable; its items are checked
  // against the empty schema, which takes anything, as they were. A new release must declare one.
  const data = z.object({ data: z.object({ topics: z.array(z.record(z.string(), z.unknown())) }).passthrough() }).passthrough().safeParse(rest.capabilities);
  if (data.success) rest.capabilities = { ...data.data, data: { ...data.data.data, topics: data.data.data.topics.map((t) => ({ body: {}, ...t })) } };
  const caps = z.object({ trade: z.record(z.string(), z.looseObject({ order_types: z.array(z.string()) })) }).passthrough().safeParse(rest.capabilities);
  if (!caps.success) return rest;
  const trade = Object.fromEntries(Object.entries(caps.data.trade).map(([mode, settings]) => [mode, { ...settings, order_types: settings.order_types.map((t) => (t === "stop" ? "stop_loss" : t)) }]));
  return { ...rest, capabilities: { ...caps.data, trade } };
}
/** A release stored before modes said `trade: { order_types, sides }`, and everything it traded was spot. */
const BeforeModes = z.looseObject({
  capabilities: z.looseObject({ trade: z.strictObject({ order_types: some(OrderType), sides: z.array(z.string()), reduce_only: z.boolean().optional(), brackets: z.boolean().optional() }) }),
}).transform((m) => {
  const { order_types, brackets } = m.capabilities.trade;
  return { ...m, capabilities: { ...m.capabilities, trade: { spot: { order_types, ...(brackets === undefined ? {} : { brackets }) } } } };
});
export type { Trade };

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

/**
 * The rooms a thread's capabilities imply, from capabilities "What each capability must serve": each pattern,
 * the spec shape of its body (or a topic's own schema), and the tool that serves its past. One list, read by
 * the router (declared.ts) and by rule 12 (releases.ts).
 */
export function impliedRoomList(m: Manifest): { pattern: string; shape?: string; schema?: object; history?: string }[] {
  const c = m.capabilities;
  const md = c.market_data;
  return [
    ...(md?.intervals?.length ? [{ pattern: `market.${m.name}.{assets}.bar.{interval}`, shape: "room.bar", history: "bars" }] : []),
    ...(md?.quotes ? [{ pattern: `market.${m.name}.{assets}.quote`, shape: "room.quote" }] : []),
    ...(md?.depth ? [{ pattern: `market.${m.name}.{assets}.depth`, shape: "room.depth" }] : []),
    // A data room's body is the topic's own schema, which every topic declares (rooms rule 13; data rule 3).
    ...(c.data?.topics ?? []).map((t) => ({ pattern: `data.${m.name}.${t.name}`, schema: t.body as object, history: "items" })),
    ...(c.trade ? [{ pattern: "orders.{orb}.report", shape: "room.orders-report" }] : []),
    ...(c.statement ? [{ pattern: "statement.{orb}", shape: "room.statement" }] : []),
  ];
}

/** Each room a release declares, with its body's schema: implied rooms, with the spec's bodies, then its own rooms and topics. */
export function releasedRooms(m: Manifest): [string, unknown][] {
  const implied = impliedRoomList(m).map((r): [string, unknown] => [r.pattern, r.schema ?? z.toJSONSchema(SHAPES[r.shape!]!, { target: "draft-2020-12" })]);
  return [...implied, ...Object.entries(releasedBodies(m))];
}

/** Each room a manifest releases, by name, with its body's schema: its own rooms and its data topics' (rooms rule 12). */
export function releasedBodies(m: Manifest): Record<string, unknown> {
  return {
    ...Object.fromEntries(Object.entries(m.rooms ?? {}).map(([pattern, room]) => [pattern, room.body])),
    ...Object.fromEntries((m.capabilities.data?.topics ?? []).map((t) => [`data.${m.name}.${t.name}`, t.body])),
  };
}

/** True if this release asks for nothing the installed one didn't have, per the spec's table. */
export function asksForNothingNew(next: Manifest, installed: Manifest): boolean {
  const within = (a: readonly string[] = [], b: readonly string[] = []) => a.every((x) => b.includes(x));
  const [n, i] = [next.capabilities, installed.capabilities];
  const turnsOn = (a?: boolean, b?: boolean) => a === true && b !== true;
  return (
    within(next.hosts, installed.hosts) &&
    within(next.permissions, installed.permissions) &&
    within(next.listens?.map((entry) => entry.room), installed.listens?.map((entry) => entry.room)) &&
    within(next.calls, installed.calls) &&
    next.network?.custody === installed.network?.custody &&
    (n.simulated === true) === (i.simulated === true) &&
    within(n.instruments?.kinds, i.instruments?.kinds) &&
    Object.entries(n.trade ?? {}).every(([mode, s]) => {
      const had = i.trade?.[mode];
      return !!had && within(s.order_types, had.order_types) && !turnsOn(s.brackets, had.brackets);
    }) &&
    (!n.transfer || !!i.transfer) &&
    within(n.transfer?.assets, i.transfer?.assets) &&
    (!n.sign || !!i.sign) &&
    within(n.sign?.chains, i.sign?.chains) &&
    within(n.sign?.standards, i.sign?.standards) &&
    (!n.credentials || !!i.credentials) &&
    within(n.credentials?.kinds, i.credentials?.kinds)
  );
}
