// `agx test` (docs/reference/threads/conformance.mdx). The kit is tested as everything is: a thread built
// to break each check must fail that check, and a good one must pass them all.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testThread, type TestOptions } from "../../src/agx/test";

const SHIPPED = join(import.meta.dir, "../../../threads");
const FAULT = join(import.meta.dir, "../fixtures/fault-threads");
const FAST = { checkMs: 1500, hearMs: 1500 };

const INSTRUMENT = `{ assets: ["agx:eth", "agx:usdc"], display: "ETH/USDC", kind: "spot", base: "agx:eth", quote: "agx:usdc", quote_decimals: 6, settle: "agx:usdc", price_asset: "agx:usdc", qty_asset: "agx:eth", qty_decimals: 18, contract_size: "1", contract_asset: "agx:eth", lot_step: "0.001", min_qty: "0.001", tick_size: "0.01" }`;
// A closed one-minute bar, as an item of its room and of `bars`.
const BAR = `const B = (t, open = 100) => ({ time: t, visible_at: t + 60000, body: { open, high: 101, low: 99, close: 100, volume: 5 } });`;
const GOOD = {
  instrument: INSTRUMENT,
  instruments: `() => [I]`,
  quote: `() => ({ bid: "100", ask: "101", as_of: Date.now(), simulated: true })`, quote_decimals: 6,
  bars: `(i) => { const out = []; const to = Math.min(i.to, Date.now()); for (let t = Math.ceil(i.from / 60000) * 60000; t + 60000 <= to && t < i.to; t += 60000) out.push(B(t)); return { items: out.reverse(), simulated: true }; }`,
  statement: `(i) => ({ as_of: Date.now(), next: "1", balances: [{ amount: "1000", asset: "agx:usdc", decimals: 6 }], lines: i.after ? [] : [{ id: "l1", kind: "deposit", moved: [] }], simulated: true })`,
  trade: `async (a, env) => { const { data, version } = await env.storage.read(); if (data.burned?.[a.action_id]) return { action_id: a.action_id, state: "rejected" }; if (data.done?.[a.action_id]) return data.done[a.action_id]; const report = a.spot.type === "stop_loss" ? { action_id: a.action_id, state: "resting", simulated: true } : { action_id: a.action_id, state: "filled", filled: a.spot.qty, price: "100", simulated: true }; await env.storage.write({ ...data, done: { ...data.done, [a.action_id]: report } }, version); return report; }`,
  cancel: `async (a, env) => { const { data, version } = await env.storage.read(); const done = { ...data.done, [a.target]: { ...data.done?.[a.target], state: "cancelled" }, [a.action_id]: { action_id: a.action_id, state: "filled", simulated: true } }; await env.storage.write({ ...data, done }, version); return done[a.action_id]; }`,
  status: `async (id, env) => { const { data, version } = await env.storage.read(); if (data.done?.[id]) return data.done[id]; await env.storage.write({ ...data, burned: { ...data.burned, [id]: true } }, version); return { action_id: id, state: "not_found" }; }`,
  // What it serves, by `serves`.
  serves: `{ instruments, quote, bars, statement, status: (i, env) => status(i.action_id, env), trade, cancel }`,
  // What it publishes when its clock rooms arrive.
  says: `{ bars: true, quotes: true, statement: true }`,
  on: ``,
};
const code = (o: typeof GOOD) => `import { thread, publish, Says } from "agentix:thread";
${BAR}
const I = ${o.instrument};
const instruments = ${o.instruments}, quote = ${o.quote}, bars = ${o.bars}, statement = ${o.statement}, status = ${o.status}, trade = ${o.trade}, cancel = ${o.cancel};
const SAYS = ${o.says};
let rooms = [];
async function said(room) {
  for (const r of rooms) {
    if (SAYS.bars && room === "clock.1m" && r.name.endsWith(".bar.1m")) {
      const t = Math.floor(Date.now() / 60000) * 60000;
      const list = (await bars({ from: t - r.last * 60000, to: t })).items;
      if (list.length) { const newest = list.slice(0, r.last); publish(r.name, newest.map((i) => ({ time: i.time, ...i.body })), { time: newest[0].time, visible_at: newest[0].visible_at }); }
    }
    if (SAYS.quotes && room === "clock.5s" && r.name.endsWith(".quote")) { const q = await quote({}); publish(r.name, [q], { time: q.as_of }); }
  }
  if (SAYS.statement && room === "clock.5s") { const s = await statement({}); publish("statement.agx-test.{orb}", [s], { time: s.as_of }); }
}
export default thread({
  serves: ${o.serves},
  onRooms(next) { rooms = next; },
  async on(room, items, env) { ${o.on || "await said(room);"} },
});`;
const MANIFEST = {
  name: "good-net", version: "1.0.0", author: "t", hosts: [], network: { id: "good", custody: "thread" }, permissions: ["storage::isolated"], account: "A test venue.",
  capabilities: { simulated: true, market_data: { intervals: ["1m"], history_days: 1, quotes: true }, instruments: { kinds: ["spot"] }, trade: { spot: { order_types: ["market", "stop_loss"] } }, statement: {} },
  listens: [{ room: "clock.1m", last: 1 }, { room: "clock.5s", last: 1 }],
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
    // proves: threads/tools/bars.7
    const r = await testThread(thread(), { ...FAST, orders: true });
    expect(r.checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(r.passed).toBe(true);
    for (const name of ["instruments", "quotes", "bars", "statement", "broadcasts its statement", "broadcasts bars", "broadcasts quotes", "one id twice is one order", '"not found" burns an id', "a cancel takes a resting stop off"]) {
      expect([name, r.checks.find((c) => c.name === name)?.status]).toEqual([name, "pass"]);
    }
  }, 60_000);

  test("what it ships: paper-net with the paper entry, and paper-net", async () => {
    const dex = await testThread(join(SHIPPED, "paper-net"), { ...FAST, paper: true, orders: true });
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
    ["a pair in the wrong shape", { instrument: `{ assets: ["paper:eth", "paper:usdc"] }` }, {}, "instruments"],
    ["no pairs", { instruments: `() => []` }, {}, "instruments"],
    ["instruments that isn't a list", { instruments: `() => ({ pairs: [] })` }, {}, "instruments"],
    ["a crossed quote", { quote: `() => ({ bid: "102", ask: "101", as_of: Date.now() })` }, {}, "quotes"],
    ["a quote with no as_of", { quote: `() => ({ bid: "100", ask: "101" })` }, {}, "quotes"],
    ["a stale quote", { quote: `() => ({ bid: "100", ask: "101", as_of: Date.now() - 3600000 })` }, {}, "quotes"],
    ["a quote from the future", { quote: `() => ({ bid: "100", ask: "101", as_of: Date.now() + 3600000 })` }, {}, "quotes"],
    ["a bar that hasn't closed", { bars: `() => ({ items: [B(Math.floor(Date.now() / 60000) * 60000)] })` }, {}, "bars"],
    ["bars oldest first", { bars: `() => { const t = Math.floor(Date.now() / 60000) * 60000; return { items: [B(t - 120000), B(t - 60000)] }; }` }, {}, "bars"],
    ["a past read answered with now", { bars: `() => ({ items: [B(Math.floor(Date.now() / 60000) * 60000 - 60000)] })` }, {}, "bars"],
    ["bars in the wrong shape", { bars: `() => ({ candles: [] })` }, {}, "bars"],
    ["a statement in the wrong shape", { statement: `() => ({ balances: "lots" })` }, {}, "statement"],
    ["an asset twice in a statement", { statement: `() => ({ as_of: Date.now(), balances: [{ amount: "1", asset: "a:b", decimals: 6 }, { amount: "2", asset: "a:b", decimals: 6 }] })` }, {}, "statement"],
    ["a line's id repeating", { statement: `() => ({ as_of: Date.now(), balances: [], lines: [{ id: "l", kind: "x", moved: [] }, { id: "l", kind: "x", moved: [] }] })` }, {}, "statement"],
    ["after repeating a line", { statement: `() => ({ as_of: Date.now(), next: "1", balances: [], lines: [{ id: "l", kind: "x", moved: [] }] })` }, {}, "statement"],
    ["as_of from a clock ahead", { statement: `() => ({ as_of: Date.now() + 3600000, balances: [] })` }, {}, "statement"],
    ["no broadcast of what it declares", { on: `return;` }, {}, "broadcasts its statement"],
    ["no broadcast of bars", { says: `{ quotes: true, statement: true }` }, {}, "broadcasts bars"],
    ["no broadcast of quotes", { says: `{ bars: true, statement: true }` }, {}, "broadcasts quotes"],
    ["one id twice is two orders", { trade: `(a) => ({ action_id: a.action_id, state: (globalThis.n = (globalThis.n ?? 0) + 1) % 2 ? "filled" : "rejected", simulated: true })` }, {}, "one id twice is one order"],
    ["a report in the wrong shape", { trade: `() => ({ done: true })` }, {}, "one id twice is one order"],
    ["not found doesn't burn", { status: `async (id) => ({ action_id: id, state: "not_found" })`, trade: `(a) => ({ action_id: a.action_id, state: "filled", filled: a.spot.qty, price: "100" })` }, {}, '"not found" burns an id'],
    ["a cancel that does nothing", { cancel: `(a) => ({ action_id: a.action_id, state: "filled" })` }, {}, "a cancel takes a resting stop off"],
  ];
  test.each(CASES)("%s", async (_n, over, manifest, check) => {
    expect(await failures(thread(over, manifest))).toContain(check);
  }, 40_000);

  test("fault-dex, which misbehaves on purpose, fails", async () => {
    expect((await testThread(join(FAULT, "fault-dex"), FAST)).passed).toBe(false);
  }, 40_000);

  test("a statement whose broadcast claims a time after it was heard", async () => {
    const over = { says: `{ bars: true, quotes: true }`, on: `if (room === "clock.5s") publish("statement.agx-test.{orb}", [{ as_of: Date.now() + 3600000, balances: [] }], { time: Date.now() }); await said(room);` };
    expect(await failures(thread(over))).toContain("a statement's as_of is no later than its read");
  }, 40_000);
});

// Conformance "What it checks", the first three rows (build plan 6.2d), each with the two verbs.
describe("conformance: what it checks", () => {
  test("row 1: every room and tool it declares exists, and nothing else answers", async () => {
    expect(await failures(thread({ serves: `{ instruments, bars, statement, status: (i, env) => status(i.action_id, env), trade, cancel }` }))).toContain("declares what answers");
    expect(await failures(thread({ serves: `{ instruments, quote, bars, statement, status: (i, env) => status(i.action_id, env), trade, cancel, secrets: () => "x" }` }))).toContain("declares what answers");
    expect(await failures(thread({ on: `publish("market.good-net.other.thing", [{}], { time: 1 }); await said(room);` }))).toContain("publishes only what it declares");
  }, 60_000);

  test("row 2: a room's lists agree with its history tool, and no item's body changes", async () => {
    const room = "market.good-net.agx:eth-agx:usdc.bar.1m agrees with bars";
    // The room says one price, and `bars` another, for the same bar.
    const disagrees = { on: `if (room === "clock.1m") for (const r of rooms) if (r.name.endsWith(".bar.1m")) { const t = Math.floor(Date.now() / 60000) * 60000 - 60000; { const b = B(t, 7); publish(r.name, [{ time: b.time, ...b.body }], { time: b.time }); } } await said(room === "clock.1m" ? "none" : room);` };
    expect(await failures(thread(disagrees))).toContain(room);
    // The same id, two bodies, in two lists.
    const changes = { on: `if (room === "clock.1m") for (const r of rooms) if (r.name.endsWith(".bar.1m")) { const t = Math.floor(Date.now() / 60000) * 60000 - 60000; { const b = B(t, Math.random()); publish(r.name, [{ time: b.time, ...b.body }], { time: b.time }); } } await said(room === "clock.1m" ? "none" : room);` };
    expect(await failures(thread(changes))).toContain(room);
    const good = await testThread(thread(), FAST);
    expect(good.checks.find((c) => c.name === room)?.status).toBe("pass");
  }, 90_000);

  test("row 3: a pure tool gives the same answer twice", async () => {
    const changing = { bars: `(i) => ({ items: [B(Math.ceil(i.from / 60000) * 60000, Math.random())] })` };
    expect(await failures(thread(changing))).toContain("pure: bars");
    expect((await testThread(thread(), FAST)).checks.find((c) => c.name === "pure: bars")?.status).toBe("pass");
  }, 60_000);
});

describe("what it won't do", () => {
  const REAL = { ...MANIFEST, name: "good-net", permissions: ["storage::isolated", "secrets"], hosts: ["https://testnet.example"], capabilities: { ...MANIFEST.capabilities, simulated: undefined, credentials: { kinds: ["api_key"] } } };
  // Writes down any order that reaches it.
  const COUNTS = `async (a, env) => { const { data, version } = await env.storage.read(); await env.storage.write({ ...data, reached: true }, version); throw new Says("ORDER-REACHED", { kind: "refused" }); }`;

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
    const dir = thread({ quote: `async () => { throw new Says("key was SECRET-MARKER-1", { kind: "unauthorized" }); }` }, REAL);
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

  // On the kit a thread says its venue is down with `Says`; anything without a kind counts as the thread failing (errors rule).
  test("a venue it can't reach isn't the thread's failure", async () => {
    const r = await testThread(thread({ quote: `async () => { throw new Says("fetch failed", { kind: "venue_down" }); }` }), FAST);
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
  const CLI = join(import.meta.dir, "../../src/agx/cli.ts");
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

  test("--json <path> writes the same report to the file, and still prints it", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "agx-out-")), "report.json");
    const r = await run("test", join(SHIPPED, "paper-net"), "--json", path);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).passed).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(JSON.parse(r.out));
  }, 40_000);
});
