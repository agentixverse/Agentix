// Live HTTP, end to end: three real Propstream thread instances talk to the real Arena server
// (deploy/propstream/server: Arena + Ed25519Auth + createHandler) over 127.0.0.1 with the global fetch.
// Nothing between them is mocked: every player request is signed by the thread's own seed-derived key and verified
// by the server's own Ed25519Auth.
//
// The doubles are only what no test can have for real here:
// - the price tape (MockPriceTape, ticks pushed by the test),
// - Fiber (MockFiberRpc, the server's own in-memory node). Each thread's FiberNode is an adapter onto that same
//   mock, so a buy-in a thread pays is the Arena's invoice marked paid, and a claim pays the thread's own invoice.
import { afterEach, describe, expect, test } from "bun:test";
import { Arena } from "../../../deploy/propstream/server/src/arena";
import { openDb } from "../../../deploy/propstream/server/src/db";
import { MockFiberRpc } from "../../../deploy/propstream/server/src/fiber-rpc";
import { createHandler, Ed25519Auth } from "../../../deploy/propstream/server/src/http";
import { MockPriceTape } from "../../../deploy/propstream/server/src/tape";
import { ckbToShannons, DEFAULT_CONFIG, e18, type RoundConfig } from "../../../deploy/propstream/server/src/types";
import { Report, Statement } from "../../../packages/spec/index";
import type { Channel, FiberNode } from "../src/fiber-adapter";
import { SEED_SECRET, type View } from "../src/types";
import { authKeyOf } from "../src/wallet";
import { createPropstream } from "../src/worker";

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
const SOL = ["coingecko:solana", "arena:vusd"];
const CONTRACT = "contract:coingecko:solana";
const CKB = 100_000_000n;

type World = Awaited<ReturnType<typeof world>>;
let live: World | null = null;
afterEach(async () => {
  await live?.server.stop(true);
  live = null;
});

async function world() {
  const clock = { t: 0 };
  const db = openDb(":memory:");
  const fiber = new MockFiberRpc(() => clock.t);
  const tape = new MockPriceTape();
  const arena = new Arena({ db, fiber, tape, config: CONFIG, now: () => clock.t });
  await arena.start();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: createHandler(arena, new Ed25519Auth(() => clock.t)) });
  const origin = `http://127.0.0.1:${server.port}`;
  const tick = (price: string) => {
    const t = { pair: "solana", price: e18(price), at: clock.t };
    tape.push(t);
    arena.onTick(t);
  };
  return { clock, db, fiber, arena, server, origin, tick };
}

/** A player's Fiber node, as fiber-wasm would be, on the Arena's in-memory Fiber network. */
function nodeOn(fiber: MockFiberRpc, pubkey: string, balance: bigint): FiberNode {
  const channels: Channel[] = [{ channel_id: `ch-${pubkey}`, local_balance: balance, ready: true }];
  return {
    importSnapshot() {},
    async start() {},
    async nodeInfo() {
      return { pubkey };
    },
    async newInvoice({ amount_shannons }) {
      const invoice = await fiber.issuePlayerInvoice(pubkey, amount_shannons);
      return { invoice, payment_hash: fiber.playerInvoices.get(invoice)!.payment_hash };
    },
    async sendPayment({ invoice }) {
      // The Arena's invoice, paid from this node's channel.
      const found = [...fiber.invoices].find(([, i]) => i.address === invoice);
      if (!found) return { payment_hash: "0x", status: "failed", error: "unknown invoice" };
      const [hash, inv] = found;
      if (channels[0]!.local_balance < inv.amount) return { payment_hash: hash, status: "failed", error: "insufficient balance" };
      fiber.payInvoice(hash);
      channels[0]!.local_balance -= inv.amount;
      return { payment_hash: hash, status: "success" };
    },
    async getPayment({ payment_hash }) {
      return { payment_hash, status: "success" };
    },
    async listChannels() {
      return channels.map((c) => ({ ...c }));
    },
    exportSnapshot: () => new Uint8Array(8),
    takeDirty: () => new Uint8Array(8), // bincode: an empty map
    async stop() {},
  };
}

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    get: async (k: string) => data.get(k) ?? null,
    put: async (k: string, v: string) => (data.set(k, String(v)), true),
    delete: async (k: string) => void data.delete(k),
    list: async (prefix = "") => [...data.keys()].filter((k) => k.startsWith(prefix)).sort(),
  };
}
function memorySecrets() {
  const data = new Map<string, string>();
  return { data, get: async (n: string) => data.get(n) ?? null, put: async (n: string, v: string) => void data.set(n, v) };
}

/** One thread instance (one isolate) for one player. A second call with the same env is that isolate after a resume. */
function player(w: World, name: string, balance: bigint, env?: ReturnType<typeof envFor>) {
  const e = env ?? envFor(w);
  const node = nodeOn(w.fiber, `02${name.repeat(64).slice(0, 64)}`, balance);
  const t = createPropstream({ fiber: () => node, now: () => w.clock.t }); // real global fetch
  const def = t.definition as any;
  return {
    env: e,
    node,
    pubkey: `02${name.repeat(64).slice(0, 64)}`,
    tool: (n: string): Promise<View> => def.tools[n]({}, e),
    serve: (n: string, input: unknown) => def.serves[n](input, e),
    on: (room: string) => def.on(room, [], e),
  };
}
const envFor = (w: World) => ({ secrets: memorySecrets(), store: memoryStore(), THREAD_ENV: { PROPSTREAM_ARENA_URL: w.origin, PROPSTREAM_BUDGET_CKB: "10" } });

const order = (side: "long" | "short") => ({
  assets: SOL,
  side,
  type: "market",
  leverage: 3,
  qty: { amount: "1000000000", asset: CONTRACT, decimals: 8 }, // 10 SOL
});

describe("Propstream over live HTTP against the real Arena", () => {
  test("three players: two join and trade, one is held by its funds; the winner claims on wake after a pause, once", async () => {
    const w = (live = await world());
    let price = "100";
    /** Moves time to `t` with a fresh tick there, as the tape poller would. */
    const at = (t: number) => {
      w.clock.t = t;
      w.tick(price);
    };

    // ── Cool-off: A and B join through signed requests and Fiber; C's channel can't hold the buy-in. ──
    const A = player(w, "a", 5n * CKB);
    const B = player(w, "b", 5n * CKB);
    const C = player(w, "c", ckbToShannons("0.1"));
    at(1_000);
    for (const p of [A, B]) {
      const v = await p.tool("join_round");
      expect(v).toMatchObject({ in_round: true, wallet_state: "ready", spent_ckb: "0.6", has_error: false, phase_state: "cool_off" });
    }
    const c = await C.tool("join_round");
    expect(c).toMatchObject({ wallet_state: "paused_insufficient_funds", is_insufficient_funds: true, in_round: false, spent_ckb: "0" });
    expect(await C.tool("toggle_auto_renew")).toMatchObject({ auto_renew: "On" });
    await C.on("clock.1m"); // auto-renew still can't spend what isn't there
    expect(w.fiber.invoices.size).toBe(2); // only A's and B's buy-in invoices ever existed

    // the server knows each player by the key its thread derived from its own seed
    const authOf = async (p: ReturnType<typeof player>) => (await authKeyOf(Buffer.from(p.env.secrets.data.get(SEED_SECRET)!, "hex"))).publicKeyHex;
    const aAuth = await authOf(A);
    const entries = w.db.query("SELECT player, node_pubkey FROM entries ORDER BY player").all() as { player: string; node_pubkey: string }[];
    expect(entries).toEqual(
      [
        { player: aAuth, node_pubkey: A.pubkey },
        { player: await authOf(B), node_pubkey: B.pubkey },
      ].sort((x, y) => (x.player < y.player ? -1 : 1)),
    );

    // ── Active: A long 3x, B short 3x; C's order is a rejected report, never sent. ──
    at(60_000);
    await w.arena.advance();
    at(61_000);
    const aOrder = await A.serve("trade", { action_id: "a1", "perp::isolated": order("long") });
    const bOrder = await B.serve("trade", { action_id: "b1", "perp::isolated": order("short") });
    expect(aOrder).toMatchObject({ action_id: "a1", state: "resting" });
    expect(bOrder).toMatchObject({ action_id: "b1", state: "resting" });
    expect(await C.serve("trade", { action_id: "c1", "perp::isolated": order("long") })).toEqual({ action_id: "c1", state: "rejected", reason: "not_in_active_round" });

    at(62_000); // the next fresh tick fills both
    const filled = await A.serve("status", { action_id: "a1" });
    expect(Report.safeParse(filled).success).toBe(true);
    expect(filled).toMatchObject({ action_id: "a1", state: "filled", price: "100", side: "long" });
    const statement = await A.serve("statement", {});
    expect(Statement.safeParse(statement).success).toBe(true);
    expect((statement as { positions?: { side: string }[] }).positions?.[0]).toMatchObject({ side: "long", leverage: 3 });

    // the price rises through the round
    price = "110";
    for (let t = 120_000; t <= 662_000; t += 60_000) at(Math.min(t, 662_000));
    at(662_000);
    const mid = await A.tool("arena_status");
    expect(mid).toMatchObject({ rank: "#1", is_qualified: true, trades: 1 });

    // ── Settle: A wins the whole pool, owed as claimable. ──
    await w.arena.advance();
    const pool = BUY_IN * 2n;
    expect(w.fiber.received.get(A.pubkey) ?? 0n).toBe(0n);

    // ── Pause → resume: A's isolate is gone; a new one with the same secrets and store wakes and claims. ──
    const A2 = player(w, "a", 5n * CKB, A.env);
    at(663_000);
    const woke = await A2.tool("arena_status");
    expect(await authOf(A2)).toBe(aAuth); // the same identity, from the same seed
    expect(woke).toMatchObject({
      has_last_result: true,
      last_outcome: "Won · claimed",
      last_outcome_state: "won",
      last_delta_ckb: "+0.6 CKB",
      last_placement: "#1",
      has_claimable: false,
      claimable_ckb: "0",
      has_error: false,
    });
    expect(w.fiber.received.get(A.pubkey)).toBe(pool);
    const claimsSent = w.fiber.sendCalls.length;

    at(664_000);
    expect(await A2.tool("arena_status")).toMatchObject({ last_outcome: "Won · claimed", claimable_ckb: "0" });
    await A2.on("clock.1m");
    expect(w.fiber.sendCalls.length).toBe(claimsSent); // nothing paid twice
    expect(w.fiber.received.get(A.pubkey)).toBe(pool);

    // ── B lost; nothing owed. ──
    const b = await B.tool("arena_status");
    expect(b).toMatchObject({ has_last_result: true, last_outcome: "Finished", last_outcome_state: "lost", last_delta_ckb: "-0.6 CKB", claimable_ckb: "0", has_claimable: false });
    expect(w.fiber.received.get(B.pubkey) ?? 0n).toBe(0n);

    // ── Multi-obligation claim: two simultaneous claimable obligations drain cleanly via next_claim_shannons without amount_mismatch deadlock. ──
    w.db
      .query("INSERT INTO obligations (id, round_id, player, kind, amount_shannons, status, updated_at) VALUES ('r1:extra1', 1, ?, 'late_credit', ?, 'claimable', ?)")
      .run(aAuth, String(BUY_IN), w.clock.t);
    w.db
      .query("INSERT INTO obligations (id, round_id, player, kind, amount_shannons, status, updated_at) VALUES ('r1:extra2', 1, ?, 'refund', ?, 'claimable', ?)")
      .run(aAuth, String(BUY_IN * 2n), w.clock.t);
    at(665_000);
    const multi = await A2.tool("arena_status");
    expect(multi).toMatchObject({ claimable_ckb: "0", has_claimable: false, has_error: false });
    expect(w.fiber.received.get(A.pubkey)).toBe(pool + BUY_IN * 3n);
  });

  test("the wire is real: with the server stopped, the same thread can't reach it and says so", async () => {
    const w = (live = await world());
    w.clock.t = 1_000;
    w.tick("100");
    const A = player(w, "a", 5n * CKB);
    expect(await A.tool("arena_status")).toMatchObject({ has_round: true, phase_state: "cool_off", has_error: false });
    await w.server.stop(true);
    const down = await A.tool("arena_status");
    expect(down).toMatchObject({ has_error: true, has_round: false });
    expect(down.error_message).toContain("isn't answering");
    const err = await A.serve("quote", { assets: SOL }).catch((e: unknown) => e);
    expect((err as { kind?: string }).kind).toBe("venue_down");
  });
});
