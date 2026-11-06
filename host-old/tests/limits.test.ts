// Build plan 2.1: the door's checks before a trade, in USD, against docs/concepts/policy.mdx and
// docs/threads/spec.mdx#what-a-usd-limit-measures. Real host, real workerd, real paper prices.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Instrument } from "../src/threads/market";
import { atRisk, checkVenue, withBuffer } from "../src/trading/instruments";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const PAGE = readFileSync(join(import.meta.dir, "../../docs/threads/spec.mdx"), "utf8");

const spot = Instrument.parse({ pair: "ETH/USDC", kind: "spot", base: "eth", quote: "usdc", settle: "usdc", price_asset: "usdc", qty_asset: "eth", contract_size: "1", contract_asset: "eth", lot_step: "1", min_qty: "1", tick_size: "1", shortable: true });
const pool = Instrument.parse({ ...spot, pair: "ETH/USDC@500", kind: "pool" });
const perp = Instrument.parse({ ...spot, pair: "ETH/USD:ETH", kind: "perp", quote: "usd", settle: "eth", price_asset: "usd", qty_asset: "c", contract_size: "10", contract_asset: "usd" });
const option = Instrument.parse({ ...spot, pair: "ETH/USD:ETH-261106-2200-C", kind: "option", quote: "usd", settle: "eth", price_asset: "eth", qty_asset: "c", contract_size: "0.5", contract_asset: "eth", expiry: 4102444800000, strike: "2200", right: "call" });
const outcome = Instrument.parse({ ...spot, pair: "YES/USDC", kind: "outcome", base: "yes", qty_asset: "yes", contract_asset: "yes", expiry: 4102444800000 });
const q = (amount: string, asset: string, decimals = 0) => ({ amount, asset, decimals });
const venue = { bid: "0.02", ask: "0.03", as_of: 1 };
const money = (m: { amount: bigint; asset: string; decimals: number }) => [Number(m.amount) / 10 ** m.decimals, m.asset];

describe("what a limit measures", () => {
  // Each row on the page, as the sum it describes.
  const ROWS: Record<string, () => void> = {
    "Buy spot, a pool or an outcome": () => {
      expect(money(atRisk(spot, "buy", q("5", "eth"), null))).toEqual([5, "eth"]);
      expect(money(atRisk(pool, "buy", q("5", "eth"), null))).toEqual([5, "eth"]);
      expect(money(atRisk(outcome, "buy", q("100", "yes"), { bid: "0.40", ask: "0.50", as_of: 1 }))).toEqual([50, "usdc"]);
    },
    "A perp or a future, either side": () => {
      for (const side of ["buy", "sell"] as const) expect(money(atRisk(perp, side, q("3", "c"), null))).toEqual([30, "usd"]);
    },
    "Buy an option": () => expect(money(atRisk(option, "buy", q("4", "c"), venue))).toEqual([0.06, "eth"]),
    "Sell an option": () => expect(money(atRisk(option, "sell", q("4", "c"), null))).toEqual([2, "eth"]),
    "Sell an outcome": () => expect(money(atRisk(outcome, "sell", q("100", "yes"), null))).toEqual([100, "usdc"]),
  };
  test("every row on the page is here, and is the sum it says", () => {
    const start = PAGE.indexOf("#### What a USD limit measures");
    const rows = PAGE.slice(start, PAGE.indexOf("\n#", start + 10)).split("\n").filter((l) => l.startsWith("|") && !l.startsWith("|---")).slice(1).map((l) => l.split("|")[1]!.trim());
    expect(Object.keys(ROWS).sort()).toEqual(rows.sort());
    for (const check of Object.values(ROWS)) check();
  });
  test("a price only the venue knows, and it can't say: refused", () => {
    expect(() => atRisk(option, "buy", q("4", "c"), null)).toThrow("can't say");
    expect(() => atRisk(option, "buy", q("4", "c"), { ...venue, ask: null })).toThrow("can't say");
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
    expect(() => checkVenue({ ...option, expiry: NOW - 1 }, q("1", "c"), "buy", quote, NOW)).toThrow("expired");
    expect(() => checkVenue(spot, q("1", "eth"), "buy", { ...quote, closed: true }, NOW)).toThrow("closed");
    expect(() => checkVenue({ ...spot, min_notional: "1000" }, q("5", "eth"), "buy", quote, NOW)).toThrow("minimum");
  });
  test("otherwise it passes, and a venue that serves no quotes has no market state to check", () => {
    checkVenue(spot, q("1", "eth"), "buy", quote, NOW);
    checkVenue({ ...spot, min_notional: "1000" }, q("10", "eth"), "buy", quote, NOW);
    checkVenue(spot, q("1", "eth"), "buy", null, NOW);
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
    const start = (body: object) => call("POST", "/missions", { command_id: `m-${n++}-aaaaaa`, orb_id: orb.id, pair: "ETH/USDC", side: "buy", ...body });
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
    const over = await start({ pair: "SOL/USDC", qty: SOL(0.1) });
    expect(over.status).toBe(409);
    expect(over.body.error).toContain("would pass");
    await call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(70) });
    expect((await start({ pair: "SOL/USDC", qty: SOL(0.1) })).status).toBe(201);
  }, 30_000);

  test("twenty at once against a USD limit: exposure never passes it", async () => {
    const { call, start, orb } = await world();
    await call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(60) });
    const results = await Promise.all(["ETH/USDC", "WBTC/USDC", "SOL/USDC"].flatMap((pair) => Array.from({ length: 7 }, () => start({ pair, qty: pair === "ETH/USDC" ? ETH(0.01) : pair === "SOL/USDC" ? SOL(0.2) : { amount: "500000000000000", asset: "paper:wbtc", decimals: 18 } }))));
    const opened = results.filter((r) => r.status === 201).map((r) => r.body.pair);
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.length).toBeLessThan(3);
  }, 30_000);

  test("a limit in another asset is still refused, not guessed; a close is never measured", async () => {
    const { call, start, orb } = await world();
    const held = await start({ qty: ETH(0.01) });
    await call("PUT", `/orbs/${orb.id}/policy`, { max_per_trade: { asset: "paper:usdc", amount: "1" }, max_position: USD(1) });
    const refused = await start({ pair: "SOL/USDC", qty: SOL(0.1) });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("can't measure");
    expect((await call("POST", `/missions/${held.body.id}/close`, {})).status).toBe(200);
  }, 30_000);

  test("the price is your source's, not the trading thread's; with no usable source, the trade is refused", async () => {
    const lots = await world({ extensions: ["lots-dex"] });
    await lots.call("PUT", `/orbs/${lots.orb.id}/policy`, { max_per_trade: USD(100) });
    // lots-dex would fill at 100, so its own number would pass. paper-dex says about 4,200 an ETH.
    const r = await lots.start({ qty: { amount: "100", asset: "paper:eth", decimals: 2 } });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("per trade");

    const none = await world({
      extensions: ["lots-dex"],
      prepare: (threads) => rmSync(join(threads, "paper-dex"), { recursive: true }),
    });
    await none.call("PUT", `/orbs/${none.orb.id}/policy`, { max_per_trade: USD(1000000) });
    const down = await none.start({ qty: { amount: "100", asset: "paper:eth", decimals: 2 } });
    expect(down.status).toBe(409);
    expect(down.body.error).toContain("no paper venue serves quotes");
  }, 40_000);

  test("a short needs both keys: the venue's and your mandate", async () => {
    const { call, start, sector } = await world({ extensions: ["fault-dex"] });
    const noMandate = await start({ side: "sell", qty: ETH(0.01) });
    expect(noMandate.status).toBe(409);
    expect(noMandate.body.error).toContain("doesn't allow shorts");
    expect((await call("PUT", `/sectors/${sector.id}/policy`, { allow_short: true })).status).toBe(200);
    expect((await start({ side: "sell", qty: ETH(0.01) })).status).toBe(201);

    const longOnly = await world({ extensions: ["lots-dex"] });
    await longOnly.call("PUT", `/sectors/${longOnly.sector.id}/policy`, { allow_short: true });
    const noVenue = await longOnly.start({ side: "sell", qty: { amount: "100", asset: "paper:eth", decimals: 2 } });
    expect(noVenue.status).toBe(409);
    expect(noVenue.body.error).toContain("doesn't declare short");
  }, 40_000);

  test("a threshold on counts is checked before the trade: nothing opens, and no kill stands", async () => {
    const { call, start, sector } = await world();
    const code = "open_missions > 1";
    expect((await call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "one-at-a-time", code, effect: "reduce" }] })).status).toBe(200);
    expect((await start({ qty: ETH(0.01) })).status).toBe(201);
    const second = await start({ pair: "SOL/USDC", qty: SOL(0.1) });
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
    const refused = async (pair: string, word: string, amount?: string) => {
      const r = await start({ pair, qty: qty(amount) });
      expect([pair, r.status, r.body.error?.includes(word)]).toEqual([pair, 409, true]);
    };
    await refused("SHUT/USDC", "closed");
    await refused("GONE/USDC", "expired");
    await refused("BIG/USDC", "minimum");
    await refused("LOST/USDC", "the venue is down");
    expect((await start({ pair: "OPEN/USDC", qty: qty() })).status).toBe(201);
    expect((await start({ pair: "SOON/USDC", qty: qty() })).status).toBe(201);
    expect((await start({ pair: "BIG/USDC", qty: qty("10") })).status).toBe(201);
  }, 30_000);
});
