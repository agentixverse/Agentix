// The thread's contract (threads/propstream/src/{types,arena-client,worker}.ts), as the thread calls it: every player
// route signed with the player's Ed25519 key (x-agx-key / x-agx-timestamp / x-agx-signature), the player named by that
// key and never by a body field. Outputs are the spec's (packages/spec/types/tool.*.output.ts) and `ArenaStatus`.
// In these tests a body's `player` only picks which key signs; it is stripped before the request is sent.
import { describe, expect, test } from "bun:test";
import { Arena } from "../src/arena";
import { openDb } from "../src/db";
import { MockFiberRpc } from "../src/fiber-rpc";
import { createHandler, Ed25519Auth, signRequest } from "../src/http";
import { MockPriceTape } from "../src/tape";
import { ckbToShannons, DEFAULT_CONFIG, e18, type RoundConfig } from "../src/types";

const BUY_IN = ckbToShannons("0.6");
const CONFIG: RoundConfig = {
  ...DEFAULT_CONFIG,
  buy_in_shannons: BUY_IN,
  cool_off_ms: 60_000,
  active_ms: 600_000,
  invoice_safety_margin_ms: 5_000,
  fee_bps: 0,
  slippage_bps: 0,
  max_stale_ms: 30_000,
  void_outage_ms: 120_000,
  pairs: ["solana"],
};
async function key() {
  const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return { id: Buffer.from(await crypto.subtle.exportKey("raw", keys.publicKey)).toString("hex"), keys };
}
const KEYS = [await key(), await key(), await key()];
const [A, B, C] = KEYS.map((k) => k.id) as [string, string, string];
const keyOf = (id: string) => KEYS.find((k) => k.id === id)!.keys.privateKey;
const SOL = ["coingecko:solana", "arena:vusd"];
const CONTRACT = "contract:coingecko:solana";

async function world() {
  let now = 0;
  const db = openDb(":memory:");
  const fiber = new MockFiberRpc(() => now);
  const tape = new MockPriceTape();
  const arena = new Arena({ db, fiber, tape, config: CONFIG, now: () => now });
  await arena.start();
  const handler = createHandler(arena, new Ed25519Auth(() => now));
  /** POSTs as the thread does: signed by `player`'s key when the body names one (the field itself isn't sent). */
  const post = async (path: string, body: Record<string, unknown>) => {
    const { player, ...rest } = body;
    const text = JSON.stringify(rest);
    const headers = typeof player === "string" ? await signRequest(keyOf(player), player, "POST", path, text, now) : { "content-type": "application/json" };
    const res = await handler(new Request(`http://arena${path}`, { method: "POST", headers, body: text }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const get = async (path: string, signer?: string) => {
    const headers = signer ? await signRequest(keyOf(signer), signer, "GET", path, "", now) : {};
    const res = await handler(new Request(`http://arena${path}`, { headers }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const tick = (price: string) => {
    const t = { pair: "solana", price: e18(price), at: now };
    tape.push(t);
    arena.onTick(t);
  };
  const at = (t: number) => (now = t);
  /** Both join through the API, pay, confirm; the round goes active at SOL 100. */
  const activeRound = async () => {
    for (const p of [A, B]) {
      const offer = await post("/api/rounds/join", { player: p, node_pubkey: p });
      expect(offer.status).toBe(200);
      expect(offer.body).toMatchObject({ round_id: "1", amount_shannons: String(BUY_IN) });
      expect(typeof offer.body.invoice).toBe("string");
      const hash = [...fiber.invoices].find(([, i]) => i.address === offer.body.invoice)![0];
      fiber.payInvoice(hash);
      expect((await post("/api/rounds/confirm", { player: p, round_id: "1", payment_hash: hash })).body).toEqual({ joined: true });
      // the same signed request again is a replay: refused with 401, whatever it says
      expect((await post("/api/rounds/confirm", { player: p, round_id: "1", payment_hash: hash })).status).toBe(401);
    }
    at(60_000);
    tick("100");
    await arena.advance();
  };
  const order = (fields: Record<string, unknown>) => ({ assets: SOL, side: "long", type: "market", qty: { amount: "1000000000", asset: CONTRACT, decimals: 8 }, ...fields });
  return { arena, fiber, post, get, tick, at, activeRound, order };
}

describe("GET /api/arena/status?player=", () => {
  test("cool-off, nobody joined: the round, no player, nothing claimable, and a stale tape reads past max_stale_ms", async () => {
    const w = await world();
    const s = await w.get(`/api/arena/status?player=${A}`);
    expect(s.status).toBe(200);
    expect(s.body).toEqual({
      round: { id: "1", phase: "cool_off", phase_ends_at: 60_000, buy_in_shannons: String(BUY_IN), players: 0 },
      player: { joined: false, rank: null, equity: "10000", return_pct: "0", trades: 0, qualified: false },
      last_result: null,
      claimable_shannons: "0",
      next_claim_shannons: "0",
      tape_age_ms: 30_001,
      max_stale_ms: 30_000,
    });
    expect((await w.get("/api/arena/status")).body.player).toBeNull();
  });

  test("active: the player's rank, equity, return as a fraction, trades and qualification; the tape's age", async () => {
    const w = await world();
    await w.activeRound();
    w.at(61_000);
    expect((await w.post("/api/trade", { player: A, action_id: "a1", "perp::isolated": w.order({ leverage: 2 }) })).body).toMatchObject({ action_id: "a1", state: "resting" });
    w.at(62_000);
    w.tick("100");
    w.at(70_000);
    w.tick("110"); // A long 10 SOL from 100: +100
    w.at(71_500);
    const s = (await w.get(`/api/arena/status?player=${A}`)).body;
    expect(s.round).toEqual({ id: "1", phase: "active", phase_ends_at: 660_000, buy_in_shannons: String(BUY_IN), players: 2 });
    expect(s.player).toEqual({ joined: true, rank: 1, equity: "10100", return_pct: "0.01", trades: 1, qualified: true });
    expect(s.tape_age_ms).toBe(1_500);
    expect((await w.get(`/api/arena/status?player=${B}`)).body.player).toMatchObject({ joined: true, rank: 2, trades: 0, qualified: false });
  });

  test("after settlement: last_result won with delta = payout − buy-in and placement; claimable until claimed; the loser lost", async () => {
    const w = await world();
    await w.activeRound();
    w.at(61_000);
    await w.post("/api/trade", { player: A, action_id: "a1", "perp::isolated": w.order({}) });
    await w.post("/api/trade", { player: B, action_id: "b1", "perp::isolated": w.order({ side: "short" }) });
    for (let t = 62_000; t <= 662_000; t += 60_000) {
      w.at(t);
      w.tick(t === 62_000 ? "100" : "110");
    }
    await w.arena.advance();
    const a = (await w.get(`/api/arena/status?player=${A}`)).body;
    expect(a.round).toMatchObject({ id: "2", phase: "cool_off" });
    expect(a.player).toMatchObject({ joined: false });
    expect(a.last_result).toEqual({ round_id: "1", outcome: "claimable", delta_shannons: String(BUY_IN), placement: 1 });
    expect(a.claimable_shannons).toBe(String(BUY_IN * 2n));
    expect((await w.get(`/api/arena/status?player=${B}`)).body.last_result).toEqual({ round_id: "1", outcome: "lost", delta_shannons: String(-BUY_IN), placement: 2 });

    const claimed = await w.post("/api/claim", { player: A, invoice: await w.fiber.issuePlayerInvoice(A, BUY_IN * 2n) });
    expect(claimed.status).toBe(200);
    expect(claimed.body).toMatchObject({ paid_shannons: String(BUY_IN * 2n), round_id: "1" });
    expect(claimed.body.payment_hash).toMatch(/^0x[0-9a-f]{64}$/);
    const after = (await w.get(`/api/arena/status?player=${A}`)).body;
    expect(after.last_result).toMatchObject({ outcome: "won" });
    expect(after.claimable_shannons).toBe("0");
    w.at(662_001); // a fresh timestamp: same body, new signature
    // nothing left: a business rejection is 409 with { status: "rejected", reason }
    const again = await w.post("/api/claim", { player: A, invoice: await w.fiber.issuePlayerInvoice(A, BUY_IN * 2n) });
    expect(again).toEqual({ status: 409, body: { status: "rejected", reason: "nothing_claimable" } });
  });

  test("a cancelled round reads refunded with delta 0", async () => {
    const w = await world();
    const offer = await w.post("/api/rounds/join", { player: A, node_pubkey: A });
    w.fiber.payInvoice([...w.fiber.invoices].find(([, i]) => i.address === offer.body.invoice)![0]);
    await w.post("/api/rounds/confirm", { player: A });
    w.at(60_000);
    w.tick("100");
    await w.arena.advance();
    expect((await w.get(`/api/arena/status?player=${A}`)).body).toMatchObject({
      last_result: { round_id: "1", outcome: "refunded", delta_shannons: "0", placement: null },
      claimable_shannons: String(BUY_IN),
    });
  });
});

describe("spec trade, status, cancel, statement", () => {
  test("a market trade rests until the next fresh tick, then its status is a filled spec report", async () => {
    const w = await world();
    await w.activeRound();
    w.at(61_000);
    const placed = await w.post("/api/trade", { player: A, action_id: "a1", "perp::isolated": w.order({ leverage: 5 }) });
    expect(placed).toEqual({ status: 200, body: { action_id: "a1", state: "resting", side: "long", assets: SOL, simulated: true, at: 61_000 } });
    // the same action_id again, in a new request (a new timestamp, so not a replay), is the same order, not a second one
    w.at(61_001);
    expect((await w.post("/api/trade", { player: A, action_id: "a1", "perp::isolated": w.order({ leverage: 5 }) })).body).toMatchObject({ action_id: "a1", state: "resting" });
    w.at(62_000);
    w.tick("100");
    const s = await w.post("/api/status", { player: A, action_id: "a1" });
    expect(s.body).toEqual({
      action_id: "a1",
      state: "filled",
      filled: { amount: "1000000000", asset: CONTRACT, decimals: 8 },
      price: "100",
      fee: { amount: "0", asset: "arena:vusd", decimals: 18 },
      side: "long",
      assets: SOL,
      simulated: true,
      at: 62_000,
    });
    expect((await w.post("/api/status", { player: A, action_id: "nope" })).body).toEqual({ action_id: "nope", state: "not_found" });
    expect((await w.post("/api/status", { player: B, action_id: "a1" })).body).toEqual({ action_id: "a1", state: "not_found" }); // another player's id
  });

  test("a stop_loss rests on the position, fires as a filled report with pnl, and a resting order cancels", async () => {
    const w = await world();
    await w.activeRound();
    w.at(61_000);
    await w.post("/api/trade", { player: A, action_id: "a1", "perp::isolated": w.order({}) });
    w.at(62_000);
    w.tick("100");
    w.at(63_000);
    const stop = await w.post("/api/trade", { player: A, action_id: "a2", "perp::isolated": w.order({ side: "short", type: "stop_loss", trigger_price: "95", reduce_only: true }) });
    expect(stop.body).toMatchObject({ action_id: "a2", state: "resting" });
    const tp = await w.post("/api/trade", { player: A, action_id: "a3", "perp::isolated": w.order({ side: "short", type: "take_profit", trigger_price: "130", reduce_only: true }) });
    expect(tp.body).toMatchObject({ state: "resting" });
    expect((await w.post("/api/cancel", { player: A, action_id: "c1", target: "a3" })).body).toEqual({ action_id: "a3", state: "cancelled" });
    expect((await w.post("/api/cancel", { player: A, action_id: "c2", target: "a3" })).body).toEqual({ action_id: "a3", state: "cancelled" }); // idempotent
    w.at(64_000);
    w.tick("94");
    expect((await w.post("/api/status", { player: A, action_id: "a2" })).body).toMatchObject({
      action_id: "a2",
      state: "filled",
      side: "short",
      price: "94",
      pnl: { amount: String(-6n * 10n ** 18n * 10n), asset: "arena:vusd", decimals: 18 },
    });
    expect((await w.post("/api/cancel", { player: A, action_id: "c3", target: "a2" })).body).toMatchObject({ action_id: "a2", state: "filled" }); // too late
  });

  test("what can't be placed is a rejected report, not an error; a limit order isn't supported", async () => {
    const w = await world();
    await w.activeRound();
    w.at(61_000);
    expect((await w.post("/api/trade", { player: C, action_id: "x", "perp::isolated": w.order({}) })).body).toEqual({ action_id: "x", state: "rejected", reason: "not_in_active_round" });
    expect((await w.post("/api/trade", { player: A, action_id: "y", "perp::isolated": w.order({ leverage: 99 }) })).body).toMatchObject({ action_id: "y", state: "rejected", reason: "bad_leverage" });
    expect((await w.post("/api/trade", { player: A, action_id: "z", "perp::isolated": w.order({ type: "limit", price: "90" }) })).body).toMatchObject({ state: "rejected", reason: "unsupported_order_type" });
    expect((await w.post("/api/trade", { player: A, action_id: "w", "perp::isolated": w.order({ assets: ["coingecko:dogecoin", "arena:vusd"] }) })).body).toMatchObject({ state: "rejected", reason: "unknown_pair" });
    // malformed input is 400
    expect((await w.post("/api/trade", { player: A, action_id: "v", spot: {} })).status).toBe(400);
  });

  test("statement: balances, account, positions with liquidation price, open orders and fill lines, paged by `after`", async () => {
    const w = await world();
    await w.activeRound();
    w.at(61_000);
    await w.post("/api/trade", { player: A, action_id: "a1", "perp::isolated": w.order({ leverage: 10 }) });
    w.at(62_000);
    w.tick("100");
    w.at(63_000);
    await w.post("/api/trade", { player: A, action_id: "a2", "perp::isolated": w.order({ side: "short", type: "stop_loss", trigger_price: "95", reduce_only: true }) });
    const st = (await w.post("/api/statement", { player: A })).body;
    const usd = (amount: string) => ({ amount, asset: "fiat:usd", decimals: 18 });
    const E = 10n ** 18n;
    expect(st).toMatchObject({
      as_of: 63_000,
      simulated: true,
      balances: [{ amount: String(9_900n * E), asset: "arena:vusd", decimals: 18 }],
      account: { equity_usd: usd(String(10_000n * E)), cash_usd: usd(String(9_900n * E)), margin_used_usd: usd(String(100n * E)) },
      positions: [
        {
          assets: SOL,
          side: "long",
          qty: { amount: "1000000000", asset: CONTRACT, decimals: 8 },
          entry_price: "100",
          margin: { amount: String(100n * E), asset: "arena:vusd", decimals: 18 },
          leverage: 10,
          unrealized_pnl: { amount: "0", asset: "arena:vusd", decimals: 18 },
        },
      ],
      open_orders: [{ client_id: "a2", type: "stop_loss", side: "short", trigger_price: "95" }],
    });
    const position = (st.positions as { liquidation_price: string }[])[0]!;
    expect(Number(position.liquidation_price)).toBeCloseTo(90.452, 2); // (1000 − 100) ÷ (10 × 0.995)
    const lines = st.lines as { id: string; kind: string; client_id: string }[];
    expect(lines.map((l) => [l.kind, l.client_id])).toEqual([["fill", "a1"]]);
    expect(typeof st.next).toBe("string");
    expect((await w.post("/api/statement", { player: A, after: st.next })).body.lines).toEqual([]);
    w.at(63_001);
    expect((await w.get("/api/statement", A)).body).toMatchObject({ simulated: true }); // a signed GET answers too
    expect((await w.get("/api/statement")).status).toBe(401); // unsigned: no player
  });
});

describe("market reads, POST with spec input and GET", () => {
  test("instruments, quote, mark, funding, margin and bars in the spec's shapes", async () => {
    const w = await world();
    w.at(1_000);
    w.tick("100");
    w.at(61_000);
    w.tick("101.5");
    w.at(62_000);
    const instruments = await w.post("/api/instruments", {});
    expect(instruments.body as unknown).toEqual([
      {
        assets: SOL,
        display: "SOLANA-PERP",
        kind: "perp",
        base: "coingecko:solana",
        quote: "arena:vusd",
        quote_decimals: 18,
        settle: "arena:vusd",
        price_asset: "arena:vusd",
        qty_asset: CONTRACT,
        qty_decimals: 8,
        contract_size: "1",
        contract_asset: "coingecko:solana",
        lot_step: "0.00000001",
        min_qty: "0.00000001",
        tick_size: "0.00000001",
        max_leverage: 50,
      },
    ]);
    expect((await w.post("/api/instruments", { assets: ["coingecko:bitcoin", "arena:vusd"] })).body).toBeNull(); // spec: not found is null
    expect((await w.post("/api/quote", { assets: SOL })).body).toEqual({ bid: "101.5", ask: "101.5", as_of: 61_000, simulated: true });
    expect((await w.post("/api/mark", { assets: SOL })).body).toEqual({ mark: "101.5", index: null, as_of: 61_000 });
    expect((await w.post("/api/funding", { assets: SOL, from: 0, to: 62_000 })).body).toEqual({ next: { rate: "0.0001", at: null, interval_ms: CONFIG.funding_interval_ms }, past: [] });
    expect((await w.post("/api/margin", { assets: SOL })).body).toEqual({ unit: "notional", tiers: [{ up_to: Number.MAX_SAFE_INTEGER, maintenance_rate: 0.005, deduction: 0, max_leverage: 50 }] });
    expect((await w.post("/api/bars", { assets: SOL, interval: "1m", from: 0, to: 120_000 })).body).toEqual({
      items: [
        { time: 0, body: { open: 100, high: 100, low: 100, close: 100, volume: null } },
        { time: 60_000, body: { open: 101.5, high: 101.5, low: 101.5, close: 101.5, volume: null } },
      ],
      simulated: true,
    });
    // GET with ?pair= answers the same shapes
    expect((await w.get("/api/mark?pair=solana")).body).toEqual({ mark: "101.5", index: null, as_of: 61_000 });
    // an unknown pair is 400
    expect((await w.post("/api/quote", { assets: ["coingecko:dogecoin", "arena:vusd"] })).status).toBe(400);
  });
});
