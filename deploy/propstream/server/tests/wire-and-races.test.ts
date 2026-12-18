import { describe, expect, test } from "bun:test";
import { Arena } from "../src/arena";
import { openDb } from "../src/db";
import { hashOf, JsonRpcFiberClient, MockFiberRpc, PaymentNotFound, RpcTimeout, type Hex } from "../src/fiber-rpc";
import { CoinGeckoTape, isStale, MockPriceTape } from "../src/tape";
import { ckbToShannons, DEFAULT_CONFIG, e18, fromE18, type RoundConfig } from "../src/types";

const CONFIG: RoundConfig = { ...DEFAULT_CONFIG, buy_in_shannons: ckbToShannons("100"), cool_off_ms: 60_000, active_ms: 600_000, invoice_safety_margin_ms: 5_000, fee_bps: 0, slippage_bps: 0, pairs: ["solana"] };
const POOL = ckbToShannons("200");

async function settledRound() {
  let now = 0;
  const db = openDb(":memory:");
  const fiber = new MockFiberRpc(() => now);
  const tape = new MockPriceTape();
  let arena = new Arena({ db, fiber, tape, config: CONFIG, now: () => now });
  await arena.start();
  for (const p of ["a", "b"]) {
    const j = await arena.join(p, `node-${p}`);
    fiber.payInvoice(j.payment_hash);
    await arena.confirm(p);
  }
  const tick = (price: string) => {
    const t = { pair: "solana", price: e18(price), at: now };
    tape.push(t);
    arena.onTick(t);
  };
  now = 60_000;
  tick("100");
  await arena.advance();
  return {
    db, fiber, tick,
    at: (t: number) => (now = t),
    get arena() {
      return arena;
    },
    restart: async () => {
      arena = new Arena({ db, fiber, tape, config: CONFIG, now: () => now });
      await arena.start();
      return arena;
    },
  };
}

describe("races and restarts", () => {
  test("two claims at once for the same payout pay it once", async () => {
    const w = await settledRound();
    w.at(61_000);
    w.arena.trade("a", { pair: "solana", side: "long", qty: e18("1"), leverage: 1 });
    w.arena.trade("b", { pair: "solana", side: "short", qty: e18("1"), leverage: 1 });
    for (let t = 62_000; t <= 662_000; t += 60_000) {
      w.at(t);
      w.tick(t === 62_000 ? "100" : "110");
    }
    await w.arena.advance();
    const [x, y] = await Promise.all([w.arena.claim("a", await w.fiber.issuePlayerInvoice("node-a", POOL)), w.arena.claim("a", await w.fiber.issuePlayerInvoice("node-a", POOL))]);
    expect([x.status, y.status].sort()).toEqual(["paid", "rejected"]);
    expect(w.fiber.received.get("node-a")).toBe(POOL);
  });

  test("a restart mid-round voids it and makes every paid buy-in claimable (positions aren't kept)", async () => {
    const w = await settledRound();
    expect(w.arena.round().phase).toBe("active");
    const after = await w.restart();
    expect(after.roundById(1)).toMatchObject({ phase: "voided" });
    expect(after.obligations("a").find((o) => o.kind === "refund")?.status).toBe("claimable");
    expect(after.obligations("b").find((o) => o.kind === "refund")?.status).toBe("claimable");
    expect(after.round().phase).toBe("cool_off");
  });
});

describe("the fnn wire (nervosnetwork/fiber@1705ddcb crates/fiber-json-types)", () => {
  test("methods, hex amounts and expiry, pubkey, max_fee_amount, and no keysend or caller preimage on send_payment", async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const answers: Record<string, unknown> = {
      node_info: { result: { pubkey: "02aa", version: "0.6.0", addresses: [] } },
      new_invoice: { result: { invoice_address: "fibt1x", invoice: { currency: "Fibt", amount: "0x2540be400", data: { timestamp: "0x1", payment_hash: "0xabc", attrs: [] } } } },
      get_invoice: { result: { invoice_address: "fibt1x", invoice: {}, status: "Paid" } },
      send_payment: { result: { payment_hash: "0xdef", status: "Inflight", created_at: "0x1", last_updated_at: "0x1", fee: "0x0" } },
      get_payment: { error: { code: -32000, message: "Payment session not found" } },
      parse_invoice: { result: { invoice: { currency: "Fibt", amount: "0x2540be400", data: { timestamp: "0x1", payment_hash: "0x01", attrs: [{ description: "d" }, { payee_public_key: "03bb" }] } } } },
    };
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body.jsonrpc).toBe("2.0");
      calls.push({ method: body.method, params: body.params[0] });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...(answers[body.method] as object) }));
    }) as unknown as typeof fetch;
    const rpc = new JsonRpcFiberClient("http://fnn", { currency: "Fibt", fetchImpl });
    expect(await rpc.nodeInfo()).toEqual({ pubkey: "02aa" });
    const preimage = `0x${"11".repeat(32)}` as Hex;
    expect(await rpc.newInvoice({ amount: ckbToShannons("100"), description: "d", expiry_s: 55, payment_preimage: preimage })).toEqual({ invoice_address: "fibt1x", payment_hash: "0xabc" });
    expect(calls[1]).toEqual({ method: "new_invoice", params: { amount: "0x2540be400", currency: "Fibt", description: "d", expiry: "0x37", payment_preimage: preimage, hash_algorithm: "sha256" } });
    expect(await rpc.getInvoice("0xabc")).toEqual({ status: "Paid" });
    expect(calls[2]).toEqual({ method: "get_invoice", params: { payment_hash: "0xabc" } });
    expect(await rpc.sendPayment({ invoice: "fibt1y", max_fee_amount: ckbToShannons("1") })).toMatchObject({ payment_hash: "0xdef", status: "Inflight" });
    expect(calls[3]).toEqual({ method: "send_payment", params: { invoice: "fibt1y", max_fee_amount: "0x5f5e100" } });
    expect(Object.keys(calls[3]!.params)).not.toContain("payment_preimage");
    expect(Object.keys(calls[3]!.params)).not.toContain("keysend");
    expect(rpc.getPayment("0x1")).rejects.toBeInstanceOf(PaymentNotFound);
    expect(await rpc.parseInvoice("fibt1y")).toEqual({ payment_hash: "0x01", amount: ckbToShannons("100"), payee: "03bb" });
    const dead = new JsonRpcFiberClient("http://fnn", { fetchImpl: (async () => { throw new Error("aborted"); }) as unknown as typeof fetch });
    expect(dead.nodeInfo()).rejects.toBeInstanceOf(RpcTimeout);
  });

  test("an invoice with no payee attribute parses with payee null", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { invoice: { currency: "Fibt", data: { timestamp: "0x1", payment_hash: "0x02", attrs: [] } } } }))) as unknown as typeof fetch;
    expect(await new JsonRpcFiberClient("http://fnn", { fetchImpl }).parseInvoice("x")).toEqual({ payment_hash: "0x02", amount: null, payee: null });
  });

  test("hashOf is sha256 of the preimage bytes", async () => {
    expect(await hashOf(`0x${"00".repeat(32)}`)).toBe("0x66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925");
  });
});

describe("the CoinGecko wire", () => {
  test("simple/price in USD with its own timestamp, the demo key header, and a stale guard", async () => {
    let seen: { url: string; headers: Record<string, string> } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, headers: init.headers as Record<string, string> };
      return new Response(JSON.stringify({ solana: { usd: 142.37, last_updated_at: 1_700_000_000 }, bitcoin: { usd: 1.2e-7, last_updated_at: 1_700_000_001 } }));
    }) as unknown as typeof fetch;
    const tape = new CoinGeckoTape({ pairs: ["solana", "bitcoin"], apiKey: "k", plan: "demo", fetchImpl });
    const added = await tape.poll();
    expect(seen!.url).toBe("https://api.coingecko.com/api/v3/simple/price?ids=solana,bitcoin&vs_currencies=usd&include_last_updated_at=true&precision=full");
    expect(seen!.headers["x-cg-demo-api-key"]).toBe("k");
    expect(added.map((t) => [t.pair, fromE18(t.price), t.at])).toEqual([["solana", "142.37", 1_700_000_000_000], ["bitcoin", "0.00000012", 1_700_000_001_000]]);
    expect(await tape.poll()).toEqual([]);
    expect(isStale(tape.latest("solana"), 1_700_000_031_000, 30_000)).toBe(true);
    expect(isStale(tape.latest("solana"), 1_700_000_029_000, 30_000)).toBe(false);
  });
});
