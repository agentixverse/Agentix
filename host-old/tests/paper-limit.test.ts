// 9.4b L2: the limit branch of the shared fill (plan §3, Q1).
// A buy fires when the bar's range reaches its limit, at the open when the open is already through it,
// otherwise at the limit; a sell is the mirror. Slippage is applied and capped so a buy never fills above
// its limit and a sell never below. Unit-tested here; the venue's resting and filling is L3's file below.
import { describe, expect, test } from "bun:test";
import { ceilLimit, e18, firedAtQuote as _firedAtQuote, firedInBar as _firedInBar } from "../src/threads/kit/fill.js";
import { startTrade } from "./fixtures/start-trade";

// The words these orders speak: the shared fill takes a mode's own sides, so the test names spot's here.
const SPOT = { openSide: "buy", closeSide: "sell" } as const;
const firedInBar = (order: unknown, bar: unknown, bps: number = 0) => _firedInBar(order as never, bar as never, bps, SPOT);
const firedAtQuote = (order: unknown, quote: unknown, bps: number = 0) => _firedAtQuote(order as never, quote as never, bps, SPOT);

const limit = (side: string, price: string) => ({ order_type: "limit", side, price });
const bar = (open: number, high: number, low: number) => [0, open, high, low, open, 1] as unknown as readonly number[];

describe("a buy limit in a bar", () => {
  test("fires at the open when the open is already through its limit", () => {
    expect(firedInBar(limit("buy", "100"), bar(90, 95, 85))).toBe(e18("90"));
  });
  test("fires at its limit when the bar crosses down through it", () => {
    expect(firedInBar(limit("buy", "100"), bar(110, 112, 99))).toBe(e18("100"));
  });
  test("doesn't fire when the bar never reaches its limit", () => {
    expect(firedInBar(limit("buy", "100"), bar(110, 112, 101))).toBeNull();
  });
  test("slippage is capped so it never fills above its limit", () => {
    expect(firedInBar(limit("buy", "100"), bar(110, 112, 99), 100)).toBe(e18("100"));
  });
  test("slippage applies when it doesn't reach the limit", () => {
    expect(firedInBar(limit("buy", "100"), bar(90, 95, 85), 100)).toBe(e18("90.9"));
  });
  test("fires when the low is exactly its limit", () => {
    expect(firedInBar(limit("buy", "100"), bar(110, 112, 100))).toBe(e18("100"));
  });
  test("fires at the open when the open is exactly its limit", () => {
    expect(firedInBar(limit("buy", "100"), bar(100, 105, 90))).toBe(e18("100"));
  });
  test("a price with more than 18 decimal places never lets a fill cross its true limit", () => {
    expect(ceilLimit("1.0000000000000000001", false)).toBe(1000000000000000001n);
    expect(ceilLimit("1.0000000000000000001", true)).toBe(e18("1"));
    expect(firedInBar(limit("sell", "1.0000000000000000001"), bar(0.5, 2, 0.5))).toBe(1000000000000000001n);
    expect(firedInBar(limit("buy", "1.0000000000000000001"), bar(2, 2.5, 1))).toBe(e18("1"));
  });
});

describe("a sell limit in a bar", () => {
  test("fires at the open when the open is already through its limit", () => {
    expect(firedInBar(limit("sell", "100"), bar(110, 115, 108))).toBe(e18("110"));
  });
  test("fires at its limit when the bar crosses up through it", () => {
    expect(firedInBar(limit("sell", "100"), bar(90, 105, 85))).toBe(e18("100"));
  });
  test("doesn't fire when the bar never reaches its limit", () => {
    expect(firedInBar(limit("sell", "100"), bar(90, 95, 85))).toBeNull();
  });
  test("slippage is capped so it never fills below its limit", () => {
    expect(firedInBar(limit("sell", "100"), bar(90, 105, 85), 100)).toBe(e18("100"));
  });
  test("slippage applies when it doesn't reach the limit", () => {
    expect(firedInBar(limit("sell", "100"), bar(110, 115, 108), 100)).toBe(e18("108.9"));
  });
  test("fires when the high is exactly its limit", () => {
    expect(firedInBar(limit("sell", "100"), bar(90, 100, 85))).toBe(e18("100"));
  });
  test("fires at the open when the open is exactly its limit", () => {
    expect(firedInBar(limit("sell", "100"), bar(100, 105, 95))).toBe(e18("100"));
  });
  test("a price with more than 18 decimal places never lets a fill cross its true limit", () => {
    expect(firedInBar(limit("sell", "1.0000000000000000001"), bar(0.5, 2, 0.5))).toBe(1000000000000000001n);
    expect(firedInBar(limit("buy", "1.0000000000000000001"), bar(2, 2.5, 1))).toBe(e18("1"));
  });
});

describe("a resting limit and the quote", () => {
  const quote = (bid: string, ask: string) => ({ bid, ask, as_of: Date.now() });
  test("a limit fills at a quote through its limit, slipped and capped", () => {
    expect(firedAtQuote(limit("buy", "3100"), quote("2999", "3001"), 5)).toBe(e18("3002.5005"));
    expect(firedAtQuote(limit("sell", "3100"), quote("3198.4", "3199"), 100)).toBe(e18("3166.416"));
  });
  test("a limit doesn't fill at a quote that never gets there", () => {
    expect(firedAtQuote(limit("buy", "2900"), quote("2999", "3001"), 5)).toBeNull();
    expect(firedAtQuote(limit("sell", "2900"), quote("2899", "2901"), 5)).toBeNull();
  });
  test("the cap never crosses the limit at the quote, even with deep slippage", () => {
    expect(firedAtQuote(limit("buy", "3100"), quote("3000", "3002"), 10000)).toBe(e18("3100"));
    expect(firedAtQuote(limit("sell", "3100"), quote("3199", "3200"), 10000)).toBe(e18("3100"));
  });

describe("the trigger comparison and bar rounding", () => {
  test("the trigger comparison never fires on rounding: a bar that never reaches the limit doesn't fill", () => {
    expect(firedInBar(limit("buy", "1"), bar(1.0000000000001, 1.0001, 1.0000000000001))).toBeNull();
    expect(firedInBar(limit("sell", "1"), bar(0.9, 0.9999999999999, 0.8))).toBeNull();
    // ...and a bar that truly reaches it still fills.
    expect(firedInBar(limit("buy", "1.000000000001"), bar(1.0000000000001, 1.0001, 1.0000000000001))).toBe(e18("1"));
    expect(firedInBar(limit("sell", "1"), bar(1.0001, 1.0000000000001, 1.00002))).toBe(e18("1.0001"));
  });
});
});

// L3: the limit on the paper venue — rests through hold, fills at once from a through quote, is rejected
// when post_only says it would fill, and fires in a bar capped at its limit. The harness mirrors paper.test.ts.
import { afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const procs: ReturnType<typeof Bun.spawn>[] = [];
afterEach(async () => {
  const going = procs.splice(0);
  for (const p of going) p.kill("SIGTERM");
  await Promise.allSettled(going.map((p) => p.exited));
});

const USDC = (dollars: number) => ({ amount: String(dollars * 1_000_000), asset: "erc20:usdc", decimals: 6 });
const ETH = (eth: number) => ({ amount: String(Math.round(eth * 1_000_000)), asset: "erc20:eth", decimals: 6 });

async function boot(dir: string, threads: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", SWEEP_MS: "50", REFLEX_MS: "100", ...env }, stdout: "pipe", stderr: "ignore" });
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
  void (async () => {
    while (!(await reader.read()).done);
  })();
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call };
}

async function until(check: () => Promise<boolean>, what: string, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`never: ${what}`);
}

let n = 0;
const cmd = () => `cmd-${n++}-aaaaaa`;

async function world(o: { network?: string; extensions?: string[]; env?: Record<string, string>; costs?: object; starting?: object[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-pv-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-pvt-"));
  cpSync(join(import.meta.dir, "../../threads"), threads, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures/paper-threads"), threads, { recursive: true });
  const h = await boot(dir, threads, o.env);
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
  const made = await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "O", network: o.network ?? "real-net", extensions: o.extensions ?? [], starting: o.starting ?? [USDC(10_000)], ...(o.costs ? { costs: o.costs } : {}) });
  expect(made.status).toBe(201);
  const orb = made.body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", "connected");
  const db = new Database(join(dir, "agentix.db"));
  db.exec("PRAGMA busy_timeout = 5000");
  const writePrices = (data: object) =>
    db.query(
      `INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES ('real-net', ?, ?, 1, 1)
       ON CONFLICT (thread, orb_id) DO UPDATE SET data = excluded.data, version = version + 1`
    ).run(orb.id, JSON.stringify(data));
  const stored = () => JSON.parse((db.query("SELECT data FROM thread_storage WHERE thread = 'paper' AND orb_id = ?").get(orb.id) as { data: string } | null)?.data ?? "{}");
  const start = (spot: object = {}) => startTrade(h, orb, { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: ETH(1), ...spot } });
  const mission = async (id: number) => (await h.call("GET", `/missions/${id}`)).body;
  const settled = (id: number, state: string) => until(async () => (await mission(id)).state === state, `mission ${state}`);
  const journal = async () => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
  return { ...h, dir, threads, db, sector, orb, stored, writePrices, start, mission, settled, journal };
}

describe("a limit on paper", () => {
  test("a quote already through its limit fills it at once, at the slipped quote", async () => {
    const w = await world();
    const m = (await w.start({ type: "limit", price: "3100" })).body;
    await w.settled(m.id, "live");
    const fills = (await w.journal()).filter((e) => e.type === "fill");
    expect(fills.length).toBe(1);
    expect(fills[0].content.basis.source).toBe("quote");
    // The ask is 3001; slippage 5bps moves it to 3002.5005, below the 3100 limit.
    expect(Math.abs(Number(fills[0].content.price) - 3002.5005)).toBeLessThan(0.001);
  }, 30_000);

  test("a post_only limit that would fill on the quote is rejected, not rested", async () => {
    const w = await world();
    const m = (await w.start({ type: "limit", price: "3100", post_only: true })).body;
    await Bun.sleep(2500);
    expect((await w.mission(m.id)).state).toBe("exploring");
    expect((await w.journal()).filter((e) => e.type === "fill")).toEqual([]);
    expect(w.stored().resting ?? {}).toEqual({});
  }, 30_000);

  test("a limit the quote doesn't reach rests through hold and locks cost and fee", async () => {
    const w = await world();
    await w.start({ type: "limit", price: "2900" });
    await Bun.sleep(400);
    expect((await w.journal()).filter((e) => e.type === "fill")).toEqual([]);
    const stored = w.stored();
    expect(Object.values(stored.holds)).toEqual([{ asset: "erc20:usdc", amount: "2900000000" }]);
    expect(Object.keys(stored.resting).length).toBe(1);
  }, 30_000);

  test("a resting limit fires in a bar, capped at its limit, slippage applied once", async () => {
    const w = await world();
    const m = (await w.start({ type: "limit", price: "2900" })).body;
    await Bun.sleep(200);
    const t = Math.floor(Date.now() / 1000) * 1000 + 1000;
    await Bun.sleep(Math.max(0, t + 1000 - Date.now()) + 50);
    w.writePrices({ bars: [[t, 3000, 3010, 2400, 3005, 100]] });
    await until(async () => (await w.journal()).some((e) => e.type === "fill"), "the limit's fill", 15_000);
    const fill = (await w.journal()).filter((e) => e.type === "fill")[0];
    // Slipped once and capped at the 2900 limit: a second slip would fill at 2901.45 and cross it.
    expect(Number(fill.content.price)).toBe(2900);
    expect(fill.content.basis.source).toBe("bar");
    await w.settled(m.id, "live");
  }, 40_000);

  test("a stop with its price is still refused on paper, like an oco", async () => {
    const w = await world();
    const bad = await w.start({ type: "stop_loss_limit", trigger_price: "2500", price: "2400" });
    expect(bad.status).toBe(201);
    await until(async () => (await w.journal()).some((e) => e.type === "refused"), "the refusal", 10_000);
    const refused = (await w.journal()).filter((e) => e.type === "refused");
    expect(refused[0].content.reason).toContain("stop_loss_limit");
    expect((await w.mission(bad.body.id)).state).toBe("exploring");
    expect((await w.journal()).filter((e) => e.type === "fill")).toEqual([]);
    const oco = await w.start({ type: "oco", stop_loss: { trigger_price: "2500" }, take_profit: { trigger_price: "3500" } });
    expect(oco.status).toBeGreaterThanOrEqual(400);
  }, 30_000);
  test("a resting limit fills on a later quote that gets through, capped at its limit", async () => {
    const w = await world();
    const m = (await w.start({ type: "limit", price: "2900" })).body;
    await Bun.sleep(200);
    expect(Object.keys(w.stored().resting).length).toBe(1);
    w.writePrices({ quote: { bid: "2898", ask: "2899", bid_size: null, ask_size: null } });
    await until(async () => (await w.journal()).some((e) => e.type === "fill"), "the limit's fill", 15_000);
    const fill = (await w.journal()).filter((e) => e.type === "fill")[0];
    expect(Number(fill.content.price)).toBe(2900);
    expect(fill.content.basis.source).toBe("quote");
    await w.settled(m.id, "live");
  }, 40_000);

  test("an ioc or fok limit that doesn't fill on the quote is rejected, not rested", async () => {
    const w = await world();
    const m = (await w.start({ type: "limit", price: "2900", time_in_force: "ioc" })).body;
    await Bun.sleep(1500);
    expect((await w.mission(m.id)).state).toBe("exploring");
    expect((await w.journal()).filter((e) => e.type === "fill")).toEqual([]);
    expect(w.stored().resting ?? {}).toEqual({});
    expect(w.stored().holds ?? {}).toEqual({});
    const f = (await w.start({ type: "limit", price: "2900", time_in_force: "fok" })).body;
    await Bun.sleep(1500);
    expect((await w.mission(f.id)).state).toBe("exploring");
    expect((await w.journal()).filter((e) => e.type === "fill")).toEqual([]);
    expect(w.stored().resting ?? {}).toEqual({});
  }, 30_000);

  test("an ioc limit the quote already gets through fills at once", async () => {
    const w = await world();
    const m = (await w.start({ type: "limit", price: "3100", time_in_force: "ioc" })).body;
    await w.settled(m.id, "live");
    const fills = (await w.journal()).filter((e) => e.type === "fill");
    expect(fills.length).toBe(1);
    expect(fills[0].content.basis.source).toBe("quote");
    expect(Math.abs(Number(fills[0].content.price) - 3002.5005)).toBeLessThan(0.001);
  }, 30_000);

  test("the trade's own delay still holds the limit's fill: nothing reads a quote before the delay passes", async () => {
    const w = await world({ costs: { delay_ms: 250 } });
    const m = (await w.start({ type: "limit", price: "3100" })).body;
    await w.settled(m.id, "live");
    const journal = await w.journal();
    const started = journal.find((e) => e.type === "mission.started");
    const fill = journal.find((e) => e.type === "fill");
    // The fill was read after the venue's 250ms delay: without it, this gap is the fold latency (~25ms).
    expect(fill.at - started.at).toBeGreaterThan(200);
    expect(fill.content.basis.source).toBe("quote");
  }, 40_000);

});
