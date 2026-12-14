import { z } from "zod";
import { Capabilities as SpecCapabilities, Manifest as SpecManifest, SHAPES } from "@agentix/spec";
import { modeProblem, OrderType, type Trade } from "@agentix/modes";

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

/** The tools capabilities own. A tool of its own can't take one of these names. */
export const CAPABILITY_TOOLS: readonly string[] = [
  "bars",
  "quote",
  "quotes",
  "depth",
  "mark",
  "funding",
  "items",
  "assets",
  "instruments",
  "trade",
  "cancel",
  "status",
  "statement",
  "transfer",
];
/** The tools that move money: only the door calls them. */
export const MONEY_TOOLS: readonly string[] = ["trade", "cancel", "transfer"];

const isEmpty = (schema: unknown) => typeof schema === "object" && schema !== null && Object.keys(schema).length === 0;

/** What is wrong with a manifest, per the spec's tables. Each answer is one rule. */
function broken(m: Manifest): string[] {
  const c = m.capabilities;
  const kinds = c.instruments?.kinds ?? [];
  const md = c.market_data;
  const has = (...k: string[]) => k.some((x) => (kinds as string[]).includes(x));
  const can = m.permissions as string[];
  const shape = kindOf(m);
  const wrong: [boolean, string][] = [
    // who can declare what
    [shape === "data" && !!(c.trade || c.transfer), "a data thread has no orb, so it can't trade or transfer"],
    [shape === "data" && !!c.sign, "a data thread can't sign"],
    [shape === "data" && !!c.instruments && !md, "a data thread declares instruments only with market_data"],
    [shape === "network" && !c.statement && c.simulated !== true, "a network thread must declare statement"],
    [shape === "data" && !!c.statement, "only a network thread declares statement: an orb has one account"],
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
    [c.simulated === true && c.fork === true, "a simulated thread is already fake money; it doesn't declare fork"],
    [!!c.credentials && !can.includes("secrets"), "credentials need the secrets permission"],
    [m.network?.custody === "thread" && c.simulated !== true && !c.credentials, "a live thread-custody network needs credentials"],
    // An origin and nothing else: where a thread says it talks to, which you see at install.
    [
      m.hosts.some((h) => !isOrigin(h)),
      "hosts lists origins, such as https://api.example.com: a scheme of http or https, a name, and a port if it isn't the default",
    ],
    [!!(c.statement || c.trade || c.transfer || c.sign) && !m.account, "it touches your account, so it must say how in account"],
    // rooms, tools, listens and calls
    ...Object.keys(m.rooms ?? {}).map((room): [boolean, string] => [
      room.split(".")[1] !== m.name,
      `${room}: a thread publishes only under its own name, as <kind>.${m.name}.…`,
    ]),
    ...Object.entries(m.rooms ?? {}).map(([room, r]): [boolean, string] => [
      isEmpty(r.body),
      `${room}: an empty schema takes anything: declare the item's shape (rooms rule 13)`,
    ]),
    ...(c.data?.topics ?? []).map((t): [boolean, string] => [
      isEmpty(t.body),
      `data.${m.name}.${t.name}: an empty schema takes anything: declare the item's shape (rooms rule 13)`,
    ]),
    ...Object.entries(m.tools ?? {}).flatMap(([tool, t]) =>
      (["input", "output"] as const).map((k): [boolean, string] => [
        isEmpty((t as Record<string, unknown>)[k]),
        `${tool}: an empty ${k} schema takes anything: declare its shape (rooms rule 13)`,
      ]),
    ),
    ...Object.keys(m.tools ?? {}).map((tool): [boolean, string] => [
      CAPABILITY_TOOLS.includes(tool),
      `${tool}: a tool of its own can't take a name a capability owns`,
    ]),
  ];
  return wrong.filter(([bad]) => bad).map(([, why]) => why);
}

// agx.json manifest validation.
export const Manifest = Shape.superRefine((m, ctx) => {
  for (const message of broken(m)) ctx.addIssue({ code: "custom", message });
});

/** A release already stored. Normalizes legacy keys on read rather than crashing boot. */
export const parseStored = (raw: unknown): Manifest => {
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    const hasLegacyKey = "group" in record || "requires" in record || "calls" in record;
    const rawCategories = Array.isArray(record.categories) ? record.categories : null;
    const hasLegacyPaperCategory = rawCategories?.includes("paper") ?? false;
    if (hasLegacyKey || hasLegacyPaperCategory) {
      const { group: _g, requires: _r, calls: _c, ...rest } = record;
      if (hasLegacyPaperCategory && rawCategories) {
        const mapped = [...new Set(rawCategories.map((c) => (c === "paper" ? "exchange" : c)))];
        rest.categories = mapped;
      }
      return Shape.parse(rest);
    }
  }
  return Shape.parse(raw);
};
export type { Trade };

/** A network thread makes orbs and owns all they can do; any other thread is a data thread. */
export const kindOf = (m: Pick<Manifest, "network">) => (m.network ? "network" : "data");
export const isSimulated = (m: Manifest) => m.capabilities.simulated === true;
export const isOffline = (m: Manifest) => m.offline === true;
export const supportsFork = (m: Manifest) => m.capabilities.fork === true;
/** A simulated network with a statement is a venue of its own, such as a testnet. Every other paper orb uses the paper venue. */
export const isOwnVenue = (network: Manifest) => isSimulated(network) && !!network.capabilities.statement;
export const servesQuotes = (m: Manifest) => m.capabilities.market_data?.quotes === true;

/**
 * The rooms a thread's capabilities imply: each pattern, the spec shape of its body (or a topic's own schema),
 * and the tool that serves its past.
 */
export function impliedRoomList(m: Manifest): { pattern: string; shape?: string; schema?: object; history?: string }[] {
  const c = m.capabilities;
  const md = c.market_data;
  return [
    ...(md?.intervals?.length ? [{ pattern: `market.${m.name}.{assets}.bar.{interval}`, shape: "room.bar", history: "bars" }] : []),
    ...(md?.quotes ? [{ pattern: `market.${m.name}.{assets}.quote`, shape: "room.quote" }] : []),
    ...(md?.depth ? [{ pattern: `market.${m.name}.{assets}.depth`, shape: "room.depth" }] : []),
    ...(md?.marks ? [{ pattern: `market.${m.name}.{assets}.mark`, shape: "room.mark" }] : []),
    ...(md?.funding ? [{ pattern: `market.${m.name}.{assets}.funding`, shape: "room.funding" }] : []),
    ...(c.data?.topics ?? []).map((t) => ({ pattern: `data.${m.name}.${t.name}`, schema: t.body as object, history: "items" })),
    ...(c.trade ? [{ pattern: `orders.${m.name}.report`, shape: "room.orders-report" }] : []),
    ...(c.statement ? [{ pattern: `statement.${m.name}`, shape: "room.statement" }] : []),
  ];
}

/** Each room a release declares, with its body's schema: implied rooms, with the spec's bodies, then its own rooms and topics. */
export function releasedRooms(m: Manifest): [string, unknown][] {
  const implied = impliedRoomList(m).map((r): [string, unknown] => [
    r.pattern,
    r.schema ?? z.toJSONSchema(SHAPES[r.shape!]!, { target: "draft-2020-12" }),
  ]);
  return [...implied, ...Object.entries(releasedBodies(m))];
}

/** Each room a manifest releases, by name, with its body's schema: its own rooms and its data topics'. */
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
    within(
      next.listens?.map((entry) => entry.room),
      installed.listens?.map((entry) => entry.room),
    ) &&
    next.network?.custody === installed.network?.custody &&
    (n.simulated === true) === (i.simulated === true) &&
    within(n.instruments?.kinds, i.instruments?.kinds) &&
    Object.entries(n.trade ?? {}).every(([mode, s]) => {
      const had = i.trade?.[mode];
      return !!had && within(s.order_types, had.order_types) && !turnsOn(s.brackets, had.brackets);
    }) &&
    (!n.transfer || !!i.transfer) &&
    within(n.transfer?.assets, i.transfer?.assets) &&
    (!n.credentials || !!i.credentials) &&
    within(n.credentials?.kinds, i.credentials?.kinds)
  );
}
