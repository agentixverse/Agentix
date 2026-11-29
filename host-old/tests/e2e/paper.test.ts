// Build plan 2.1b: the paper venue, against docs/reference/threads/paper-venue.mdx. A real-shaped thread on a paper
// orb, through a real host and real workerd, with prices the test writes in the thread's storage.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(30_000);
import { assertHealthy, startTestHost, stopDedicated, uniqueCmd, type TestHost } from "../fixtures/test-host";
import { waitUntil } from "../fixtures/wait";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideClose } from "../../src/trading/engine";
import { expectNoExploration, startTrade } from "../fixtures/start-trade";
import { readTrade } from "../../src/modes";
import { Refused as DoorRefused } from "../../src/trading/door";
import { Instrument } from "../../src/threads/market";
import { decimal, e18, feeOf, firedAtQuote, firedInBar, moneyOf, notional, quoteProblem, slipped, volumeCap, walkBook } from "../../src/threads/kit/fill.js";
import { installEverythingOver } from "../fixtures/install";

// The words these orders speak: the shared fill takes a mode's own sides, so the test names spot's here.
const SPOT = { openSide: "buy", closeSide: "sell" } as const;

let shared: TestHost | null = null;
const dedicated: TestHost[] = [];
beforeAll(async () => {
  shared = await startTestHost({ bundles: ["shipped", "paper-threads"] });
}, 30_000);
afterEach(async () => {
  await stopDedicated(dedicated);
  assertHealthy(shared);
}, 30_000);
afterAll(async () => {
  await shared?.stop();
}, 30_000);

const USDC = (dollars: number) => ({ amount: String(dollars * 1_000_000), asset: "erc20:usdc", decimals: 6 });
const ETH = (eth: number) => ({ amount: String(Math.round(eth * 1_000_000)), asset: "erc20:eth", decimals: 6 });

async function boot(dir: string, threads: string, env: Record<string, string> = {}) {
  const h = await startTestHost({ dir, threadsDir: threads, env });
  dedicated.push(h);
  return { proc: h.proc, call: (m: string, p: string, b?: unknown) => h.call(m, p, typeof b === "string" && b.startsWith("\u0000RAW:") ? b.slice(5) : b, { raw: typeof b === "string" && b.startsWith("\u0000RAW:") }) };
}

async function until(check: () => Promise<boolean>, what: string, ms = 8000) {
  await waitUntil(check, what, { timeoutMs: ms, intervalMs: 20 });
}

const cmd = () => uniqueCmd("pv");

async function world(o: { network?: string; extensions?: string[]; env?: Record<string, string>; costs?: object; starting?: object[]; connect?: boolean; isolate?: boolean } = {}) {
  let th: TestHost;
  if (!o.isolate && !o.env) {
    shared ??= await startTestHost({ bundles: ["shipped", "paper-threads"] });
    th = shared;
  } else {
    th = await startTestHost({ bundles: ["shipped", "paper-threads"], env: o.env });
    dedicated.push(th);
  }
  const dir = th.dir;
  const threads = th.threadsDir;
  const h = { proc: th.proc, call: (m: string, p: string, b?: unknown) => th.call(m, p, typeof b === "string" && b.startsWith("\u0000RAW:") ? b.slice(5) : b, { raw: typeof b === "string" && b.startsWith("\u0000RAW:") }) };
  const { sector, orb } = await th.freshSector({
    name: "S",
    mode: "paper",
    network: o.network ?? "real-net",
    extensions: o.extensions ?? [],
    starting: o.starting ?? [USDC(10_000)],
    ...(o.costs ? { costs: o.costs } : {}),
    connect: o.connect,
  });
  const db = new Database(join(dir, "agentix.db"));
  db.exec("PRAGMA busy_timeout = 5000");
  const stored = () => JSON.parse((db.query("SELECT data FROM thread_storage WHERE thread = 'real-net' AND orb_id = ?").get(orb.id) as { data: string } | null)?.data ?? "{}");
  const writePrices = (data: object) =>
    db.query(
      `INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES ('real-net', ?, ?, 1, 1)
       ON CONFLICT (thread, orb_id) DO UPDATE SET data = excluded.data, version = version + 1`
    ).run(orb.id, JSON.stringify(data));
  // A trade is spot's JSON: what a test names goes into it, over a buy of one ETH.
  const start = (spot: object = {}) => startTrade(h, orb, { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: ETH(1), ...spot } });
  const mission = async (id: number) => (await h.call("GET", `/missions/${id}`)).body;
  const settled = (id: number, state: string) => until(async () => (await mission(id)).state === state, `mission ${state}`);
  const journal = async () => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
  // GET /orbs/:id/balances: each asset held, read from the books, with its usd or why it is unpriced
  // (valuation.mdx, routes and rule 5); a holding of nothing isn't listed. `money` is each row's amount.
  const balances = async () => (await h.call("GET", `/orbs/${orb.id}/balances`)).body as { asset: string; amount: { amount: string; asset: string; decimals: number } }[];
  const money = async () => (await balances()).map((b) => b.amount);
  return { ...h, balances, money, dir, threads, db, sector, orb, stored, writePrices, start, mission, settled, journal };
}

describe("what an order fills at", () => {
  // The paper core's own words for an order (threads/kit/fill.js): it translates the spot order where it enters.
  const order = (over: object) => ({ side: "sell", order_type: "stop", trigger_price: "100", ...over });

  test("a price is exact, and comes back as it went in", () => {
    expect(decimal(e18("3000.5"))).toBe("3000.5");
    expect(() => e18("1e3")).toThrow("isn't a price");
  });
  test("what you pay rounds against you, and what you get rounds down", () => {
    expect(notional(1n, 6, e18("0.5"), 6, true)).toBe(1n);
    expect(notional(1n, 6, e18("0.5"), 6, false)).toBe(0n);
    expect(feeOf(1n, 10)).toBe(1n);
    expect(slipped(e18("100"), 100, true)).toBe(e18("101"));
    expect(slipped(e18("100"), 100, false)).toBe(e18("99"));
  });
  test("a stop fills at the trigger, or at the gap when the bar opened past it", () => {
    expect(firedInBar(order({}), [0, 110, 112, 99, 105, 1], 0, SPOT)).toBe(e18("100"));
    expect(firedInBar(order({}), [0, 90, 95, 85, 92, 1], 0, SPOT)).toBe(e18("90"));
    expect(firedInBar(order({}), [0, 110, 112, 101, 105, 1], 0, SPOT)).toBeNull();
  });
  test("a book fills what it shows, and no more", () => {
    const depth = { bids: [], asks: [["100", "1"], ["110", "1"]] };
    expect(walkBook(depth, true, 1_500_000n, 6)).toEqual({ units: 1_500_000n, price: (1_000_000n * e18("100") + 500_000n * e18("110") + 1_499_999n) / 1_500_000n });
    expect(walkBook(depth, true, 3_000_000n, 6)!.units).toBe(2_000_000n);
    expect(walkBook(depth, false, 1n, 6)).toBeNull();
  });
  test("a bar's fill takes at most your share of its volume", () => {
    expect(volumeCap(5_000_000n, 6, 10, 1000)).toBe(1_000_000n);
    expect(volumeCap(5_000_000n, 6, 1000, 1000)).toBe(5_000_000n);
  });
  test("a quote it can't trade on says why", () => {
    const fresh = { bid: "1", ask: "2", as_of: 1000 };
    expect(quoteProblem(fresh, 1000, 60_000)).toBeNull();
    expect(quoteProblem({ ...fresh, closed: true }, 1000, 60_000)).toContain("closed");
    expect(quoteProblem({ ...fresh, bid: null }, 1000, 60_000)).toContain("one side");
    expect(quoteProblem({ ...fresh, bid: "3" }, 1000, 60_000)).toContain("crossed");
    expect(quoteProblem(fresh, 100_000, 60_000)).toContain("old");
  });
  test("a fee can come out of the coin you receive, or out of the quote", () => {
    const c = { units: 1_000_000n, decimals: 6, price: e18("100"), quoteDecimals: 6, side: "buy", feeBps: 10 };
    expect(moneyOf("spot")({ ...c, words: SPOT, feeIn: "received" })).toMatchObject({ base: 999_000n, quote: -100_000_000n, feeAsset: "base", needs: 100_000_000n });
    expect(moneyOf("spot")({ ...c, words: SPOT, feeIn: "quote" })).toMatchObject({ base: 1_000_000n, quote: -100_100_000n, feeAsset: "quote", needs: 100_100_000n });
  });
});

describe("the walls", () => {
  test("an order on a real thread never reaches it, and is filled from the thread's prices", async () => {
    const w = await world();
    const m = (await w.start({})).body;
    await w.settled(m.id, "live");
    const fill = (await w.journal()).find((e) => e.type === "fill");
    expect(fill.content.simulated).toBe(true);
    expect(Number(fill.content.price)).toBeGreaterThan(3001); // the ask, plus slippage
    expect(fill.content.basis).toMatchObject({ source: "quote", bid: "3000", ask: "3001" });
    expect(w.stored().reached).toBeUndefined();
    // The fill is the paper venue's, marked simulated (above); the balance is the books', which hold what it filled
    // less its fee in the coin bought (10 bps): sized in the instrument's own units (composer.order), 18 decimals.
    expect((await w.balances()).find((b) => b.asset === "erc20:eth")?.amount).toEqual({ ...fill.content.qty, amount: "999000000000000000" });
  }, 30_000);
});

describe("its account", () => {
  test("an order you can't pay for is rejected, and nothing moves", async () => {
    const w = await world({ starting: [USDC(100)] });
    const m = (await w.start({})).body;
    await w.settled(m.id, "closed").catch(() => {});
    const actions = (await w.call("GET", `/missions/${m.id}`)).body;
    expect(actions.state).not.toBe("live");
    expect(await w.money()).toEqual([USDC(100)]);
  }, 30_000);

  test("a fee in the coin bought: the position is what you hold, and the close leaves it flat", async () => {
    const w = await world();
    const m = (await w.start({})).body;
    await w.settled(m.id, "live");
    const held = (await w.money()).find((b) => b.asset === "erc20:eth");
    expect(held?.amount).toBe("999000000000000000"); // 0.999 ETH in the instrument's 18 decimals (composer.order)
    expect(await w.call("POST", `/missions/${m.id}/close`, { part: 1 })).toMatchObject({ status: 200 });
    await w.settled(m.id, "closed");
    expect((await w.money()).find((b) => b.asset === "erc20:eth")).toBeUndefined(); // flat: nothing held, so not listed
    const fills = (await w.journal()).filter((e) => e.type === "fill");
    expect(fills[1].content.pnl.amount.startsWith("-")).toBe(true); // bought high, sold low, paid twice
  }, 30_000);

  test("a short is refused, and so is a perp, each saying why", async () => {
    const w = await world();
    const short = await w.start({ side: "sell" });
    expect(short.status).toBe(400); // spot rule 4, refused at deploy: a trade opens through its one-trade deployment
    expect(short.body.error).toContain("spot can't open with a sell");
    // A pair no mode trades deploys (its lane names spot), and the door refuses its entry: journaled, still exploring.
    const perp = await w.start({ assets: ["x:ETH", "x:USDC-USDC-perp"] });
    expect(perp.status).toBe(201);
    expect(perp.body.state).toBe("exploring");
    expect((await w.journal()).some((e) => e.type === "refused" && e.mission_id === perp.body.id && String(e.content?.reason ?? "").includes("no mode that trades it"))).toBe(true);
  }, 30_000);

  test("a deposit arrives once, however many times it is sent", async () => {
    const w = await world();
    // The books open from the first statement (valuation rule 5): a deposit sent before it is in the opening, not posted.
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a first statement");
    const money = [USDC(5)];
    expect((await w.call("POST", `/orbs/${w.orb.id}/deposit`, { command_id: "dep-1-aaaa", money })).status).toBe(200);
    expect((await w.call("POST", `/orbs/${w.orb.id}/deposit`, { command_id: "dep-1-aaaa", money })).status).toBe(200);
    // A repeated command finds what it made (schema.mdx): the venue took one deposit for it, and the books, which learn
    // it from the statement (valuation.mdx rule 5), posted it once against the outside world.
    await until(async () => JSON.stringify(await w.money()) === JSON.stringify([USDC(10_005)]), "the deposit on the books");
    await Bun.sleep(2500); // clock-11.1a: two more statements (clock.1s) go by, so a second posting would have landed
    const account = JSON.parse((w.db.query("SELECT data FROM thread_storage WHERE thread = 'paper' AND orb_id = ?").get(w.orb.id) as { data: string }).data);
    const fives = (account.lines as any[]).filter((l) => l.kind === "deposit" && l.moved.some((m: any) => m.asset === "erc20:usdc" && m.amount === "5000000"));
    expect(fives).toHaveLength(1);
    const posted = w.db.query("SELECT amount FROM postings WHERE orb_id = ? AND account = 'external' AND asset = 'erc20:usdc' AND ABS(CAST(amount AS INTEGER)) = 5000000").all(w.orb.id);
    expect(posted).toHaveLength(1);
    expect(await w.money()).toEqual([USDC(10_005)]);
  }, 30_000);
});

describe("waking and replaying", () => {
  const armed = async (w: Awaited<ReturnType<typeof world>>) => {
    const m = (await w.start({})).body;
    await w.settled(m.id, "live");
    expect((await w.call("POST", `/missions/${m.id}/stop`, { trigger_price: "2500" })).status).toBeLessThan(300);
    return m;
  };
  const second = (at: number) => Math.floor(at / 1000) * 1000;

  test("a spike between two wakes still fires the stop, at the trigger, with the time it happened", async () => {
    const w = await world();
    const m = await armed(w);
    const t = second(Date.now()) + 1000; // a bar after the stop was placed
    const closedAt = t + 1000;
    // The quote never leaves 3000. Only the bar shows the spike, and that bar has closed only by the clock below.
    await Bun.sleep(Math.max(0, closedAt - Date.now()) + 50);
    w.writePrices({ bars: [[t, 3000, 3010, 2400, 3005, 100]] });
    await w.settled(m.id, "closing").catch(() => {});
    await until(async () => (await w.journal()).filter((e) => e.type === "fill").length === 2, "the stop's fill", 10_000);
    const fill = (await w.journal()).filter((e) => e.type === "fill")[1];
    expect(fill.at).toBe(closedAt);
    expect(Number(fill.content.price)).toBeLessThan(2500);
    expect(fill.content.basis.source).toBe("bar");
    expect(fill.content.gap).toBeUndefined();
  }, 30_000);

  test("a fired stop is broadcast: nobody asks the venue", async () => {
    const w = await world({ env: { SWEEP_MS: "100000" } });
    const m = await armed(w);
    const t = second(Date.now()) + 1000;
    await Bun.sleep(Math.max(0, t + 1000 - Date.now()) + 50);
    w.writePrices({ bars: [[t, 3000, 3010, 2400, 3005, 100]] });
    await until(async () => (await w.journal()).filter((e) => e.type === "fill").length >= 2, "the stop's fill", 8000);
    void m;
    expect((await w.call("GET", "/bus")).body.room_counts[`orders.real-net.${w.orb.id}.report`]).toBeGreaterThan(0);
  }, 30_000);

  test("a stop rests while nothing moves, and its coins are held", async () => {
    const w = await world();
    await armed(w);
    await Bun.sleep(400);
    expect((await w.journal()).filter((e) => e.type === "fill").length).toBe(1);
    const stored = JSON.parse((w.db.query("SELECT data FROM thread_storage WHERE thread = 'paper' AND orb_id = ?").get(w.orb.id) as { data: string }).data);
    expect(Object.values(stored.holds)).toEqual([{ asset: "erc20:eth", amount: "999000000000000000" }]); // in the instrument's 18 decimals
  }, 30_000);

  test("off across a stop: on restart the replay fires it, and missing bars mark it", async () => {
    const w = await world({ isolate: true });
    const m = await armed(w);
    w.proc.kill("SIGTERM");
    await w.proc.exited;
    const t = second(Date.now()) + 3000;
    w.writePrices({ bars: [[t, 2300, 2350, 2250, 2300, 100]] });
    await Bun.sleep(Math.max(0, t + 1000 - Date.now()) + 50);
    const back = await boot(w.dir, w.threads);
    await until(async () => ((await back.call("GET", `/sectors/${w.sector.id}/journal`)).body as any[]).filter((e) => e.type === "fill").length === 2, "the replayed fill", 15_000);
    const fill = ((await back.call("GET", `/sectors/${w.sector.id}/journal`)).body as any[]).filter((e) => e.type === "fill")[1];
    expect(fill.at).toBe(t + 1000);
    expect(fill.content.gap).toBe(true); // bars were missing before this one, so it was decided across them
    expect(Number(fill.content.price)).toBeLessThan(2300); // it gapped past the trigger: the open, not the trigger
    expect((await back.call("GET", `/missions/${m.id}`)).status).toBe(200);
  }, 40_000);
});

describe("making a paper orb", () => {
  test("a venue whose data needs a login stays unconnected, saying why, and no account opens", async () => {
    const w = await world({ network: "login-net", connect: false, isolate: true });
    await until(async () => !!(await w.call("GET", `/orbs/${w.orb.id}`)).body.last_error, "a reason", 8000);
    const orb = (await w.call("GET", `/orbs/${w.orb.id}`)).body;
    expect(orb.state).toBe("created");
    expect(orb.last_error).toContain("login");
    expect(w.db.query("SELECT 1 FROM thread_storage WHERE thread = 'paper' AND orb_id = ?").get(w.orb.id)).toBeNull();
  }, 30_000);

  test("it defaults starting money when omitted, can't be the venue itself, and the venue isn't listed", async () => {
    const w = await world();
    const body = { command_id: cmd(), sector_id: w.sector.id, name: "X", network: "real-net" };
    const defaulted = await w.call("POST", "/orbs", body);
    expect(defaulted.status).toBe(201);
    expect((await w.call("POST", "/orbs", { ...body, command_id: cmd(), network: "paper-venue", starting: [USDC(1)] })).status).toBe(400);
    expect(((await w.call("GET", "/threads")).body as any[]).map((t) => t.name)).not.toContain("paper-venue");
  }, 30_000);

  test("a live sector takes a real thread and no simulated one, and a real thread there keeps its own account", async () => {
    const w = await world();
    const live = (await w.call("POST", "/sectors", { command_id: cmd(), name: "L", mode: "live" })).body;
    await installEverythingOver(w.call, live.id);
    expect((await w.call("POST", "/orbs", { command_id: cmd(), sector_id: live.id, name: "X", network: "paper-net" })).status).toBe(400);
    expect((await w.call("POST", "/orbs", { command_id: cmd(), sector_id: live.id, name: "X", network: "real-net", starting: [USDC(1)] })).status).toBe(400);
    expect((await w.call("POST", "/orbs", { command_id: cmd(), sector_id: live.id, name: "X", network: "real-net" })).status).toBe(201);
  }, 30_000);
});

describe("what a real thread says about money on paper", () => {
  test("its own broadcast of a statement or a report doesn't reach the record, and its other subjects do", async () => {
    const w = await world({ network: "loud-net" });
    const bus = async () => (await w.call("GET", "/bus")).body.room_counts as Record<string, number>;
    await until(async () => ((await bus())["market.loud-net.THREADS-OWN.quote"] ?? 0) > 0 && (await w.journal()).some((e) => e.type === "reconcile.baseline"), "it has spoken", 15_000);
    await Bun.sleep(600);
    const record = JSON.stringify(await w.journal());
    expect(record).not.toContain("999999");
    expect(record).not.toContain("act_real");
    expect((await bus())[`orders.loud-net.${w.orb.id}.report`] ?? 0).toBe(0);
    expect(JSON.stringify((await w.call("GET", `/sectors/${w.sector.id}/kills`)).body)).toBe("[]");
  }, 30_000);
});

describe("an orb's one account", () => {
  test("a network and an extension: one statement each time the clock rechecks, not two", async () => {
    const w = await world({ network: "paper-net", extensions: ["paper-dex"], starting: [{ amount: "1000000", asset: "paper:usdc", decimals: 6 }] });
    // On the kit since build plan 6.2c: the network's entry says the statement on each clock.1s message.
    const rooms = async () => (await w.call("GET", "/bus")).body.room_counts as Record<string, number>;
    await until(async () => ((await rooms())[`statement.paper-net.${w.orb.id}`] ?? 0) >= 3, "a few statements", 20_000);
    const said = await rooms();
    expect(said[`statement.paper-net.${w.orb.id}`]!).toBeLessThanOrEqual(said["clock.1s"]!);
  }, 30_000);

  test("a venue saying wait to one paper orb doesn't hold up another on the same thread", async () => {
    const w = await world();
    const other = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: w.sector.id, name: "Other", network: "real-net", starting: [USDC(10_000)] })).body;
    await until(async () => (await w.call("GET", `/orbs/${other.id}`)).body.state === "connected", "connected");
    await w.call("POST", `/orbs/${w.orb.id}/drills`, { kind: "rate_limit", retry_after_ms: 20_000 });
    // The drill is the venue's next answer, whoever asks: a balances read, or the kit's own statement on clock.1s
    // (threads/kit/paper-kit.js `speak`), whose error shuts the gate when the host hears it on statement.{orb}. So wait
    // for the gate itself, not for one read to be the one that meets the drill.
    // Balances are read from the books now (valuation rule 5), so the gate shows where it acts: the drilled orb's entry
    // is refused with the time left, nothing sent (threads/errors.mdx, the gate), while the other orb still trades.
    const refusedForWait = async (m: { id: number }) => (await w.journal()).some((e) => e.type === "refused" && e.mission_id === m.id && /rate limited for another \d+ ms/.test(String(e.content?.reason ?? "")));
    // 15 s, not 10: each try is a whole one-trade deployment (deploy, approve, the composer's ask), seconds each.
    await until(async () => refusedForWait((await w.start({})).body), "the drilled orb's gate shut", 15_000);
    const theirs = (await startTrade({ call: w.call }, other, { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: ETH(1) } })).body;
    await w.settled(theirs.id, "live");
    // The gate holds for the venue's wait, so the drilled orb is still shut while the other one trades.
    expect(await refusedForWait((await w.start({})).body)).toBe(true);
  }, 30_000);
});

describe("the statement and drills", () => {
  const kills = async (w: Awaited<ReturnType<typeof world>>) => ((await w.call("GET", `/sectors/${w.sector.id}/kills`)).body as any[]).map((k) => k.reason);
  // Silence is 60 s on a real host (STATEMENT_SILENT_MS, 3828500); these tests shorten it, as errors.test does.
  const fast = { env: { REFLEX_MS: "20", STATEMENT_SILENT_MS: "3000" } };
  const live = async (w: Awaited<ReturnType<typeof world>>, body: object = {}) => {
    const m = (await w.start(body)).body;
    await w.settled(m.id, "live");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a first statement");
    return m;
  };
  const drill = (w: Awaited<ReturnType<typeof world>>, d: object) => w.call("POST", `/orbs/${w.orb.id}/drills`, d);

  test("money with no explanation: suspense, no new risk, and it clears when you accept it", async () => {
    const w = await world(fast);
    await live(w);
    expect((await drill(w, { kind: "change_balance", money: { amount: "-5000000", asset: "erc20:usdc", decimals: 6 } })).status).toBe(200);
    await until(async () => (await kills(w)).includes("unexplained_money"), "the kill");
    // No new risk: while the kill stands the host starts no exploration (composer/missions.5 and .9), so no mission is made.
    const started = (await w.journal()).filter((e) => e.type === "mission.started").length;
    await expectNoExploration(w, w.orb, await w.start({ assets: ["paper:eth", "paper:usdc"] }));
    expect((await w.journal()).filter((e) => e.type === "mission.started").length).toBe(started);
    const entry = (await w.journal()).find((e) => e.type === "reconcile.unexplained");
    expect(entry.content.asset).toBe("erc20:usdc");
    const posted = w.db.query("SELECT amount FROM postings WHERE account = 'suspense' AND orb_id = ?").all(w.orb.id) as { amount: string }[];
    expect(posted.map((p) => p.amount)).toEqual(["5000000"]);
    expect((await w.call("POST", `/orbs/${w.orb.id}/accept_balances`)).status).toBe(200);
    expect(await kills(w)).not.toContain("unexplained_money");
    await Bun.sleep(300);
    expect(await kills(w)).not.toContain("unexplained_money"); // one difference, one entry: it doesn't come back
  }, 30_000);

  test("money that comes back clears suspense by itself", async () => {
    const w = await world(fast);
    await live(w);
    await drill(w, { kind: "change_balance", money: { amount: "-5000000", asset: "erc20:usdc", decimals: 6 } });
    await until(async () => (await kills(w)).includes("unexplained_money"), "the kill");
    await drill(w, { kind: "change_balance", money: { amount: "5000000", asset: "erc20:usdc", decimals: 6 } });
    await until(async () => !(await kills(w)).includes("unexplained_money"), "it lifting");
  }, 30_000);

  test("a deposit on the statement is explained: posted to external, and no kill", async () => {
    const w = await world(fast);
    await live(w);
    await w.call("POST", `/orbs/${w.orb.id}/deposit`, { command_id: "dep-2-aaaa", money: [USDC(7)] });
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.posted"), "the line");
    expect(await kills(w)).toEqual([]);
    // The next statements repeat that line, and it posts once: nothing goes silent or off.
    await Bun.sleep(500);
    expect(await kills(w)).toEqual([]);
    expect((await w.journal()).filter((e) => e.type === "reconcile.posted").length).toBe(1);
    const ext = w.db.query("SELECT amount FROM postings WHERE account = 'external' AND seq = (SELECT MAX(seq) FROM postings WHERE account = 'external')").get() as { amount: string };
    expect(ext.amount).toBe(String(-7_000_000));
  }, 30_000);

  test("a position gone with a line explaining it: posted to platform, the trade closes, and nothing is sent", async () => {
    const w = await world(fast);
    const m = await live(w);
    await drill(w, { kind: "close_position", assets: ["paper:eth", "paper:usdc"], explained: true });
    await w.settled(m.id, "closed");
    expect(await kills(w)).toEqual([]);
    expect((await w.journal()).filter((e) => e.type === "fill").length).toBe(1);
  }, 30_000);

  test("accept_position with a whitespace-only body answers 400 and does not infer the orb", async () => {
    const w = await world(fast);
    const m = await live(w);
    await drill(w, { kind: "close_position", assets: ["paper:eth", "paper:usdc"], explained: false });
    await until(async () => (await kills(w)).includes("position_disputed"), "the dispute");
    expect((await w.call("POST", `/missions/${m.id}/accept_position`, "\u0000RAW:  ")).status).toBe(400);
    expect(await kills(w)).toContain("position_disputed");
  }, 30_000);

  test("accept_position with no body still works; a malformed selector answers 400", async () => {
    const w = await world(fast);
    const m = await live(w);
    await drill(w, { kind: "close_position", assets: ["paper:eth", "paper:usdc"], explained: false });
    await until(async () => (await kills(w)).includes("position_disputed"), "the dispute");
    expect((await w.call("POST", `/missions/${m.id}/accept_position`, { orb_id: "not-a-number" })).status).toBe(400);
    expect((await w.call("POST", `/missions/${m.id}/accept_position`, { orb_id: w.orb.id })).status).toBe(200);
  }, 30_000);

  test("accept_position answers 400 to a BOM-only body and an empty selector, with the dispute standing", async () => {
    const w = await world(fast);
    const m = await live(w);
    await drill(w, { kind: "close_position", assets: ["paper:eth", "paper:usdc"], explained: false });
    await until(async () => (await kills(w)).includes("position_disputed"), "the dispute");
    expect((await w.call("POST", `/missions/${m.id}/accept_position`, "\u0000RAW:\uFEFF")).status).toBe(400);
    expect((await w.call("POST", `/missions/${m.id}/accept_position`, {})).status).toBe(400);
    expect(await kills(w)).toContain("position_disputed");
  }, 30_000);

  test("a position gone with no explanation: the trade is disputed, its exits freeze, and you decide", async () => {
    const w = await world(fast);
    const m = await live(w);
    await drill(w, { kind: "close_position", assets: ["paper:eth", "paper:usdc"], explained: false });
    await until(async () => (await kills(w)).includes("position_disputed"), "the dispute");
    expect((await w.call("POST", `/missions/${m.id}/close`, { part: 1 })).status).toBe(409);
    expect((await w.journal()).filter((e) => e.type === "fill").length).toBe(1);
    expect((await w.call("POST", `/missions/${m.id}/accept_position`)).status).toBe(200);
    await w.settled(m.id, "closed");
    expect(await kills(w)).not.toContain("position_disputed");
  }, 30_000);

  test("an exit on a position the venue already closed sends nothing, however soon it comes", async () => {
    const w = await world({ env: { REFLEX_MS: "60000" } }); // reconciliation hasn't looked yet
    const m = (await w.start({})).body;
    await w.settled(m.id, "live");
    await drill(w, { kind: "close_position", assets: ["paper:eth", "paper:usdc"], explained: true });
    await w.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await Bun.sleep(300);
    expect((await w.journal()).filter((e) => e.type === "fill").length).toBe(1);
    // No sell leaves for a position that's gone. The entry's stop (sized "held" since 9.4d, so it rests) is the one
    // order in the way, and a whole close cancels it first (door rule 16).
    const actions = w.db.query("SELECT id, kind, target_id, trade FROM actions WHERE mission_id = ?").all(m.id) as { id: string; kind: string; target_id: string | null; trade: string | null }[];
    const sells = actions.filter((a) => a.kind === "trade" && a.trade !== null && JSON.parse(a.trade).spot.side === "sell");
    expect(sells.map((a) => JSON.parse(a.trade!).spot.type)).toEqual(["stop_loss"]);
    expect(actions.filter((a) => a.kind === "cancel").map((a) => a.target_id)).toEqual(sells.map((a) => a.id));
  }, 30_000);

  test("a waiting stop no longer blinds the check", async () => {
    const w = await world(fast);
    const m = await live(w);
    expect((await w.call("POST", `/missions/${m.id}/stop`, { trigger_price: "2500" })).status).toBeLessThan(300);
    await drill(w, { kind: "change_balance", money: { amount: "-1000000", asset: "erc20:usdc", decimals: 6 } });
    await until(async () => (await kills(w)).includes("unexplained_money"), "the check seeing it");
  }, 30_000);

  test("a position nobody opened is never adopted: no new risk, until you mark it", async () => {
    const w = await world(fast);
    await live(w);
    await drill(w, { kind: "foreign_position", assets: ["paper:sol", "paper:usdc"], qty: ETH(3) });
    await until(async () => (await kills(w)).includes("foreign_position"), "the kill");
    expect((await w.call("GET", "/sandboxes")).status).toBe(200);
    // Migration 0029 dropped missions.display (schema.mdx); no mission or action is created for the foreign SOL position.
    expect(w.db.query("SELECT COUNT(*) AS n FROM missions").get()).toEqual({ n: 1 });
    expect(w.db.query("SELECT COUNT(*) AS n FROM actions WHERE trade LIKE '%paper:sol%'").get()).toEqual({ n: 0 });
    expect((await w.call("POST", `/orbs/${w.orb.id}/outside_care`, { assets: ["paper:sol", "paper:usdc"] })).status).toBe(200);
    await Bun.sleep(200);
    expect(await kills(w)).not.toContain("foreign_position");
  }, 30_000);

  test("no statement: unverified, no new risk, only closes you start; a statement lifts it", async () => {
    const w = await world(fast);
    const m = await live(w);
    await drill(w, { kind: "silence", on: true });
    await until(async () => (await kills(w)).includes("no_statement"), "unverified");
    // No new risk: the host starts no exploration while the kill stands (composer/missions.5 and .9).
    await expectNoExploration(w, w.orb, await w.start({ assets: ["paper:eth", "paper:usdc"] }));
    await drill(w, { kind: "silence", on: false });
    await until(async () => !(await kills(w)).includes("no_statement"), "it lifting");
    expect((await w.mission(m.id)).state).toBe("live");
  }, 30_000);

  test("a lost reply: unknown, and asking about the same id settles it, with one fill", async () => {
    const w = await world(fast);
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a first statement");
    await drill(w, { kind: "lose_reply" });
    const m = (await w.start({})).body;
    await w.settled(m.id, "live");
    expect((await w.journal()).filter((e) => e.type === "fill").length).toBe(1);
    // The entry, done once, and its stop resting beside it (one-trade deployments, 9.4d: the stop rests, composer/overview.12).
    const rows = () => w.db.query("SELECT state, trade FROM actions WHERE mission_id = ?").all(m.id) as { state: string; trade: string }[];
    await until(async () => rows().some((a) => a.state === "resting"), "its stop resting");
    const actions = rows();
    expect(actions.map((a) => [JSON.parse(a.trade).spot.type, a.state])).toEqual([["market", "done"], ["stop_loss", "resting"]]);
  }, 30_000);

  test("a lost reply leaves the action unknown, and the money moved at the venue", async () => {
    const w = await world({ env: { SWEEP_MS: "60000" } }); // nobody asks about it yet
    await drill(w, { kind: "lose_reply" });
    const m = (await w.start({})).body;
    // The entry may not be asked yet when the mission is handed back: wait for its action, and for it to be unknown.
    // 15 s, not 8: a lost reply turns unknown only at the call's own timeout, 10 s by default (trading.ts callTimeout).
    await until(async () => (w.db.query("SELECT state FROM actions WHERE mission_id = ?").get(m.id) as { state: string } | null)?.state === "unknown", "unknown", 15_000);
    expect((await w.journal()).filter((e) => e.type === "fill").length).toBe(0);
    // The money moved at the venue: the paper account holds it, while the books, with no fill, don't yet (valuation rule 5).
    const account = JSON.parse((w.db.query("SELECT data FROM thread_storage WHERE thread = 'paper' AND orb_id = ?").get(w.orb.id) as { data: string }).data);
    expect(account.balances["erc20:eth"]?.amount).toBe("999000000000000000"); // the instrument's 18 decimals
    expect((await w.money()).find((b) => b.asset === "erc20:eth")).toBeUndefined();
  }, 30_000);

  test("only closes you start: no agent, reflex or sweep closes on an orb nobody can check", () => {
    const mission = { id: 1, assets: ["paper:eth", "paper:usdc"], state: "live", position: 5n, closable: 5n, stop: null, kills: { level: "reduce", why: ["no statement"], closesByYouOnly: true } } as const;
    const orb = { id: 1, state: "connected" };
    for (const by of ["host", "scout", "compliance", "door", "policy"] as const) expect(decideClose(orb, mission, by)).toHaveProperty("refusal");
    expect(decideClose(orb, mission, "user")).toEqual({ closing: true, send: { close: 5n } });
  });

  test("a venue's refusal reaches the trade with its reason", async () => {
    const w = await world();
    await drill(w, { kind: "reject_next" });
    const m = (await w.start({})).body;
    // D4 (context/reports/6.7c.md:26) and missions.mdx:45 (rule 9): a refused first entry keeps the mission in exploring.
    await until(async () => (w.db.query("SELECT state FROM actions WHERE mission_id = ?").get(m.id) as { state: string } | null)?.state === "failed", "action failed");
    expect((await w.mission(m.id)).state).toBe("exploring");
    const a = w.db.query("SELECT state, reason FROM actions WHERE mission_id = ?").get(m.id) as { state: string; reason: string };
    expect(a.state).toBe("failed");
    expect(a.reason).toContain("drill");
  }, 30_000);

  test("what's too small to sell stays in the account, on the record, and the trade ends", async () => {
    const w = await world();
    const m = (await w.start({ assets: ["x:LOT", "x:USDC"] })).body;
    await w.settled(m.id, "live");
    await w.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await w.settled(m.id, "closed");
    expect((await w.journal()).some((e) => e.type === "position.dust")).toBe(true);
    const eth = (await w.money()).find((b) => b.asset === "erc20:eth");
    expect(eth?.amount).toBe("9000000000000000"); // 0.999 held, 0.99 sold: 0.009 in the instrument's 18 decimals
  }, 30_000);

  test("only a paper orb runs drills", async () => {
    const w = await world();
    const live_ = (await w.call("POST", "/sectors", { command_id: cmd(), name: "L", mode: "live" })).body;
    await installEverythingOver(w.call, live_.id);
    const o = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: live_.id, name: "X", network: "real-net" })).body;
    expect((await w.call("POST", `/orbs/${o.id}/drills`, { kind: "reject_next" })).status).toBe(409);
  }, 30_000);
});

test("history bar items contain no id", async () => {
  // proves: threads/tools/bars.7
  for (const name of ["paper-dex", "binance-testnet"]) {
    const { barItem } = await import(`../../../threads/${name}/logic/market.js`);
    expect(barItem(1000, 1000, { open: 1, high: 1, low: 1, close: 1, volume: 1 })).toEqual({ time: 1000, visible_at: 2000, body: { open: 1, high: 1, low: 1, close: 1, volume: 1 } });
  }
});
describe("market buys by a set amount of the quote coin (9.4c)", () => {
  test("a spend buy fills under its spend, and the books equal the fill", async () => {
    const w = await world();
    const m = (await w.start({ qty: undefined, quote_qty: USDC(1000), type: "market" })).body;
    await w.settled(m.id, "live");
    const fill = (await w.journal()).find((e) => e.type === "fill");
    expect(fill).toBeDefined();
    const held = BigInt((await w.mission(m.id)).positions[0].position);
    const baseLeg = fill.content.moved?.find((l: any) => l.asset === "erc20:eth");
    expect(held).toBe(BigInt(baseLeg.amount));
    expect(held).toBeGreaterThan(0n);
    const quoteLeg = fill.content.moved?.find((l: any) => l.asset === "erc20:usdc");
    const spent = -BigInt(quoteLeg.amount);
    expect(spent).toBeGreaterThan(0n);
    expect(spent).toBeLessThanOrEqual(BigInt(USDC(1000).amount));
  }, 30_000);

  const ethUsdc = Instrument.parse({
    assets: ["paper:eth", "paper:usdc"],
    display: "ETH/USDC",
    kind: "spot",
    base: "erc20:eth",
    quote: "erc20:usdc",
    quote_decimals: 6,
    settle: "erc20:usdc",
    price_asset: "erc20:usdc",
    qty_asset: "erc20:eth",
    qty_decimals: 6,
    contract_size: "1",
    contract_asset: "erc20:eth",
    lot_step: "0.001",
    min_qty: "0.001",
    tick_size: "0.01",
  });

  test("a spend in the wrong quote coin is refused, naming the coin", () => {
    const trade = readTrade({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", type: "market", quote_qty: { amount: "1000000000", asset: "erc20:pepe", decimals: 6 } } });
    let caught: unknown;
    try {
      trade.mode.fit(trade.ticket, ethUsdc, null, "open");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(DoorRefused);
    expect((caught as Error).message).toContain("erc20:usdc");
  });

  test("a spend in the wrong decimals for the quote coin is refused, naming the decimals (9.4c R1)", () => {
    const trade = readTrade({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", type: "market", quote_qty: { amount: "1000000000", asset: "erc20:usdc", decimals: 2 } } });
    let caught: unknown;
    try {
      trade.mode.fit(trade.ticket, ethUsdc, null, "open");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(DoorRefused);
    expect((caught as Error).message).toMatch(/decimals/);
  });
});
