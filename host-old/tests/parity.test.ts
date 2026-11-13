// Build plan 2.4b: one way of trading. The door and a test are asked the same questions about the
// same world and must give the same answers; and a test agrees with a paper orb on the same bars.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/infrastructure/database";
import { FILLS_TO_MEASURE, measuredCosts } from "../src/reflex/studio";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const procs: ReturnType<typeof Bun.spawn>[] = [];
// Each host's threads hear the clock, so one left running slows every test after it.
afterEach(async () => {
  const going = procs.splice(0);
  for (const p of going) p.kill("SIGTERM");
  await Promise.allSettled(going.map((p) => p.exited));
});
let n = 0;
const cmd = () => `cmd-parity-${Date.now()}-${n++}`;
const USDC = { amount: "100000000000", asset: "paper:usdc", decimals: 6 };
const QTY = { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 };
const T0 = Date.UTC(2026, 5, 1);

async function world(network = "parity-net", env: Record<string, string> = {}, extensions: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-par-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-part-"));
  cpSync(join(import.meta.dir, "../../threads"), threads, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures/parity-threads"), threads, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures/fault-threads"), threads, { recursive: true });
  // A second simulated thread serving quotes would make "which paper price" ambiguous, so only these tests have it.
  if (extensions.includes("quote-dex")) cpSync(join(import.meta.dir, "fixtures/quote-threads"), threads, { recursive: true });
  const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100", ...env }, stdout: "pipe", stderr: "ignore" });
  procs.push(proc);
  let port = 0;
  let tail = "";
  const reader = proc.stdout.getReader();
  while (!port) {
    const { value, done } = await reader.read();
    if (done) throw new Error("the host died");
    tail += new TextDecoder().decode(value);
    const m = /"port":(\d+)/.exec(tail);
    if (m && tail.includes('"state":"open"')) port = Number(m[1]);
  }
  // Keep reading: a full pipe would stop the host at its next log line.
  void (async () => {
    while (!(await reader.read()).done);
  })();
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const sector = (await call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
  await call("PATCH", `/sectors/${sector.id}`, { scout_on: false });
  const orb = (await call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network, extensions, ...(network === "fault-net" ? {} : { starting: [USDC] }) })).body;
  for (let i = 0; i < 400 && (await call("GET", `/orbs/${orb.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);
  // What a test opens is spot's JSON: the list, a side and a size a row names, over a buy of QTY.
  const runTest = async (version_id: number, extra: Record<string, unknown>) => {
    const { assets, side = "buy", qty = QTY, ...rest } = extra;
    const t = (await call("POST", "/tests", { command_id: cmd(), version_id, thread: network, interval: "1m", from: T0, to: T0 + 300_000, trade: { spot: { assets, side, qty } }, ...rest })).body;
    for (let i = 0; i < 800; i++) {
      const got = (await call("GET", `/tests/${t.id}`)).body;
      if (["done", "failed"].includes(got.state)) return got;
      await Bun.sleep(25);
    }
    throw new Error("the test never ended");
  };
  return { call, sector, orb, runTest, dir };
}

// What a strategy opens is its deployment's or its test's trade, so a template says nothing of a side.
const template = async (w: Awaited<ReturnType<typeof world>>, _: "buy", extra: Record<string, unknown> = {}) =>
  (await w.call("POST", "/templates", { command_id: cmd(), name: "P", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }], ...extra })).body;

describe("the door and a test give the same answers", () => {
  // Every way a thread, a policy or a threshold can refuse an entry. Each row is asked of both.
  const ROWS: { name: string; assets?: readonly string[]; side?: "buy" | "sell"; qty?: object; orb?: object; sector?: object; settles?: boolean; says: string }[] = [
    { name: "a pair the orb doesn't allow", orb: { assets: [["x:OTHER", "x:USDC"]] }, says: "x:OPEN / x:USDC isn't allowed on this orb" },
    { name: "a sell, which spot can't open with", side: "sell", says: "spot can't open with a sell: shorting is a mode of its own, and it isn't built" },
    { name: "a mode your policy doesn't allow", sector: { modes: ["perp::isolated"] }, says: "your policy doesn't allow spot" },
    { name: "a perp", assets: ["x:PERP", "x:USDC"], says: "PERP/USDC is perp, and Agentix has no mode that trades it yet" },
    { name: "a kind the thread doesn't declare", assets: ["x:OPTN", "x:USDC"], says: "parity-net doesn't declare option, and OPTN/USDC is one" },
    { name: "past its expiry", assets: ["x:GONE", "x:USDC"], says: "GONE/USDC has expired" },
    { name: "under the minimum value", assets: ["x:DEAR", "x:USDC"], says: "DEAR/USDC has a minimum value of 1000000" },
    { name: "under the minimum size", assets: ["x:HUGE", "x:USDC"], says: "1000000000000000000 is below the minimum of 1000 on HUGE/USDC, once on its lot step of 0.001" },
    { name: "counted in another coin", assets: ["x:COIN", "x:USDC"], says: "COIN/USDC counts in paper:other, not paper:eth" },
    { name: "over a limit, in USD", orb: { max_per_trade: { asset: "fiat:usd", amount: "1" } }, says: "fiat:usd is over the limit of 1 per trade" },
    { name: "the sector at its open missions", sector: { max_open_missions: 0 }, says: "the sector is at its limit of 0 open missions" },
    { name: "a threshold it would violate", sector: { thresholds: [{ id: "one", code: "open_missions > 0", effect: "reduce" }] }, says: "this would violate threshold one" },
    // Last: this one raises a kill, as it does live, and the kill is what says no once it has.
    { name: "a threshold that can't answer", sector: { thresholds: [{ id: "bad", code: "1 / 0 > 0", effect: "reduce" }] }, settles: true, says: "no new risk under reduce: threshold bad can't be evaluated" },
  ];

  test("every row, through a real door and a real test", async () => {
    const w = await world();
    const buy = await template(w, "buy");
    // A policy limit is in USD, so both ask your price source.
    expect((await w.call("PUT", "/price_source", { thread: "parity-net" })).status).toBeLessThan(300);
    for (const row of ROWS) {
      await w.call("PUT", `/orbs/${w.orb.id}/policy`, row.orb ?? {});
      await w.call("PUT", `/sectors/${w.sector.id}/policy`, row.sector ?? {});
      if (row.settles) await Bun.sleep(800);
      const assets = row.assets ?? ["x:OPEN", "x:USDC"];
      const side = row.side ?? "buy";
      const door = await w.call("POST", "/missions", { command_id: cmd(), orb_id: w.orb.id, trade: { spot: { assets, side, qty: row.qty ?? QTY } } });
      const inTest = await w.runTest(buy.version_id, { assets, side, orb_id: w.orb.id, ...(row.qty ? { qty: row.qty } : {}) });
      expect([row.name, door.status]).toEqual([row.name, 409]);
      expect([row.name, door.body.error]).toEqual([row.name, expect.stringContaining(row.says)]);
      expect([row.name, inTest.report?.refused?.[0]?.reason]).toEqual([row.name, door.body.error]);
      expect([row.name, inTest.report.fills]).toEqual([row.name, []]);
    }
  }, 120_000);

  test("a pair the thread doesn't have: the door refuses, and the test won't run", async () => {
    const w = await world();
    const buy = await template(w, "buy");
    const door = await w.call("POST", "/missions", { command_id: cmd(), orb_id: w.orb.id, trade: { spot: { assets: ["x:NOPE", "x:USDC"], side: "buy", qty: QTY } } });
    const t = await w.runTest(buy.version_id, { assets: ["x:NOPE", "x:USDC"], orb_id: w.orb.id });
    expect(door.body.error).toBe("parity-net has no x:NOPE / x:USDC");
    expect([t.state, t.reason]).toEqual(["failed", "parity-net has no x:NOPE / x:USDC"]);
  }, 40_000);
});

describe("thresholds in a test", () => {
  test("a reduce threshold stops entries while it is violated, as live", async () => {
    const w = await world();
    const t = await template(w, "buy", { blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "true" }] });
    await w.call("PUT", `/sectors/${w.sector.id}/policy`, { thresholds: [{ id: "two", code: "fills >= 2", effect: "reduce" }] });
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(r.fills.length).toBe(2);
    expect(r.kills[0]).toMatchObject({ id: "two", level: "reduce", change: "raised" });
    // Once it stands, the kill says no, as it does live.
    expect(r.refused.some((x: any) => x.step === "kill" && x.reason === "no new risk under reduce: threshold two is violated")).toBe(true);
    expect(r.fidelity_gaps.join(" ")).toContain("Thresholds read this test's own trades");
  }, 40_000);

  test("a reduce threshold lifts when it clears", async () => {
    const w = await world();
    const t = await template(w, "buy", { blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "true" }] });
    await w.call("PUT", `/sectors/${w.sector.id}/policy`, { thresholds: [{ id: "busy", code: "fills == 1", effect: "reduce" }] });
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(r.kills.map((k: any) => k.change)).toEqual(["raised", "lifted"]);
    expect(r.fills.filter((f: any) => f.side === "buy").length).toBeGreaterThan(1); // it traded again once clear
  }, 40_000);

  test("a flatten threshold closes what is open, and stands", async () => {
    const w = await world();
    const t = await template(w, "buy");
    await w.call("PUT", `/sectors/${w.sector.id}/policy`, { thresholds: [{ id: "out", code: "fills > 0", effect: "flatten" }] });
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(r.kills).toEqual([expect.objectContaining({ id: "out", level: "flatten", change: "raised" })]);
    expect(r.fills.map((f: any) => f.side)).toEqual(["buy", "sell"]);
    expect(r.still_open).toBe(0);
  }, 40_000);

  test("with no orb named, the report says your rules weren't applied", async () => {
    const w = await world();
    const t = await template(w, "buy");
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"] })).report;
    expect(r.fidelity_gaps.join(" ")).toContain("No orb was named");
  }, 40_000);
});

describe("what a close can sell, in a test", () => {
  test("a close sells what fits the lot, and what is smaller stays as dust, as the door does", async () => {
    const w = await world();
    const t = await template(w, "buy", { blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "true" }] });
    // The fee comes out of the coin bought, so 1 ETH leaves 0.999 and a bit: off the 0.001 lot.
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], costs: { fee_bps: 7 } })).report;
    const close = r.fills.find((f: any) => f.side === "sell");
    expect(BigInt(close.qty.amount) % 1_000_000_000_000_000n).toBe(0n);
    expect(r.dust_left).toBeGreaterThan(0);
    expect(r.fills.filter((f: any) => f.side === "buy").length).toBeGreaterThan(1); // the trade ended, so the next could start
    // Paid from the quote coin instead, 1 ETH is 1 ETH: on the lot, with nothing left over.
    const quoted = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], costs: { fee_bps: 7 }, fee_in: "quote" })).report;
    expect(quoted.dust_left).toBe(0);
  }, 40_000);
});

describe("a limit in USD", () => {
  test("is priced from your source's history, not assumed", async () => {
    const w = await world();
    const t = await template(w, "buy");
    await w.call("PUT", `/orbs/${w.orb.id}/policy`, { max_per_trade: { asset: "fiat:usd", amount: "1000000000000" } }); // $10,000
    // No source chosen: it can't be priced, and the door's words say so.
    const none = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(none.refused[0].reason).toContain("nothing could price this trade");
    expect(none.fidelity_gaps.join(" ")).toContain("No price source");
    expect((await w.call("PUT", "/price_source", { thread: "parity-net" })).status).toBeLessThan(300);
    // The fixture's 1 coin is $250 in USD, against 100 in USDC: treating the quote as a dollar would say 100.
    const room = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(room.fills.length).toBe(1);
    await w.call("PUT", `/orbs/${w.orb.id}/policy`, { max_per_trade: { asset: "fiat:usd", amount: "20000000000" } }); // $200
    const over = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(over.refused[0].reason).toContain("over the limit");
    const door = await w.call("POST", "/missions", { command_id: cmd(), orb_id: w.orb.id, trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: QTY } } });
    expect(door.body.error).toContain("over the limit");
  }, 60_000);
});

describe("costs", () => {
  test("a paper orb's fee is named as its setting, not as your account's", async () => {
    const w = await world();
    const t = await template(w, "buy");
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(r.cost_sources.fee_bps).toBe("this paper orb's setting");
  }, 40_000);

  test("slippage and delay come from your live fills once there are enough, and never from simulated ones", () => {
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    const sector = (mode: string, id: number) => db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, scout_on, command_id, command_hash, created_at) VALUES (?, 1, 'x', ?, 'active', '{}', 0, ?, 'h', 1)").run(id, mode, `s${id}`);
    sector("live", 1);
    sector("paper", 2);
    db.query("INSERT INTO threads (id, orb_id, name, release_hash, role, state, created_at) VALUES (1, 1, 'real', 'h', 'network', 'attached', 1)").run();
    db.query("INSERT INTO deployments (id, sector_id, orb_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at) VALUES (1, 1, 1, 1, ?, '1m', 'deployed', '{}', 'd', 'h', 1)").run(JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", qty: { amount: "1", asset: "a", decimals: 0 }, order_type: "market" } }));
    let seq = 0;
    const entry = (i: number, sectorId: number, simulated: boolean, price: string) => {
      const key = `signal:1:x:A-x:B:${i}`;
      db.query("INSERT INTO missions (id, sector_id, orb_id, thread_id, deployment_id, assets, display, started_by, state, entry_tried, command_id, command_hash, created_at) VALUES (?, ?, 1, 1, 1, '[\"x:A\",\"x:B\"]', 'A/B', 'reflex', 'closed', 1, ?, 'h', 1)").run(i + 1, sectorId, key);
      db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, trade, state, started_by, created_at) VALUES (?, ?, 1, ?, 1, 'trade', 'open', ?, 'done', 'reflex', 1)").run(`a${i}`, sectorId, i + 1, JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", qty: { amount: "1", asset: "a", decimals: 0 }, order_type: "market" } }));
      db.query("INSERT INTO journal (sector_id, seq, type, by_kind, cause, at, visible_at, content) VALUES (?, ?, 'signal', 'reflex', ?, 1, 1, ?)").run(sectorId, ++seq, key, JSON.stringify({ bar_t: 60_000, close: 100 }));
      db.query("INSERT INTO journal (sector_id, seq, type, by_kind, cause, at, visible_at, content) VALUES (?, ?, 'fill', 'thread', ?, ?, 1, ?)").run(sectorId, ++seq, `a${i}`, 120_500, JSON.stringify({ price, side: "buy", simulated }));
    };
    for (let i = 0; i < FILLS_TO_MEASURE - 1; i++) entry(i, 1, false, "100.20");
    expect(measuredCosts(db, "real", ["x:A", "x:B"])).toBeNull();
    // Simulated fills and paper sectors teach nothing.
    entry(100, 1, true, "150");
    entry(101, 2, false, "150");
    expect(measuredCosts(db, "real", ["x:A", "x:B"])).toBeNull();
    entry(102, 1, false, "100.20");
    expect(measuredCosts(db, "real", ["x:A", "x:B"])).toEqual({ slippage_bps: 20, delay_ms: 500, fills: FILLS_TO_MEASURE });
  });
});

describe("what a strategy needs", () => {
  const blocks = (code: string) => [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "true" }, { kind: "condition", name: "gate", code }];

  test("another interval is known only once it has closed", async () => {
    const w = await world();
    const t = (await w.call("POST", "/templates", { command_id: cmd(), name: "I", blocks: blocks('close("1m", 0) > 0.0') })).body;
    expect(t.version_id).toBeDefined();
    const r = await w.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: w.orb.id, trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m" });
    expect(r.status).toBeLessThan(300);
  }, 30_000);

  test("data with a past is replayed as it became known, and data that only exists live is disarmed by name", async () => {
    const w = await world();
    const has = (await w.call("POST", "/templates", { command_id: cmd(), name: "D", needs: { news: { data: "news-eth" } }, blocks: blocks('data("news", "score") >= 0.0') })).body;
    const replayed = (await w.runTest(has.version_id, { assets: ["x:OPEN", "x:USDC"], to: T0 + 300_000 })).report;
    expect(replayed.fills.length).toBeGreaterThan(0);
    expect(replayed.fidelity_gaps.join(" ")).not.toContain("disarmed");
    const live = (await w.call("POST", "/templates", { command_id: cmd(), name: "L", needs: { now: { data: "news-now", in_test: "block" } }, blocks: blocks('data("now", "score") >= 0.0') })).body;
    const off = (await w.runTest(live.version_id, { assets: ["x:OPEN", "x:USDC"] })).report;
    expect(off.fills).toEqual([]);
    expect(off.fidelity_gaps.join(" ")).toContain("the news-now topic has no past to replay");
    // Its stop can't be disarmed: there is no such trade.
    const level = (await w.call("POST", "/templates", { command_id: cmd(), name: "S", needs: { now: { data: "news-now", in_test: "pass" } }, blocks: blocks("true"), entry: { stop: 'data("now", "score") * 1.0' } })).body;
    const refused = await w.runTest(level.version_id, { assets: ["x:OPEN", "x:USDC"] });
    expect([refused.state, refused.reason]).toEqual(["failed", "the entry reads the news-now topic, and a test can't give it"]);
  }, 60_000);
});

describe("a test in its own sandbox", () => {
  test("the host keeps answering while a long test runs, and cancelling stops it", async () => {
    const w = await world();
    const t = (await w.call("POST", "/templates", { command_id: cmd(), name: "Long", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "bars_held > 20" }] })).body;
    const run = (await w.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "parity-net", trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", from: Date.UTC(2025, 0, 1), to: Date.UTC(2026, 0, 1) })).body;
    // Reading a year and handing it over is the host's part. The walk and the report's hash aren't.
    let slowest = 0;
    let sawIt = false;
    for (let i = 0; i < 20_000; i++) {
      const started = Date.now();
      const inSandbox = ((await w.call("GET", "/sandboxes")).body as any[]).some((s) => String(s.thread).startsWith("studio-"));
      slowest = Math.max(slowest, Date.now() - started);
      sawIt ||= inSandbox;
      if (sawIt && !inSandbox) break;
      await Bun.sleep(10);
    }
    expect((await w.call("GET", `/tests/${run.id}`)).body.state).toBe("done");
    console.log(`the host's longest pause during a year's test, about 50,000 fills: ${slowest} ms`);
    // What's left is reading a year and storing the report, both far shorter than the walk.
    expect(slowest).toBeLessThan(1500);
    const again = (await w.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "parity-net", trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", from: Date.UTC(2025, 0, 1), to: Date.UTC(2026, 0, 1) })).body;
    for (let i = 0; i < 2000 && (await w.call("GET", `/tests/${again.id}`)).body.state !== "running"; i++) await Bun.sleep(5);
    await Bun.sleep(2500); // well inside the sandbox's walk by now
    const run2 = again;
    await w.call("POST", `/tests/${run2.id}/cancel`);
    for (let i = 0; i < 400 && (await w.call("GET", `/tests/${run2.id}`)).body.state !== "cancelled"; i++) await Bun.sleep(25);
    expect((await w.call("GET", `/tests/${run2.id}`)).body.state).toBe("cancelled");
    // A sandbox deep in its walk takes the hard stop, which comes a couple of seconds after the soft one.
    const left = async () => ((await w.call("GET", "/sandboxes")).body as any[]).filter((s) => String(s.thread).startsWith("studio-"));
    for (let i = 0; i < 400 && (await left()).length; i++) await Bun.sleep(25);
    expect(await left()).toEqual([]);
  }, 110_000);
});

describe("blocks reading what threads broadcast, live", () => {
  const QUOTE_PAIR = ["x:QUOTE", "x:USDC"];
  const ONE = { amount: "1", asset: "paper:eth", decimals: 0 };
  const listening = () => world("fault-net", {}, ["quote-dex"]);
  const deploy = async (w: Awaited<ReturnType<typeof world>>, needs: object, code: string, assets = QUOTE_PAIR) => {
    const t = (await w.call("POST", "/templates", { command_id: cmd(), name: "L", needs, blocks: [{ kind: "probe", name: "p", code }, { kind: "auto_exit", name: "x", code: "false" }] })).body;
    const d = (await w.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: w.orb.id, trade: { spot: { assets: assets, side: "buy", qty: ONE } }, interval: "1s" })).body;
    await w.call("POST", `/deployments/${d.id}/approve`, { values_hash: d.values_hash });
    return d;
  };
  const entries = async (w: Awaited<ReturnType<typeof world>>, type: string) => ((await w.call("GET", `/sectors/${w.sector.id}/journal`)).body as any[]).filter((e) => e.type === type);
  const until = async (check: () => Promise<boolean>, what: string, ms = 20_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return;
      await Bun.sleep(50);
    }
    throw new Error(`never: ${what}`);
  };

  test("a block fires on a quote the thread broadcast, and the deployment asked for it", async () => {
    const w = await listening();
    await deploy(w, { book: { quotes: true, in_test: "pass" } }, 'quote("bid") > 1.0');
    await until(async () => (await entries(w, "signal")).length > 0, "a signal from the quote");
    expect((await w.call("GET", "/bus")).body.subjects["market.quote-dex.x:QUOTE-x:USDC.quote"].count).toBeGreaterThan(0);
  }, 40_000);

  test("with no quote heard the block can't say, on the record, and fires nothing", async () => {
    const w = await listening();
    await deploy(w, { book: { quotes: true, in_test: "pass" } }, 'quote("bid") > 1.0', ["x:SILENT", "x:USDC"]);
    await until(async () => (await entries(w, "block.unknown")).length > 0, "it saying it can't answer");
    expect(await entries(w, "signal")).toEqual([]);
  }, 40_000);

  test("two strategies on one quote: it is broadcast once per recheck, not once per strategy", async () => {
    const w = await listening();
    await deploy(w, { book: { quotes: true, in_test: "pass" } }, 'quote("bid") > 1000000.0');
    await deploy(w, { book: { quotes: true, in_test: "pass" } }, 'quote("ask") > 1000000.0');
    const count = async () => (await w.call("GET", "/bus")).body.subjects["market.quote-dex.x:QUOTE-x:USDC.quote"]?.count ?? 0;
    await until(async () => (await count()) > 0, "a quote");
    const before = await count();
    await Bun.sleep(2000);
    // Rechecks come every 500 ms, so 2 s is about 4, and each is one read of the venue.
    expect((await count()) - before).toBeLessThanOrEqual(6);
  }, 40_000);

  test("a block fires on a data item the thread broadcast, which history didn't have", async () => {
    const w = await listening();
    // Only a broadcast item carries `heard_live`, so firing proves it was consumed and not read.
    await deploy(w, { news: { data: "news-eth", in_test: "pass" } }, 'data("news", "heard_live") > 0.0');
    await until(async () => (await entries(w, "signal")).length > 0, "a signal from the item", 25_000);
    expect((await w.call("GET", "/bus")).body.subjects["data.news-feed.news-eth"].count).toBeGreaterThan(0);
  }, 45_000);

  test("every subject on the bus page has someone speaking and someone listening, in a real run", async () => {
    const w = await listening();
    await deploy(w, { book: { quotes: true, in_test: "pass" }, news: { data: "news-eth", in_test: "pass" } }, 'quote("bid") > 1000000.0 && data("news", "score") >= 0.0');
    const subject = (name: RegExp) => async () => Object.keys((await w.call("GET", "/bus")).body.subjects).some((s) => name.test(s));
    const orb = String(w.orb.id);
    // Each row of the page's table, as the subject it names.
    const SPOKEN: Record<string, RegExp> = {
      "`market.<venue>.<assets>.bar.<interval>`": /^market\.quote-dex\..*\.bar\.1s$/,
      "`market.<venue>.<assets>.quote`": /^market\.quote-dex\..*\.quote$/,
      "`mcp.<thread>.<orb>.<release>`": new RegExp(`^mcp\\.quote-dex\\.${orb}\\.`),
      "`statement.<orb>`": new RegExp(`^statement\\.${orb}$`),
      "`data.<thread>.<topic>`": /^data\.news-feed\.news-eth$/,
      "`journal.<sector>.<type>`": /^journal\./,
      "`bar.<interval>`": /^bar\.1s$/,
      "`schedule.recheck`": /^schedule\.recheck$/,
      "`wanted.<thread>`": /^wanted\.quote-dex$/,
    };
    const page = readFileSync(join(import.meta.dir, "spec-as-built/bus.mdx"), "utf8");
    const lines = page.slice(page.indexOf("| Subject | Published by |")).split("\n").slice(2);
    const rows = lines.slice(0, lines.findIndex((l) => !l.startsWith("|"))).map((l) => l.split("|")[1]!.trim());
    expect(rows.length).toBeGreaterThan(8);
    for (const row of rows) {
      if (row.includes("depth") || row.includes("orders.")) continue; // depth: no listener yet, as the page says; orders: `a fired stop is broadcast`, on paper
      expect([row, SPOKEN[row] !== undefined]).toEqual([row, true]);
      await until(subject(SPOKEN[row]!), `someone speaking on ${row}`);
    }
    // Reconciliation listens to the statement room since build plan 6.2a, so the rooms' listeners count too.
    const seen = (await w.call("GET", "/bus")).body;
    const listeners = [...seen.subscribers, ...seen.rooms].map((s: any) => s.name);
    for (const name of ["reflex", "reconciliation", "the door", "the compliance officer", "thread:quote-dex:" + orb]) expect(listeners).toContain(name);
  }, 60_000);
});

describe("a stop in a test", () => {
  test("rests on the tick, on the side that triggers sooner, as the door sets it", async () => {
    const w = await world("agree-net");
    const t = await template(w, "buy", { entry: { stop: "close(0) - 1.234567" } });
    const r = (await w.runTest(t.version_id, { assets: ["x:ETH", "x:USDC"], interval: "1s", from: T0, to: T0 + 30_000, costs: { slippage_bps: 0 } })).report;
    const stop = r.fills.find((f: any) => f.basis === "stop");
    expect(stop).toBeDefined();
    expect(Number(stop.price) * 100).toBeCloseTo(Math.round(Number(stop.price) * 100), 6);
  }, 40_000);
});

describe("a test and a paper orb", () => {
  test("on the same bars, the same strategy opens at the same price", async () => {
    const w = await world("agree-net", {});
    const t = (await w.call("POST", "/templates", { command_id: cmd(), name: "A", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "bars_held > 0" }] })).body;
    const qty = { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 };
    const d = (await w.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: w.orb.id, trade: { spot: { assets: ["x:ETH", "x:USDC"], side: "buy", qty: qty } }, interval: "1s" })).body;
    await w.call("POST", `/deployments/${d.id}/approve`, { values_hash: d.values_hash });
    const fillsOnPaper = async () => ((await w.call("GET", `/sectors/${w.sector.id}/journal`)).body as any[]).filter((e) => e.type === "fill");
    for (let i = 0; i < 800 && (await fillsOnPaper()).length < 2; i++) await Bun.sleep(25);
    const paper = await fillsOnPaper();
    expect(paper.length).toBeGreaterThanOrEqual(2);
    const signal = ((await w.call("GET", `/sectors/${w.sector.id}/journal`)).body as any[]).find((e) => e.type === "signal").content.bar_t as number;
    await w.call("POST", `/deployments/${d.id}/undeploy`, {});
    const asked = (await w.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "agree-net", trade: { spot: { assets: ["x:ETH", "x:USDC"], side: "buy", qty: qty } }, interval: "1s", from: signal, to: Date.now() - 1, orb_id: w.orb.id, starting: [USDC], costs: { fee_bps: 10, slippage_bps: 5, delay_ms: 1, volume_share_bps: 10_000 } })).body;
    let test_: any;
    for (let i = 0; i < 400; i++) {
      test_ = (await w.call("GET", `/tests/${asked.id}`)).body;
      if (["done", "failed"].includes(test_.state)) break;
      await Bun.sleep(25);
    }
    expect(test_.state).toBe("done");
    const first = test_.report.fills[0];
    expect(first.side).toBe(paper[0].content.trade.spot.side);
    expect(first.qty.amount).toBe(paper[0].content.qty.amount);
    // An order placed a moment after the close can't fill at an open that has passed. That moment is
    // a real delay, so with it stated the two land on the same bar: at the same price, for the same fee.
    expect(first.at).toBe(signal + 2000);
    expect(Number(first.price)).toBeCloseTo(Number(paper[0].content.price), 6);
    expect(first.fee.amount).toBe(paper[0].content.fee.amount);
    // The close that follows is the same sum, so the two agree on what the trade made too.
  }, 60_000);
});
