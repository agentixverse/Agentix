import { describe, expect, test } from "bun:test";
import { Arena } from "../src/arena";
import { openDb } from "../src/db";
import { MockFiberRpc } from "../src/fiber-rpc";
import { Ed25519Auth, createHandler, signRequest } from "../src/http";
import { MockPriceTape } from "../src/tape";
import { ckbToShannons, DEFAULT_CONFIG, e18, type RoundConfig } from "../src/types";

// Settlement is claim-based: fnn's keysend makes its own preimage, so a pushed payout's hash can't be stored before
// the send. Every payout and refund is written as `claimable`; the player's node claims it with its own invoice.

const BUY_IN = ckbToShannons("100");
const POOL = BUY_IN * 2n;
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

async function player(name: string) {
  const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const id = Buffer.from(await crypto.subtle.exportKey("raw", keys.publicKey)).toString("hex");
  return { name, id, keys, node: `03${name}node` };
}

async function world() {
  let now = 0;
  const clock = () => now;
  const db = openDb(":memory:");
  const fiber = new MockFiberRpc(clock);
  const tape = new MockPriceTape();
  const make = () => new Arena({ db, fiber, tape, config: CONFIG, now: clock });
  let arena = make();
  await arena.start();
  const [a, b, c] = [await player("a"), await player("b"), await player("c")];
  const at = (t: number) => (now = t);
  const tick = (price: string) => {
    const t = { pair: "solana", price: e18(price), at: now };
    tape.push(t);
    arena.onTick(t);
  };
  const enter = async (p: Awaited<ReturnType<typeof player>>) => {
    const j = await arena.join(p.id, p.node);
    fiber.payInvoice(j.payment_hash);
    expect((await arena.confirm(p.id)).status).toBe("paid");
    return j;
  };
  /** a goes long, b short, SOL rises: a wins. Ends with the round settled. */
  const playRound = async () => {
    await enter(a);
    await enter(b);
    at(60_000);
    tick("100");
    await arena.advance();
    expect(arena.round().phase).toBe("active");
    at(61_000);
    expect(arena.trade(a.id, { pair: "solana", side: "long", qty: e18("10"), leverage: 2 })).toMatchObject({ status: "accepted" });
    expect(arena.trade(b.id, { pair: "solana", side: "short", qty: e18("10"), leverage: 2 })).toMatchObject({ status: "accepted" });
    for (let t = 62_000; t <= 662_000; t += 60_000) {
      at(t);
      tick(t === 62_000 ? "100" : t >= 300_000 ? "120" : "110");
    }
    await arena.advance();
  };
  const owed = (p: { id: string }, kind = "payout") => arena.obligations(p.id).find((o) => o.kind === kind);
  return {
    db, fiber, tape, a, b, c, at, tick, enter, playRound, owed,
    get arena() {
      return arena;
    },
    restart: async () => {
      arena = make();
      await arena.start();
      return arena;
    },
  };
}

describe("arena failure drills", () => {
  test("1. happy path: two players fund, trade, and the winner claims 100% of the pool, once", async () => {
    const w = await world();
    await w.playRound();
    expect(w.arena.roundById(1).phase).toBe("settled");
    expect(w.owed(w.a)).toMatchObject({ status: "claimable", amount_shannons: String(POOL) });
    expect(w.owed(w.b)).toBeUndefined();
    expect(w.fiber.sendCalls).toHaveLength(0); // nothing is pushed
    expect(await w.arena.claim(w.a.id, await w.fiber.issuePlayerInvoice(w.a.node, POOL))).toMatchObject({ status: "paid", amount_shannons: String(POOL), round_id: 1 });
    expect(w.fiber.received.get(w.a.node)).toBe(POOL);
    expect(w.fiber.received.get(w.b.node)).toBeUndefined();
    expect(w.arena.round().phase).toBe("cool_off");
    expect(await w.arena.claim(w.b.id, await w.fiber.issuePlayerInvoice(w.b.node, POOL))).toEqual({ status: "rejected", reason: "nothing_claimable" });
  });

  test("2. an unpaid or unknown player can't trade: rejected, not_in_active_round", async () => {
    const w = await world();
    await w.arena.join(w.c.id, w.c.node);
    await w.enter(w.a);
    await w.enter(w.b);
    w.at(60_000);
    w.tick("100");
    await w.arena.advance();
    expect(w.arena.trade(w.c.id, { pair: "solana", side: "long", qty: e18("1"), leverage: 1 })).toEqual({ status: "rejected", reason: "not_in_active_round" });
    expect(w.arena.trade("nobody", { pair: "solana", side: "long", qty: e18("1"), leverage: 1 })).toEqual({ status: "rejected", reason: "not_in_active_round" });
  });

  test("3. a buy-in that lands after cool-off closes is credited as claimable, not swallowed", async () => {
    const w = await world();
    const late = await w.arena.join(w.c.id, w.c.node);
    await w.enter(w.a);
    await w.enter(w.b);
    w.at(60_000);
    w.tick("100");
    await w.arena.advance();
    w.fiber.payInvoice(late.payment_hash, true);
    expect((await w.arena.confirm(w.c.id)).status).toBe("late_credit");
    expect(w.owed(w.c, "late_credit")).toMatchObject({ status: "claimable", amount_shannons: String(BUY_IN) });
    expect(await w.arena.claim(w.c.id, await w.fiber.issuePlayerInvoice(w.c.node, BUY_IN))).toMatchObject({ status: "paid" });
    expect(w.fiber.received.get(w.c.node)).toBe(BUY_IN);
  });

  test("4. a claim's send_payment times out (delivered), the server restarts, reconcile completes it: zero double-pays", async () => {
    const w = await world();
    await w.playRound();
    w.fiber.timeoutNextSends = 1;
    expect(await w.arena.claim(w.a.id, await w.fiber.issuePlayerInvoice(w.a.node, POOL))).toMatchObject({ status: "pending" });
    expect(w.owed(w.a)).toMatchObject({ status: "pending_reconcile" });
    expect(w.owed(w.a)!.payment_hash).toMatch(/^0x[0-9a-f]{64}$/);
    await w.restart(); // start() reconciles by get_payment(hash)
    expect(w.owed(w.a)!.status).toBe("sent");
    expect(w.fiber.sendCalls).toHaveLength(1);
    expect(w.fiber.received.get(w.a.node)).toBe(POOL);
    // a second claim while it is in flight or after it is paid finds nothing
    expect(await w.arena.claim(w.a.id, await w.fiber.issuePlayerInvoice(w.a.node, POOL))).toEqual({ status: "rejected", reason: "nothing_claimable" });
  });

  test("4b. an in-flight claim stays pending_reconcile and settles once after restart", async () => {
    const w = await world();
    await w.playRound();
    w.fiber.settleLater = true;
    expect(await w.arena.claim(w.a.id, await w.fiber.issuePlayerInvoice(w.a.node, POOL))).toMatchObject({ status: "pending" });
    w.fiber.settleAll();
    await w.restart();
    expect(w.owed(w.a)!.status).toBe("sent");
    expect(w.fiber.received.get(w.a.node)).toBe(POOL);
    expect(w.fiber.sendCalls).toHaveLength(1);
  });

  test("4c. a send the node never recorded is re-sent with the same stored invoice after restart, and paid once", async () => {
    const w = await world();
    await w.playRound();
    w.fiber.dropNextSends = 1;
    const invoice = await w.fiber.issuePlayerInvoice(w.a.node, POOL);
    await w.arena.claim(w.a.id, invoice);
    expect(w.fiber.received.get(w.a.node)).toBeUndefined();
    await w.restart();
    expect(w.owed(w.a)!.status).toBe("sent");
    expect(w.fiber.sendCalls.map((s) => s.invoice)).toEqual([invoice, invoice]);
    expect(w.fiber.received.get(w.a.node)).toBe(POOL);
    await w.arena.reconcilePending();
    expect(w.fiber.received.get(w.a.node)).toBe(POOL);
  });

  test("5. winner offline: the claim fails and stays claimable; a later /api/claim pays once; a repeat is refused", async () => {
    const w = await world();
    await w.playRound();
    w.fiber.offline.add(w.a.node);
    expect(await w.arena.claim(w.a.id, await w.fiber.issuePlayerInvoice(w.a.node, POOL))).toEqual({ status: "rejected", reason: "payment_failed" });
    expect(w.owed(w.a)!.status).toBe("claimable");
    w.fiber.offline.delete(w.a.node);

    const handler = createHandler(w.arena, new Ed25519Auth(() => 660_000));
    const claim = async (body: unknown) => {
      const text = JSON.stringify(body);
      const headers = await signRequest(w.a.keys.privateKey, w.a.id, "POST", "/api/claim", text, 660_000);
      return handler(new Request("http://arena/api/claim", { method: "POST", headers, body: text }));
    };
    const first = await claim({ invoice: await w.fiber.issuePlayerInvoice(w.a.node, POOL) });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ paid_shannons: String(POOL), round_id: "1" });
    expect(w.fiber.received.get(w.a.node)).toBe(POOL);
    const again = await claim({ invoice: await w.fiber.issuePlayerInvoice(w.a.node, POOL) });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ status: "rejected", reason: "nothing_claimable" });
    expect(w.fiber.received.get(w.a.node)).toBe(POOL);
    const forged = await handler(new Request("http://arena/api/claim", { method: "POST", headers: { "x-agx-key": w.a.id, "x-agx-timestamp": "660000", "x-agx-signature": "00" }, body: "{}" }));
    expect(forged.status).toBe(401);
  });

  test("5b. a claim to another node's invoice, or for the wrong amount, is refused and pays nothing", async () => {
    const w = await world();
    await w.playRound();
    expect(await w.arena.claim(w.a.id, await w.fiber.issuePlayerInvoice(w.b.node, POOL))).toEqual({ status: "rejected", reason: "payee_mismatch" });
    const wrong = await w.arena.claim(w.a.id, await w.fiber.issuePlayerInvoice(w.a.node, 1n));
    expect((wrong as { reason: string }).reason).toStartWith("amount_mismatch");
    expect(w.fiber.sendCalls).toHaveLength(0);
    expect(w.owed(w.a)!.status).toBe("claimable");
  });

  test("6a. an underfilled round (< 2 paid) is cancelled and every paid buy-in is claimable back", async () => {
    const w = await world();
    await w.enter(w.a);
    await w.arena.join(w.b.id, w.b.node);
    w.at(60_000);
    w.tick("100");
    await w.arena.advance();
    expect(w.arena.roundById(1).phase).toBe("cancelled");
    expect(w.owed(w.a, "refund")).toMatchObject({ status: "claimable", amount_shannons: String(BUY_IN) });
    expect(w.owed(w.b, "refund")).toBeUndefined();
    expect(await w.arena.claim(w.a.id, await w.fiber.issuePlayerInvoice(w.a.node, BUY_IN))).toMatchObject({ status: "paid" });
    expect(w.arena.round().phase).toBe("cool_off");
  });

  test("6b. a tape outage longer than void_outage_ms voids the round and refunds every paid buy-in", async () => {
    const w = await world();
    await w.enter(w.a);
    await w.enter(w.b);
    w.at(60_000);
    w.tick("100");
    await w.arena.advance();
    w.at(61_000);
    w.arena.trade(w.a.id, { pair: "solana", side: "long", qty: e18("1"), leverage: 1 });
    w.at(100_000);
    expect(w.arena.trade(w.b.id, { pair: "solana", side: "long", qty: e18("1"), leverage: 1 })).toEqual({ status: "rejected", reason: "stale_tape" });
    w.at(60_000 + 120_001);
    await w.arena.advance();
    expect(w.arena.roundById(1).phase).toBe("voided");
    expect([w.owed(w.a, "refund")?.status, w.owed(w.b, "refund")?.status]).toEqual(["claimable", "claimable"]);
  });
});

describe("the HTTP API with Ed25519Auth", () => {
  test("public reads answer without auth; a player's routes need a valid signature", async () => {
    const w = await world();
    await w.enter(w.a);
    await w.enter(w.b);
    w.at(60_000);
    w.tick("120");
    await w.arena.advance();
    const handler = createHandler(w.arena, new Ed25519Auth(() => 60_000));
    const get = async (path: string) => (await handler(new Request(`http://arena${path}`))).json();
    expect(await get("/health")).toMatchObject({ ok: true });
    expect(await get(`/api/arena/status?player=${w.a.id}`)).toMatchObject({ round: { phase: "active" }, player: { joined: true } });
    expect(await get("/api/mark?pair=solana")).toMatchObject({ mark: "120" });
    expect((await handler(new Request("http://arena/api/trade", { method: "POST", body: "{}" }))).status).toBe(401);
    const text = JSON.stringify({ action_id: "s1", "perp::isolated": { assets: ["coingecko:solana", "arena:vusd"], side: "long", type: "market", qty: { amount: "100000000", asset: "contract:coingecko:solana", decimals: 8 }, leverage: 2 } });
    const headers = await signRequest(w.a.keys.privateKey, w.a.id, "POST", "/api/trade", text, 60_000);
    expect(await (await handler(new Request("http://arena/api/trade", { method: "POST", headers, body: text }))).json()).toMatchObject({ action_id: "s1", state: "resting" });
    // the same signed request again is a replay: refused
    expect((await handler(new Request("http://arena/api/trade", { method: "POST", headers, body: text }))).status).toBe(401);
  });
});
