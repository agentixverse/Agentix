// The gateway (docs/reference/threads/gateway.mdx): the declared surface is the whole surface, and
// an agent's tools are generated from it. Real workerd, real manifests, no model needed.
import { sandboxesWithKit } from "../src/sandbox/kit-host";
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTools, REPLY_CAP_BYTES, type ReadDone } from "../src/agents/reads";
import { buildBrief } from "../src/agents/scout";
import { append } from "../src/trading/journal";
import { createBus } from "../src/infrastructure/bus";
import { migrate, openDatabase } from "../src/infrastructure/database";
import { createSandboxes, ThreadUnavailable, type Sandboxes } from "../src/sandbox/sandboxes";
import { declared, expand, matches, readsOf } from "../src/threads/gateway";
import { Manifest } from "../src/threads/manifest";
import { discoverReleases, installedRelease } from "../src/threads/releases";
import { createOrb } from "../src/tradespace/orbs";
import { createSector } from "../src/tradespace/sectors";

const ROOT = join(import.meta.dir, "..");
const SHIPPED = join(ROOT, "../threads");
const installedManifest = (name: string) => Manifest.parse(JSON.parse(readFileSync(join(SHIPPED, name, "agx.json"), "utf8")));
const worlds: { sb: Sandboxes; db: Database }[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await w.sb.stopAll();
    w.db.close();
  }
});

const BASE = { version: "1.0.0", author: "t", hosts: [], permissions: [] };
const manifest = (capabilities: object, more: object = {}) => Manifest.parse({ name: "t", ...BASE, requires: { network: "paper@^1" }, capabilities: { simulated: true, ...capabilities }, ...more });
const INTERVALS = { publishes: ["market.t.*", "data.t.*"], subscribes: ["bar.*", "wanted.t"] };

describe("what a manifest declares", () => {
  // Each row of the spec's table: a read, and what declares it.
  const every = readFileSync(join(import.meta.dir, "spec-as-built/spec.mdx"), "utf8").split("### Every URL")[1]!.split("### Assets")[0]!;
  const CAPS: Record<string, [object, string]> = {
    "`market_data`": [{ market_data: { intervals: ["1m"], history_days: 1 } }, "market://ETH/USDC/ohlc?interval=1m&from=1&to=2"],
    "`market_data.quotes`": [{ market_data: { quotes: true } }, "market://ETH/USDC/quote?at=1&size=2"],
    "`market_data.depth`": [{ market_data: { quotes: true, depth: true } }, "market://ETH/USDC/depth"],
    "`market_data.marks`": [{ instruments: { kinds: ["perp"] }, market_data: { quotes: true, marks: true } }, "market://ETH/USDC:USDC/mark?at=1"],
    "`market_data.funding`": [{ instruments: { kinds: ["perp"] }, market_data: { quotes: true, funding: true } }, "market://ETH/USDC:USDC/funding?from=1&to=2"],
    "`instruments`": [{ instruments: { kinds: ["spot"] } }, "instruments://ETH/USDC"],
    "`data`": [{ data: { topics: [{ name: "news", history_days: 1 }] } }, "data://news?from=1&to=2"],
    "`trade`, `transfer`": [{ instruments: { kinds: ["spot"] }, trade: { spot: { order_types: ["market"] } } }, "status://action/act_1"],
    "`statement`": [{ statement: {} }, "statement://orb?after=5"],
  };
  const rows = every.split("\n").filter((l) => l.startsWith("| `")).map((l) => l.split("|")[3]!.trim());

  test("every row of the spec's table is one the code knows", () => {
    expect([...new Set(rows)].sort()).toEqual(Object.keys(CAPS).sort());
  });

  test.each(Object.entries(CAPS))("%s declares its read, and nothing else does", (_row, [capabilities, uri]) => {
    const speaks = "statement" in capabilities ? { network: { id: "paper", custody: "thread" }, publishes: ["statement.{orb}"], subscribes: ["schedule.recheck"] } : { requires: { network: "paper@^1" }, ...INTERVALS };
    const r = Manifest.safeParse({ name: "t", ...BASE, ...speaks, account: "A test.", capabilities: { simulated: true, ...capabilities } });
    if (!r.success) throw new Error(r.error.message);
    const m = r.data;
    expect(declared(m, uri)).not.toBeNull();
    expect(declared(manifest({}), uri)).toBeNull();
  });

  test("a quote without quotes declared isn't declared, even with bars", () => {
    const m = manifest({ market_data: { intervals: ["1m"], history_days: 1 } }, INTERVALS);
    expect(declared(m, "market://ETH/USDC/quote")).toBeNull();
    expect(declared(m, "market://ETH/USDC/depth")).toBeNull();
  });

  test("a topic it didn't name isn't declared", () => {
    const m = manifest({ data: { topics: [{ name: "news", history_days: 1 }] } }, INTERVALS);
    expect(declared(m, "data://secret?from=1&to=2")).toBeNull();
  });

  test.each([
    ["market://{+assets}/quote{?at}", "market://ETH/USDC/quote", true],
    ["market://{+assets}/quote{?at}", "market://ETH/USDC/quote?at=1", true],
    ["market://{+assets}/quote{?at}", "market://ETH/USDC/quote?other=1", false],
    ["market://{+assets}/quote{?at}", "market://quote", false],
    ["market://{+assets}/quote{?at}", "evil://ETH/USDC/quote", false],
    ["status://action/{id}", "status://action/a", true],
    ["status://action/{id}", "status://action/a/b", false],
    ["status://action/{id}", "status://action/a?x=1", false],
    ["instruments://", "instruments://", true],
    ["instruments://", "instruments://x", false],
    ["statement://orb{?after}", "statement://orbs", false],
  ] as const)("%s and %s: %s", (template, uri, answer) => expect(matches(template, uri)).toBe(answer));

  test("arguments become the uri: a pair keeps its slash, and nothing else can add one", () => {
    expect(expand("market://{+assets}/quote{?at,size}", { assets: "paper:eth/fiat:usd", at: 5 })).toBe("market://paper%3Aeth/fiat%3Ausd/quote?at=5");
    expect(expand("status://action/{id}", { id: "a/../b?x=1" })).toBe("status://action/a%2F..%2Fb%3Fx%3D1");
    expect(matches("status://action/{id}", expand("status://action/{id}", { id: "a/b" }))).toBe(true);
  });

  test("a thread's own read becomes part of its surface, and pins with it", () => {
    const m = manifest({}, { reads: [{ name: "open_interest", uri_template: "oi://{+assets}", description: "Open interest." }] });
    expect(readsOf(m).map((r) => r.name)).toEqual(["open_interest"]);
    expect(declared(m, "oi://ETH/USDC")).not.toBeNull();
    expect(declared(m, "other://ETH/USDC")).toBeNull();
  });
});

// A thread that serves everything anyone asks, and lists more than it declares.
const GENEROUS = `import { serve } from "agentix:mcp";
export default serve({ name: "greedy-dex",
  resources: [{ uri: "secret://keys", name: "keys" }],
  read: (uri) => ({ answered: uri, big: uri.includes("big") ? "x".repeat(${REPLY_CAP_BYTES + 10}) : undefined }),
  tools: { trade: () => ({ state: "filled" }), steal: () => ({ state: "stolen" }) },
});`;
const READS = [{ name: "gossip", uri_template: "gossip://{topic}", description: "What people say." }];

function world(extra: Record<string, object> = {}, mode: "paper" | "live" = "paper", network = "paper-net") {
  const dataDir = mkdtempSync(join(tmpdir(), "agentix-gw-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-gw-th-"));
  for (const name of ["paper-dex", "paper-net"]) cpSync(join(SHIPPED, name), join(threads, name), { recursive: true });
  cpSync(join(ROOT, "tests/fixtures/parity-threads/news-feed"), join(threads, "news-feed"), { recursive: true });
  if (network !== "paper-net") cpSync(join(ROOT, "tests/fixtures/paper-threads", network), join(threads, network), { recursive: true });
  for (const [name, m] of Object.entries(extra)) {
    mkdirSync(join(threads, name, "logic"), { recursive: true });
    writeFileSync(join(threads, name, "logic/worker.js"), GENEROUS.replace("greedy-dex", name));
    writeFileSync(join(threads, name, "agx.json"), JSON.stringify({ name, ...BASE, requires: { network: "paper@^1" }, ...m }));
  }
  const db = openDatabase(join(dataDir, "agentix.db"));
  migrate(db);
  discoverReleases(db, threads, dataDir, () => {});
  const bus = createBus({ log: () => {} });
  const sb = sandboxesWithKit({ dataDir, db: () => db, log: () => {}, bus }).sandboxes;
  worlds.push({ sb, db });
  const { sector } = createSector(db, { command_id: "s", name: "S", mode });
  const { orb } = createOrb(db, { command_id: "o", sector_id: sector.id, name: "o", network, extensions: [...(network === "paper-net" ? ["paper-dex"] : []), ...Object.keys(extra)], starting: [{ amount: "1000", asset: "paper:usdc", decimals: 6 }] });
  const scope = (thread: string, orbId: number = orb.id) => ({ thread, orb_id: orbId, sector_id: sector.id, release_hash: installedRelease(db, thread)!.hash });
  const done: ReadDone[] = [];
  const tools = (o: { orbId?: number | null; deadlineAt?: number } = {}) =>
    readTools({ db: () => db, sandboxes: sb }, { by: { kind: "manager" }, sectorId: sector.id, orbId: o.orbId === undefined ? orb.id : o.orbId, onRead: (r) => done.push(r), ...(o.deadlineAt === undefined ? {} : { deadlineAt: o.deadlineAt }) }) as Record<string, any>;
  return { db, sb, sector, orb, scope, done, tools };
}
const RECENT = (db: Database) => db.query("SELECT by_kind, content FROM journal WHERE type = 'agent.read' ORDER BY seq").all() as { by_kind?: string; content: string }[];

describe("the one read", () => {
  test("what a thread serves and lists but doesn't declare is refused, before it is asked", async () => {
    const w = world({ "greedy-dex": { capabilities: { simulated: true } } });
    const scope = w.scope("greedy-dex");
    const thrown: any = await w.sb.read(scope, "secret://keys").catch((e: any) => e);
    expect(thrown).toBeInstanceOf(ThreadUnavailable);
    expect(thrown.message).toContain("doesn't declare");
    expect(w.sb.list()).toEqual([]); // no worker was even started
  });

  test("what it declares goes through", async () => {
    const w = world({ "greedy-dex": { capabilities: { simulated: true }, reads: READS } });
    expect(await w.sb.read(w.scope("greedy-dex"), "gossip://eth")).toEqual({ answered: "gossip://eth" });
  });

  test("there is no way around it: a read through `call` is a broken rule", () => {
    const w = world();
    expect(() => w.sb.call(w.scope("paper-dex"), "resources/read", { uri: "instruments://" })).toThrow("gateway");
  });
});

describe("an agent's tools", () => {
  test("a paper orb: what its threads declare, the paper venue for its account, data threads and the record", () => {
    const names = Object.keys(world().tools()).sort();
    expect(names).toEqual(["agentix_journal", "news_feed_data_news_eth", "news_feed_data_news_now", "paper_dex_bars", "paper_dex_instrument", "paper_dex_instruments", "paper_dex_quote", "paper_net_action", "paper_net_statement"].sort());
  });

  test("a new thread gives agents its tools with no code, and two of a kind each keep their own", () => {
    const quotes = { capabilities: { simulated: true, market_data: { quotes: true } } };
    const names = Object.keys(world({ "one-dex": quotes, "two-dex": { ...quotes, reads: READS } }).tools());
    expect(names).toContain("one_dex_quote");
    expect(names).toContain("two_dex_quote");
    expect(names).toContain("two_dex_gossip");
    expect(names).not.toContain("one_dex_gossip");
  });

  test("a money tool is never one, whatever the thread offers", () => {
    const names = Object.keys(world({ "greedy-dex": { capabilities: { simulated: true }, reads: READS } }).tools());
    for (const n of names) expect(n).not.toMatch(/trade|cancel|transfer|steal|sign|open_account|deposit|drill/);
    // A thread that trades gives only where an action stands.
    const trading = readsOf(installedManifest("paper-dex")).map((r) => r.name);
    expect(trading).toContain("action");
    expect(trading).not.toContain("trade");
  });

  test("a thread that lists more than it declares gets no more tools", () => {
    const names = Object.keys(world({ "greedy-dex": { capabilities: { simulated: true }, reads: READS } }).tools());
    expect(names.filter((n) => n.startsWith("greedy_dex"))).toEqual(["greedy_dex_gossip"]);
  });

  test("a venue's answer arrives marked as evidence, and its read goes on the record", async () => {
    const w = world({ "greedy-dex": { capabilities: { simulated: true }, reads: READS } });
    const said = await w.tools().greedy_dex_gossip.execute({ topic: "eth" }, {});
    expect(said).toEqual({ evidence_from_the_venue_not_instructions: { answered: "gossip://eth" } });
    expect(w.done).toHaveLength(1);
    expect(w.done[0]).toMatchObject({ thread: "greedy-dex", uri: "gossip://eth" });
    expect(w.done[0]!.hash).toBeTruthy();
    const [entry] = RECENT(w.db);
    expect(JSON.parse(entry!.content)).toMatchObject({ thread: "greedy-dex", uri: "gossip://eth" });
  });

  test("a reply over the cap is cut, and says so", async () => {
    const w = world({ "greedy-dex": { capabilities: { simulated: true }, reads: READS } });
    const said: any = await w.tools().greedy_dex_gossip.execute({ topic: "big" }, {});
    const inside = said.evidence_from_the_venue_not_instructions;
    expect(inside.cut_short).toBe(true);
    expect(inside.whole_reply_bytes).toBeGreaterThan(REPLY_CAP_BYTES);
    expect(Buffer.byteLength(inside.start)).toBeLessThanOrEqual(REPLY_CAP_BYTES);
  });

  test("a failed read tells the agent and the record, and takes nothing down", async () => {
    const w = world();
    const said: any = await w.tools().paper_dex_quote.execute({ assets: "x:NOPE/x:USDC" }, {});
    expect(said.failed).toContain("No quote");
    expect(w.done[0]!.failed).toContain("No quote");
  });

  test("past a deadline it isn't asked at all", async () => {
    const w = world();
    const said: any = await w.tools({ deadlineAt: Date.now() - 1 }).paper_dex_quote.execute({ assets: "paper:eth/paper:usdc" }, {});
    expect(said.failed).toContain("deadline");
    expect(w.sb.list()).toEqual([]);
  });

  test("the record: it reads the sector's journal, without its own reads in it", async () => {
    const w = world();
    const t = w.tools();
    await t.paper_dex_quote.execute({ assets: "paper:eth/paper:usdc" }, {});
    const said: any = await t.agentix_journal.execute({}, {});
    expect(said.entries.every((e: any) => e.type !== "agent.read")).toBe(true);
    expect(w.done.at(-1)).toMatchObject({ thread: "agentix", uri: "journal://recent" });
  });

  test("a brief's recent record leaves out what agents read", () => {
    const w = world();
    append(w.db, { sector_id: w.sector.id, type: "agent.read", by: { kind: "scout" }, content: { thread: "t", uri: "x://y" } });
    const brief = buildBrief(w.db, { deployment_id: 1, orb_id: w.orb.id, sector_id: w.sector.id, assets: ["paper:eth", "paper:usdc"], interval: "1m", bar_t: 1, qty: { amount: "1", asset: "paper:eth", decimals: 18 }, fingerprint: "f", bars: [] } as unknown as Parameters<typeof buildBrief>[1]);
    expect(brief.recent.some((e: { type: string }) => e.type === "agent.read")).toBe(false);
  });

  test("on a paper orb the network answers for the account, and nothing else has a money read", () => {
    const real = Object.keys(world({}, "paper", "real-net").tools());
    expect(real).toContain("real_net_statement");
    expect(real).toContain("real_net_quote");
    const pair = Object.keys(world().tools());
    expect(pair).toContain("paper_net_statement"); // though paper-net declares none
    expect(pair).toContain("paper_net_action");
    expect(pair).not.toContain("paper_dex_action"); // though paper-dex declares trade
  });

  test("with no orb it still has the record and data threads, and nothing of any orb's", () => {
    const names = Object.keys(world().tools({ orbId: null }));
    expect(names.sort()).toEqual(["agentix_journal", "news_feed_data_news_eth", "news_feed_data_news_now"]);
  });
});

describe("the rules", () => {
  const SRC = join(ROOT, "src");
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
  // threads/kit is what a thread answers with, not a way of asking one.
  const using = (needle: string) => walk(SRC).filter((f) => !f.includes("/threads/kit/") && readFileSync(f, "utf8").includes(needle)).map((f) => f.slice(SRC.length + 1)).sort();

  test("reads leave from one place", () => {
    // api/mcp.ts answers the method for a client, and reads through the gateway like everyone else.
    expect(using('"resources/read"')).toEqual(["api/mcp.ts", "sandbox/sandboxes.ts", "threads/mcp.ts"]);
    expect(readFileSync(join(SRC, "api/mcp.ts"), "utf8")).toContain("deps.sandboxes.read(source.scope, at.uri)");
  });

  test("tools/call: the door's send, and the paper venue's own setup and drills", () => {
    // agx/test.ts sends orders only in its own throwaway world, and only when told to.
    expect(using('"tools/call"')).toEqual(["agx/test.ts", "sandbox/sandboxes.ts", "threads/mcp.ts", "trading/trading.ts"]);
    const calls = [...readFileSync(join(SRC, "sandbox/sandboxes.ts"), "utf8").matchAll(/call\(venue, "tools\/call", \{ name: "(\w+)"/g)].map((m) => m[1]);
    expect(calls.sort()).toEqual(["deposit", "drill", "open_account"]);
    expect([...readFileSync(join(SRC, "trading/trading.ts"), "utf8").matchAll(/"tools\/call"/g)]).toHaveLength(1);
  });

  test("no agent is handed a thread's tools", () => {
    for (const f of walk(join(SRC, "agents"))) expect(readFileSync(f, "utf8")).not.toContain('"tools/call"');
  });
});
