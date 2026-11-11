// Build plan 2.1: the door's checks before a trade, in USD, against docs/concepts/policy.mdx and
// docs/reference/threads/tools/instruments.mdx#what-a-usd-limit-measures. Real host, real workerd, real paper prices.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Instrument } from "../src/threads/market";
import { atRisk, checkVenue, withBuffer } from "../src/trading/instruments";
import { spot as spotMode } from "../src/modes/spot";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const PAGE = readFileSync(join(import.meta.dir, "spec-as-built/spec.mdx"), "utf8");

const spot = Instrument.parse({ assets: ["paper:eth", "paper:usdc"], display: "eth/usdc", kind: "spot", base: "eth", quote: "usdc", settle: "usdc", price_asset: "usdc", qty_asset: "eth", contract_size: "1", contract_asset: "eth", lot_step: "1", min_qty: "1", tick_size: "1"});
const perp = Instrument.parse({ ...spot, assets: ["x:ETH", "x:USD-ETH-perp"], kind: "perp", quote: "usd", settle: "eth", price_asset: "usd", qty_asset: "c", contract_size: "10", contract_asset: "usd" });
const option = Instrument.parse({ ...spot, assets: ["x:ETH", "x:USD-ETH-261106-2200-C-perp"], kind: "option", quote: "usd", settle: "eth", price_asset: "eth", qty_asset: "c", contract_size: "0.5", contract_asset: "eth", expiry: 4102444800000, strike: "2200", right: "call" });
const q = (amount: string, asset: string, decimals = 0) => ({ amount, asset, decimals });
const buy = (qty: { amount: string; asset: string; decimals: number }) => ({ assets: ["paper:eth", "paper:usdc"], side: "buy" as const, qty: { ...qty, asset: "eth" }, order_type: "market" as const });
const venue = { bid: "0.02", ask: "0.03", as_of: 1 };
const money = (m: { amount: bigint; asset: string; decimals: number }) => [Number(m.amount) / 10 ** m.decimals, m.asset];

describe("what a limit measures", () => {
  // Each row on the page, as the sum it describes.
  const ROWS: Record<string, () => void> = {
    "Buy spot": () => {
      expect(money(atRisk(spot, q("5", "eth"), null))).toEqual([5, "eth"]);
    },
  };
  test("each mode says what a limit measures: spot's is quantity × price, and a kind with no mode is refused", () => {
    for (const check of Object.values(ROWS)) check();
    expect(() => atRisk(perp, q("3", "c"), null)).toThrow("no mode");
    expect(() => atRisk(option, q("4", "c"), venue)).toThrow("no mode");
  });
  test("the buffer rounds up, and only ever adds", () => {
    expect(withBuffer(10_000n)).toBe(10_100n);
    expect(withBuffer(1n)).toBe(2n);
  });
});

describe("the venue's state for one pair", () => {
  const NOW = 2_000_000_000_000;
  const quote = { bid: "100", ask: "100", as_of: NOW };
  test("past its expiry, a closed market, or under the minimum value: no new entry", () => {
    expect(() => checkVenue({ ...option, expiry: NOW - 1 }, quote, NOW)).toThrow("expired");
    expect(() => checkVenue(spot, { ...quote, closed: true }, NOW)).toThrow("closed");
    // A minimum value is about the trade's size, so spot's own fit holds it.
    expect(() => spotMode.fit(buy(q("5", "eth")), { ...spot, min_notional: "1000" }, quote, "open")).toThrow("minimum");
  });
  test("otherwise it passes, and a venue that serves no quotes has no market state to check", () => {
    checkVenue(spot, quote, NOW);
    spotMode.fit(buy(q("10", "eth")), { ...spot, min_notional: "1000" }, quote, "open");
    spotMode.fit(buy(q("1", "eth")), { ...spot, min_notional: "1000" }, null, "open");
    checkVenue(spot, null, NOW);
  });
});

describe("through the door", () => {
  const procs: ReturnType<typeof Bun.spawn>[] = [];
  afterEach(async () => {
    for (const p of procs.splice(0)) {
      p.kill("SIGTERM");
      await p.exited;
    }
  });

  async function world(o: { extensions?: string[]; ruleThreads?: boolean; prepare?: (threads: string) => void } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "agentix-lim-"));
    const threads = mkdtempSync(join(tmpdir(), "agentix-limt-"));
    cpSync(join(import.meta.dir, "../../threads"), threads, { recursive: true });
    cpSync(join(import.meta.dir, "fixtures/fault-threads"), threads, { recursive: true });
    if (o.ruleThreads) {
      cpSync(join(import.meta.dir, "fixtures/rule-threads"), threads, { recursive: true });
      rmSync(join(threads, "paper-dex"), { recursive: true });
    }
    o.prepare?.(threads);
    const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real" }, stdout: "pipe", stderr: "ignore" });
    procs.push(proc);
    let port = 0;
    let tail = "";
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      for (const l of tail.split("\n")) if (l.includes('"listening"')) port = JSON.parse(l).port;
      if (port && tail.includes('"state":"open"')) break;
    }
    const token = readFileSync(join(dir, "api.token"), "utf8");
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, body: (await res.json()) as any };
    };
    const sector = (await call("POST", "/sectors", { command_id: "s-1-aaaa", name: "S", mode: "paper" })).body;
    const orbReply = await call("POST", "/orbs", { command_id: "o-1-aaaa", sector_id: sector.id, name: "O", ...(o.extensions ? { network: "fault-net" } : { network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] }), extensions: o.extensions ?? ["paper-dex"] }); const orb = orbReply.body;
    for (let i = 0; i < 200 && (await call("GET", `/orbs/${orb.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);
    let n = 0;
    // A trade is spot's JSON: what a test names goes into it, over a buy.
    const start = (spot: object) => call("POST", "/missions", { command_id: `m-${n++}-aaaaaa`, orb_id: orb.id, trade: { spot: { assets: o.extensions ? ["x:ETH", "x:USDC"] : ["paper:eth", "paper:usdc"], side: "buy", ...spot } } });
    return { call, start, orb, sector };
  }
  const ETH = (eth: number) => ({ amount: String(BigInt(Math.round(eth * 100)) * 10n ** 16n), asset: "paper:eth", decimals: 18 });
  const SOL = (sol: number) => ({ amount: String(BigInt(Math.round(sol * 100)) * 10n ** 16n), asset: "paper:sol", decimals: 18 });
  const USD = (dollars: number) => ({ asset: "fiat:usd", amount: String(BigInt(dollars) * 100_000_000n) });

  test("the $100 limit stops a 5 ETH trade, and lets through what is under it", async () => {
    const { call, start, orb } = await world();
    expect((await call("PUT", `/orbs/${orb.id}/policy`, { max_per_trade: USD(100) })).status).toBe(200);
    const big = await start({ qty: ETH(5) });
    expect(big.status).toBe(409);
    expect(big.body.error).toContain("per trade");
    const small = await start({ qty: ETH(0.01) });
    expect(small.status).toBe(201);
  }, 30_000);

  test("a position limit adds up every asset in USD, and two at once can't both spend it", async () => {
    const { call, start, orb } = await world();
    // 0.01 ETH is about $42 and 0.1 SOL about $21.
    await call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(60) });
    expect((await start({ qty: ETH(0.01) })).status).toBe(201);
    const over = await start({ assets: ["paper:sol", "paper:usdc"], qty: SOL(0.1) });
    expect(over.status).toBe(409);
    expect(over.body.error).toContain("would pass");
    await call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(70) });
    expect((await start({ assets: ["paper:sol", "paper:usdc"], qty: SOL(0.1) })).status).toBe(201);
  }, 30_000);

  test("twenty at once against a USD limit: exposure never passes it", async () => {
    const { call, start, orb } = await world();
    await call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(60) });
    const results = await Promise.all([["paper:eth", "paper:usdc"], ["paper:wbtc", "paper:usdc"], ["paper:sol", "paper:usdc"]].flatMap((assets) => Array.from({ length: 7 }, () => start({ assets, qty: assets[0] === "paper:eth" ? ETH(0.01) : assets[0] === "paper:sol" ? SOL(0.2) : { amount: "500000000000000", asset: "paper:wbtc", decimals: 18 } }))));
    const opened = results.filter((r) => r.status === 201).map((r) => r.body.display);
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.length).toBeLessThan(3);
  }, 30_000);

  test("a limit in a coin is refused when it is set; a close is never measured", async () => {
    const { call, start, orb } = await world();
    const held = await start({ qty: ETH(0.01) });
    const coin = await call("PUT", `/orbs/${orb.id}/policy`, { max_per_trade: { asset: "paper:usdc", amount: "1" } });
    expect(coin.status).toBe(400);
    expect(coin.body.error).toContain("fiat:usd");
    await call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(1) });
    const refused = await start({ assets: ["paper:sol", "paper:usdc"], qty: SOL(0.1) });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("would pass the limit");
    expect((await call("POST", `/missions/${held.body.id}/close`, {})).status).toBe(200);
  }, 30_000);

  test("the price is your source's, not the trading thread's; with no usable source, the trade is refused", async () => {
    // paper-dex is the one paper venue that prices here: fault-dex would be a second.
    const lots = await world({ extensions: ["lots-dex"], prepare: (threads) => rmSync(join(threads, "fault-dex"), { recursive: true }) });
    await lots.call("PUT", `/orbs/${lots.orb.id}/policy`, { max_per_trade: USD(100) });
    // lots-dex would fill at 100, so its own number would pass. paper-dex says about 4,200 an ETH.
    const r = await lots.start({ qty: { amount: "100", asset: "paper:eth", decimals: 2 } });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("per trade");

    const none = await world({
      extensions: ["lots-dex"],
      prepare: (threads) => ["paper-dex", "fault-dex"].forEach((t) => rmSync(join(threads, t), { recursive: true })),
    });
    await none.call("PUT", `/orbs/${none.orb.id}/policy`, { max_per_trade: USD(1000000) });
    const down = await none.start({ qty: { amount: "100", asset: "paper:eth", decimals: 2 } });
    expect(down.status).toBe(409);
    expect(down.body.error).toContain("no paper venue serves quotes");
  }, 40_000);

  test("a short is a mode of its own: spot can't open with a sell, and your policy says which modes may open", async () => {
    const { call, start, sector } = await world({ extensions: ["fault-dex"] });
    const sell = await start({ side: "sell", qty: ETH(0.01) });
    expect(sell.status).toBe(409);
    expect(sell.body.error).toContain("spot can't open with a sell");
    // There is no switch for shorts: a policy names the modes it allows.
    expect((await call("PUT", `/sectors/${sector.id}/policy`, { allow_short: true })).status).toBe(400);
    expect((await call("PUT", `/sectors/${sector.id}/policy`, { modes: ["perp::isolated"] })).status).toBe(200);
    const notAllowed = await start({ qty: ETH(0.01) });
    expect(notAllowed.status).toBe(409);
    expect(notAllowed.body.error).toContain("your policy doesn't allow spot");
    expect((await call("PUT", `/sectors/${sector.id}/policy`, { modes: ["spot"] })).status).toBe(200);
    expect((await start({ qty: ETH(0.01) })).status).toBe(201);
  }, 40_000);

  test("a threshold on counts is checked before the trade: nothing opens, and no kill stands", async () => {
    const { call, start, sector } = await world();
    const code = "open_missions > 1";
    expect((await call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "one-at-a-time", code, effect: "reduce" }] })).status).toBe(200);
    expect((await start({ qty: ETH(0.01) })).status).toBe(201);
    const second = await start({ assets: ["paper:sol", "paper:usdc"], qty: SOL(0.1) });
    expect(second.status).toBe(409);
    expect(second.body.error).toContain("one-at-a-time");
    expect((await call("GET", `/sectors/${sector.id}/kills`)).body).toEqual([]);
  }, 30_000);

  test("a threshold that can't be evaluated refuses the trade", async () => {
    const { call, start, sector } = await world();
    const code = "1 / 0 > 0";
    await call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "broken", code, effect: "reduce" }] });
    const r = await start({ qty: ETH(0.01) });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("broken");
  }, 30_000);

  test("a closed market, a past expiry, a size under the minimum value, and a venue that can't say", async () => {
    const { start } = await world({ extensions: ["rules-dex"], ruleThreads: true });
    const qty = (amount = "1") => ({ amount, asset: "paper:eth", decimals: 0 });
    const refused = async (assets: readonly string[], word: string, amount?: string) => {
      const r = await start({ assets, qty: qty(amount) });
      expect([assets, r.status, r.body.error?.includes(word)]).toEqual([assets, 409, true]);
    };
    await refused(["x:SHUT", "x:USDC"], "closed");
    await refused(["x:GONE", "x:USDC"], "expired");
    await refused(["x:BIG", "x:USDC"], "minimum");
    await refused(["x:LOST", "x:USDC"], "the venue is down");
    expect((await start({ assets: ["x:OPEN", "x:USDC"], qty: qty() })).status).toBe(201);
    expect((await start({ assets: ["x:SOON", "x:USDC"], qty: qty() })).status).toBe(201);
    expect((await start({ assets: ["x:BIG", "x:USDC"], qty: qty("10") })).status).toBe(201);
  }, 30_000);
});
