// `agx test` (docs/threads/spec.mdx#conformance). The kit is tested as everything is: a thread built
// to break each check must fail that check, and a good one must pass them all.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testThread, type TestOptions } from "../src/agx/test";

const SHIPPED = join(import.meta.dir, "../../threads");
const FAULT = join(import.meta.dir, "fixtures/fault-threads");
const FAST = { checkMs: 3000, hearMs: 3000 };

const INSTRUMENT = `{ pair: "ETH/USDC", kind: "spot", base: "agx:eth", quote: "agx:usdc", settle: "agx:usdc", price_asset: "agx:usdc", qty_asset: "agx:eth", contract_size: "1", contract_asset: "agx:eth", lot_step: "0.001", min_qty: "0.001", tick_size: "0.01", shortable: false }`;
const GOOD = {
  instrument: INSTRUMENT,
  instruments: `(uri) => uri === "instruments://" ? [I] : uri === "instruments://ETH/USDC" ? I : null`,
  quote: `() => ({ bid: "100", ask: "101", as_of: Date.now(), simulated: true })`,
  bars: `(uri) => { const q = new URLSearchParams(uri.split("?")[1]); const out = []; const to = Math.min(Number(q.get("to")), Date.now()); for (let t = Math.ceil(Number(q.get("from")) / 60000) * 60000; t + 60000 <= to && t < Number(q.get("to")); t += 60000) out.push([t, 100, 101, 99, 100, 5]); return { bars: out, simulated: true }; }`,
  statement: `(uri) => ({ as_of: Date.now(), next: "1", balances: [{ amount: "1000", asset: "agx:usdc", decimals: 6 }], lines: uri.includes("after") ? [] : [{ id: "l1", kind: "deposit", moved: [] }], simulated: true })`,
  listed: `resources: [{ uri: "instruments://", name: "i" }, { uri: "statement://orb", name: "s" }], templates: [{ uriTemplate: "instruments://{pair}", name: "p" }, { uriTemplate: "market://{pair}/quote", name: "q" }, { uriTemplate: "market://{pair}/ohlc{?interval,from,to}", name: "b" }, { uriTemplate: "status://action/{id}", name: "a" }],`,
  trade: `async (a, env) => { const { data, version } = await env.storage.read(); if (data.burned?.[a.action_id]) return { action_id: a.action_id, state: "rejected" }; if (data.done?.[a.action_id]) return data.done[a.action_id]; const report = a.effect === "stop" ? { action_id: a.action_id, state: "resting", simulated: true } : { action_id: a.action_id, state: "filled", filled: a.qty, price: "100", simulated: true }; await env.storage.write({ ...data, done: { ...data.done, [a.action_id]: report } }, version); return report; }`,
  cancel: `async (a, env) => { const { data, version } = await env.storage.read(); const done = { ...data.done, [a.target]: { ...data.done?.[a.target], state: "cancelled" }, [a.action_id]: { action_id: a.action_id, state: "filled", simulated: true } }; await env.storage.write({ ...data, done }, version); return done[a.action_id]; }`,
  status: `async (id, env) => { const { data, version } = await env.storage.read(); if (data.done?.[id]) return data.done[id]; await env.storage.write({ ...data, burned: { ...data.burned, [id]: true } }, version); return { action_id: id, state: "not_found" }; }`,
  more: ``,
  tools: ``,
};
const code = (o: typeof GOOD) => `import { heard } from "agentix:broadcast";
import { serve } from "agentix:mcp";
const I = ${o.instrument};
const instruments = ${o.instruments}, quote = ${o.quote}, bars = ${o.bars}, statement = ${o.statement}, status = ${o.status};
const SAYS = { name: "good-net", bars: true, quotes: true, statement: true };
export default serve({ name: "good-net", ${o.listed}
  read(uri, env) {
    if (uri.startsWith("instruments://")) return instruments(uri);
    if (uri.includes("/quote")) return quote(uri);
    if (uri.includes("/ohlc")) return bars(uri);
    if (uri.startsWith("statement://")) return statement(uri);
    if (uri.startsWith("status://")) return status(uri.slice("status://action/".length), env);
    throw new Error("no " + uri);
  },
  tools: ${o.tools || `{ trade: ${o.trade}, cancel: ${o.cancel} }`},
  bus: (request, env, ctx, app) => ${o.more || "heard(request, env, ctx, app, SAYS)"},
});`;
const MANIFEST = {
  name: "good-net", version: "1.0.0", author: "t", hosts: [], network: { id: "good", custody: "thread" }, permissions: ["storage::isolated"], account: "A test venue.",
  capabilities: { simulated: true, market_data: { intervals: ["1m"], history_days: 1, quotes: true }, instruments: { kinds: ["spot"] }, trade: { order_types: ["market", "stop"], sides: ["long"] }, statement: {} },
  publishes: ["market.good-net.*", "statement.{orb}", "orders.{orb}.report"], subscribes: ["bar.*", "schedule.recheck", "wanted.good-net"],
};
function thread(over: Partial<typeof GOOD> = {}, manifest: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agx-thread-"));
  mkdirSync(join(dir, "logic"));
  writeFileSync(join(dir, "logic/worker.js"), code({ ...GOOD, ...over }));
  writeFileSync(join(dir, "agx.json"), JSON.stringify({ ...MANIFEST, ...manifest }));
  return dir;
}
const failures = async (dir: string, o: TestOptions = {}) => (await testThread(dir, { ...FAST, orders: true, ...o })).checks.filter((c) => c.status === "fail").map((c) => c.name);

describe("what passes", () => {
  test("a good thread passes every check, orders included", async () => {
    const r = await testThread(thread(), { ...FAST, orders: true });
    expect(r.checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(r.passed).toBe(true);
    for (const name of ["instruments", "quotes", "bars", "statement", "broadcasts its statement", "broadcasts bars", "broadcasts quotes", "one id twice is one order", '"not found" burns an id', "a cancel takes a resting stop off"]) {
      expect([name, r.checks.find((c) => c.name === name)?.status]).toEqual([name, "pass"]);
    }
  }, 60_000);

  test("what it ships: paper-dex with the paper entry, and paper-net", async () => {
    const dex = await testThread(join(SHIPPED, "paper-dex"), { ...FAST, paper: true, orders: true });
    expect(dex.checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(dex.checks.some((c) => c.name === "paper")).toBe(true);
    expect((await testThread(join(SHIPPED, "paper-net"), FAST)).passed).toBe(true);
  }, 60_000);

  test("a run leaves nothing behind", async () => {
    await testThread(join(SHIPPED, "paper-net"), FAST);
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith("agx-test-"))).toEqual([]);
  }, 30_000);

  test("what it can't check, it says, never as a pass", async () => {
    const r = await testThread(thread(), FAST);
    const skip = (name: string) => r.checks.find((c) => c.name === name)?.status;
    expect(skip("each error kind")).toBe("not_checked");
    expect(skip("account")).toBe("not_checked");
    expect(skip("orders")).toBe("not_checked");
  }, 60_000);
});

describe("a thread built to break each check fails that check", () => {
  const CASES: [string, Partial<typeof GOOD>, object, string][] = [
    ["a pair outside its kinds", { instrument: INSTRUMENT.replace('kind: "spot"', 'kind: "perp"') }, {}, "instruments"],
    ["a shortable pair with no short", { instrument: INSTRUMENT.replace("shortable: false", "shortable: true") }, {}, "instruments"],
    ["a pair in the wrong shape", { instrument: `{ pair: "ETH/USDC" }` }, {}, "instruments"],
    ["no pairs", { instruments: `(uri) => uri === "instruments://" ? [] : null` }, {}, "instruments"],
    ["instruments that isn't a list", { instruments: `() => ({ pairs: [] })` }, {}, "instruments"],
    ["a pair it doesn't have answered anyway", { instruments: `(uri) => uri === "instruments://" ? [I] : I` }, {}, "a pair it doesn't list answers null"],
    ["a crossed quote", { quote: `() => ({ bid: "102", ask: "101", as_of: Date.now() })` }, {}, "quotes"],
    ["a quote with no as_of", { quote: `() => ({ bid: "100", ask: "101" })` }, {}, "quotes"],
    ["a stale quote", { quote: `() => ({ bid: "100", ask: "101", as_of: Date.now() - 3600000 })` }, {}, "quotes"],
    ["a quote from the future", { quote: `() => ({ bid: "100", ask: "101", as_of: Date.now() + 3600000 })` }, {}, "quotes"],
    ["a bar that hasn't closed", { bars: `() => ({ bars: [[Math.floor(Date.now() / 60000) * 60000, 1, 1, 1, 1, 1]] })` }, {}, "bars"],
    ["bars newest first", { bars: `() => { const t = Math.floor(Date.now() / 60000) * 60000; return { bars: [[t - 60000, 1, 1, 1, 1, 1], [t - 120000, 1, 1, 1, 1, 1]] }; }` }, {}, "bars"],
    ["a past read answered with now", { bars: `() => { const t = Math.floor(Date.now() / 60000) * 60000; return { bars: [[t - 60000, 1, 1, 1, 1, 1]] }; }` }, {}, "bars"],
    ["past bars that change", { bars: `(uri) => { const q = new URLSearchParams(uri.split("?")[1]); return { bars: [[Number(q.get("from")), Math.random(), 1, 1, 1, 1]] }; }` }, {}, "bars"],
    ["bars in the wrong shape", { bars: `() => ({ candles: [] })` }, {}, "bars"],
    ["a statement in the wrong shape", { statement: `() => ({ balances: "lots" })` }, {}, "statement"],
    ["an asset twice in a statement", { statement: `() => ({ as_of: Date.now(), balances: [{ amount: "1", asset: "a:b", decimals: 6 }, { amount: "2", asset: "a:b", decimals: 6 }] })` }, {}, "statement"],
    ["a line's id repeating", { statement: `() => ({ as_of: Date.now(), balances: [], lines: [{ id: "l", kind: "x", moved: [] }, { id: "l", kind: "x", moved: [] }] })` }, {}, "statement"],
    ["after repeating a line", { statement: `() => ({ as_of: Date.now(), next: "1", balances: [], lines: [{ id: "l", kind: "x", moved: [] }] })` }, {}, "statement"],
    ["as_of from a clock ahead", { statement: `() => ({ as_of: Date.now() + 3600000, balances: [] })` }, {}, "statement"],
    ["listing none of its reads", { listed: `` }, {}, "lists what it declares"],
    ["no broadcast of what it declares", { more: `new Response(null, { status: 204 })` }, {}, "broadcasts its statement"],
    ["no broadcast of bars", { more: `heard(request, env, ctx, app, { name: "good-net", statement: true, quotes: true })` }, {}, "broadcasts bars"],
    ["no broadcast of quotes", { more: `heard(request, env, ctx, app, { name: "good-net", statement: true, bars: true })` }, {}, "broadcasts quotes"],
    ["one id twice is two orders", { trade: `(a) => ({ action_id: a.action_id, state: Math.random() < 2 && (globalThis.n = (globalThis.n ?? 0) + 1) % 2 ? "filled" : "rejected", simulated: true })` }, {}, "one id twice is one order"],
    ["a report in the wrong shape", { trade: `() => ({ done: true })` }, {}, "one id twice is one order"],
    ["not found doesn't burn", { status: `async (id, env) => ({ action_id: id, state: "not_found" })`, trade: `(a) => ({ action_id: a.action_id, state: "filled", filled: a.qty, price: "100" })` }, {}, '"not found" burns an id'],
    ["a cancel that does nothing", { cancel: `(a) => ({ action_id: a.action_id, state: "filled" })` }, {}, "a cancel takes a resting stop off"],
    ["its tools not there", { tools: `{}` }, {}, "lists its tools"],
  ];
  test.each(CASES)("%s", async (_n, over, manifest, check) => {
    expect(await failures(thread(over, manifest))).toContain(check);
  }, 40_000);

  test("a reduce-only order that flips", async () => {
    const m = { capabilities: { ...MANIFEST.capabilities, instruments: { kinds: ["perp"] }, trade: { order_types: ["market"], sides: ["long", "short"], reduce_only: true } } };
    const over = { instrument: INSTRUMENT.replace('kind: "spot"', 'kind: "perp"'), trade: `(a) => ({ action_id: a.action_id, state: "filled", filled: a.qty, price: "100" })`, status: `(id) => ({ action_id: id, state: "not_found" })` };
    expect(await failures(thread(over, m))).toContain("a reduce-only order can't flip");
  }, 40_000);

  test("fault-dex, which misbehaves on purpose, fails", async () => {
    expect((await testThread(join(FAULT, "fault-dex"), FAST)).passed).toBe(false);
  }, 40_000);

  test("a statement whose broadcast claims a time after it was heard", async () => {
    const over = { more: `(async () => { const m = await request.clone().json(); if (m.subject === "schedule.recheck") await env.bus.publish("statement.{orb}", "statement", { as_of: Date.now() + 3600000, balances: [] }); return heard(request, env, ctx, app, { name: "good-net", bars: true, quotes: true }); })()` };
    expect(await failures(thread(over))).toContain("a statement's as_of is no later than its read");
  }, 40_000);
});

describe("what it won't do", () => {
  const REAL = { ...MANIFEST, name: "good-net", permissions: ["storage::isolated", "secrets"], hosts: ["https://testnet.example"], capabilities: { ...MANIFEST.capabilities, simulated: undefined, credentials: { kinds: ["api_key"] } } };
  // Writes down any order that reaches it.
  const COUNTS = `async (a, env) => { const { data, version } = await env.storage.read(); await env.storage.write({ ...data, reached: true }, version); throw new Error("ORDER-REACHED"); }`;

  test("a real thread: no orders without --orders, and with it, not without the test venue named", async () => {
    const dir = thread({ trade: COUNTS }, REAL);
    for (const o of [{}, { orders: true }, { orders: true, testnet: "https://elsewhere.example" }]) {
      const r = await testThread(dir, { ...FAST, ...o });
      expect(r.checks.find((c) => c.name === "orders")?.status).toBe("not_checked");
      expect(JSON.stringify(r.checks)).not.toContain("ORDER-REACHED");
    }
    const named = await testThread(dir, { ...FAST, orders: true, testnet: "https://testnet.example" });
    expect(JSON.stringify(named.checks)).toContain("ORDER-REACHED");
  }, 60_000);

  test("with --paper a real thread's order code is never reached", async () => {
    const r = await testThread(thread({ trade: COUNTS }, REAL), { ...FAST, paper: true, orders: true });
    expect(JSON.stringify(r.checks)).not.toContain("ORDER-REACHED");
  }, 60_000);

  test("a secret it was given never appears in the report", async () => {
    const dir = thread({ quote: `async (_u) => { throw new Error("key was SECRET-MARKER-1"); }` }, REAL);
    const r = await testThread(dir, { ...FAST, secrets: { api_key: "SECRET-MARKER-1" } });
    expect(JSON.stringify(r)).not.toContain("SECRET-MARKER-1");
    expect(JSON.stringify(r)).toContain("[a secret]");
  }, 60_000);

  test("with its venue down: an honest failure passes, and an answer anyway fails", async () => {
    const REACHES = `async () => { const r = await fetch("https://testnet.example/q"); return { bid: "1", ask: "2", as_of: Date.now() }; }`;
    const honest = await testThread(thread({ quote: REACHES }, REAL), FAST);
    expect(honest.checks.filter((c) => c.name === "with its venue down").every((c) => c.status === "pass" || c.detail?.includes("statement"))).toBe(true);
    const liar = await testThread(thread({}, REAL), FAST);
    expect(liar.checks.some((c) => c.name === "with its venue down" && c.status === "fail")).toBe(true);
  }, 60_000);

  test("a venue it can't reach isn't the thread's failure", async () => {
    const r = await testThread(thread({ quote: `async () => { throw new Error("fetch failed"); }` }), FAST);
    expect(r.checks.find((c) => c.name === "quotes")?.status).toBe("not_checked");
  }, 40_000);

  test("a thread that hangs is named, and the run ends", async () => {
    const r = await testThread(thread({ quote: `() => new Promise((res) => setTimeout(res, 60000))` }), { ...FAST, checkMs: 500 });
    expect(r.checks.find((c) => c.name === "quotes")?.status).not.toBe("pass");
  }, 40_000);

  test("no such folder, or a broken manifest, says so", async () => {
    expect((await testThread(join(tmpdir(), "agx-no-such-folder"))).checks[0]).toMatchObject({ name: "manifest", status: "fail" });
    const r = await testThread(thread({}, { capabilities: { margin: {} } }));
    expect(r.passed).toBe(false);
    expect(r.checks).toHaveLength(1);
  });
});

describe("the command", () => {
  const CLI = join(import.meta.dir, "../src/agx/cli.ts");
  const run = async (...args: string[]) => {
    const p = Bun.spawn(["bun", CLI, ...args], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { out, err, code };
  };

  test("exit 0 with no failures, 1 with one, 2 for a wrong command; --json is the report", async () => {
    const good = await run("test", join(SHIPPED, "paper-net"), "--json");
    expect(good.code).toBe(0);
    expect(JSON.parse(good.out).passed).toBe(true);
    const bad = await run("test", join(tmpdir(), "agx-no-such-folder"));
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("FAIL");
    expect((await run("nope")).code).toBe(2);
    expect((await run("test")).code).toBe(2);
  }, 40_000);
});
