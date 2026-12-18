import { describe, expect, test } from "bun:test";
import { PerpEngine, splitPool } from "../src/perp-engine";
import { MockPriceTape } from "../src/tape";
import { ckbToShannons, DEFAULT_CONFIG, e18, fromE18, Rejected, type RoundConfig } from "../src/types";

// Fees and slippage off unless a test turns them on, so the sums read plainly.
const cfg = (over: Partial<RoundConfig> = {}): RoundConfig => ({ ...DEFAULT_CONFIG, fee_bps: 0, slippage_bps: 0, ...over });

function arena(over: Partial<RoundConfig> = {}) {
  let now = 1_000;
  const tape = new MockPriceTape();
  const engine = new PerpEngine(cfg(over), tape, () => now);
  const tick = (price: string, pair = "solana") => {
    now += 1_000;
    tape.push({ pair, price: e18(price), at: now });
    engine.onTick({ pair, price: e18(price), at: now });
  };
  const later = (ms: number) => (now += ms);
  for (const p of ["a", "b", "c", "d", "e"]) engine.addAccount(p);
  return { engine, tape, tick, later };
}

const equity = (engine: PerpEngine, p: string) => fromE18(engine.account(p).equity());

describe("orders fill at the next fresh tick, long and short", () => {
  test("a long gains as the price rises, and its close realises it", () => {
    const { engine, tick } = arena();
    tick("100");
    engine.place("a", { pair: "solana", side: "long", qty: e18("10"), leverage: 5 });
    expect(engine.account("a").position("solana")).toBeUndefined(); // queued, not filled on the stale price
    tick("100");
    expect(fromE18(engine.account("a").position("solana")!.entry)).toBe("100");
    tick("110");
    expect(equity(engine, "a")).toBe("10100");
    engine.place("a", { pair: "solana", side: "short", qty: e18("10"), reduce_only: true });
    tick("110");
    expect(engine.account("a").position("solana")).toBeUndefined();
    expect(fromE18(engine.account("a").realized)).toBe("100");
    expect(equity(engine, "a")).toBe("10100");
    expect(fromE18(engine.account("a").returnPct())).toBe("0.01");
    expect(engine.account("a").trades).toBe(2);
  });

  test("a short gains as the price falls", () => {
    const { engine, tick } = arena();
    tick("100");
    engine.place("b", { pair: "solana", side: "short", qty: e18("10"), leverage: 2 });
    tick("100");
    tick("90");
    expect(equity(engine, "b")).toBe("10100");
  });

  test("fees and slippage are charged on the fill", () => {
    const { engine, tick } = arena({ fee_bps: 10, slippage_bps: 10 });
    tick("100");
    engine.place("a", { pair: "solana", side: "long", qty: e18("10"), leverage: 10 });
    tick("100");
    const a = engine.account("a");
    expect(fromE18(a.position("solana")!.entry)).toBe("100.1"); // a long pays up
    expect(fromE18(a.fees)).toBe("1.001");
    // marked at 100: -1 of slippage and -1.001 of fee
    expect(equity(engine, "a")).toBe("9997.999");
  });

  test("an opposite open, too much leverage, or too little margin is rejected", () => {
    const { engine, tick } = arena();
    tick("100");
    expect(() => engine.place("a", { pair: "solana", side: "long", qty: e18("1"), leverage: 51 })).toThrow("leverage");
    expect(() => engine.place("a", { pair: "solana", side: "long", qty: e18("1000"), leverage: 1 })).toThrow("margin");
    engine.place("a", { pair: "solana", side: "long", qty: e18("1"), leverage: 1 });
    tick("100");
    expect(() => engine.place("a", { pair: "solana", side: "short", qty: e18("1"), leverage: 1 })).toThrow("reduce_only");
    expect(() => engine.place("a", { pair: "nope", side: "long", qty: e18("1"), leverage: 1 })).toThrow("pair");
  });
});

describe("liquidation, funding and triggers", () => {
  test("a 10x long is liquidated when the mark eats its margin down to maintenance", () => {
    const { engine, tick } = arena();
    tick("100");
    engine.place("a", { pair: "solana", side: "long", qty: e18("100"), leverage: 10 }); // margin 1000
    tick("100");
    tick("91"); // margin + uPnL = 100 > 91 × 100 × 0.005 = 45.5
    expect(engine.account("a").position("solana")).toBeDefined();
    tick("90"); // 0 ≤ 45: gone
    expect(engine.account("a").position("solana")).toBeUndefined();
    expect(engine.account("a").liquidations).toBe(1);
    expect(equity(engine, "a")).toBe("9000");
  });

  test("funding moves from longs to shorts out of isolated margin when the rate is positive", () => {
    const { engine, tick } = arena({ funding_rate: e18("0.0001") });
    tick("100");
    engine.place("a", { pair: "solana", side: "long", qty: e18("10"), leverage: 5 });
    engine.place("b", { pair: "solana", side: "short", qty: e18("10"), leverage: 5 });
    tick("100");
    engine.accrueFunding("solana");
    expect(fromE18(engine.account("a").funding)).toBe("0.1");
    expect(fromE18(engine.account("b").funding)).toBe("-0.1");
    expect(equity(engine, "a")).toBe("9999.9");
    expect(equity(engine, "b")).toBe("10000.1");
  });

  test("a long's stop_loss and a short's take_profit close at the tick that crosses them", () => {
    const { engine, tick } = arena();
    tick("100");
    engine.place("a", { pair: "solana", side: "long", qty: e18("10"), leverage: 2, stop_loss: e18("95") });
    engine.place("b", { pair: "solana", side: "short", qty: e18("10"), leverage: 2, take_profit: e18("96") });
    expect(() => engine.place("c", { pair: "solana", side: "long", qty: e18("1"), leverage: 2, stop_loss: e18("101") })).toThrow("stop_loss");
    tick("100");
    tick("97");
    expect(engine.account("a").position("solana")).toBeDefined();
    tick("94");
    expect(engine.account("a").position("solana")).toBeUndefined();
    expect(engine.account("b").position("solana")).toBeUndefined();
    expect(fromE18(engine.account("a").realized)).toBe("-60");
    expect(fromE18(engine.account("b").realized)).toBe("60");
  });

  test("a stale tape rejects new orders", () => {
    const { engine, tick, later } = arena({ max_stale_ms: 30_000 });
    tick("100");
    later(31_000);
    let caught: unknown;
    try {
      engine.place("a", { pair: "solana", side: "long", qty: e18("1"), leverage: 1 });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Rejected);
    expect((caught as Rejected).reason).toBe("stale_tape");
  });
});

describe("the leaderboard and the pool", () => {
  test("a 0-trade account can't win, even when every trader is red", () => {
    const { engine, tick } = arena();
    tick("100");
    engine.place("b", { pair: "solana", side: "long", qty: e18("10"), leverage: 2 });
    engine.place("c", { pair: "solana", side: "short", qty: e18("1"), leverage: 2 });
    tick("100");
    tick("101"); // b +10, c -1
    tick("99"); // b -10, c +1 ... then down again
    tick("100.5"); // b +5, c -0.5
    engine.place("b", { pair: "solana", side: "short", qty: e18("10"), reduce_only: true });
    tick("98"); // b closes at 98: -20
    const board = engine.leaderboard(["a", "b", "c"]);
    expect(board.find((r) => r.player === "a")!.qualified).toBe(false);
    const pool = ckbToShannons("200");
    const paid = splitPool(pool, board, 2);
    // c is at +2 (short 1 from 100 to 98); b is at -20. a (0 trades, 0%) is out.
    expect(paid.get("c")).toBe(pool);
    expect(paid.get("a") ?? 0n).toBe(0n);
    expect(paid.get("b") ?? 0n).toBe(0n);
  });

  test("winner takes all with 2–4 qualified; top 3 take 50/30/20 with 5+; ties split their slots evenly", () => {
    const row = (player: string, ret: string) => ({ player, return_pct: e18(ret), equity: 0n, trades: 1, qualified: true });
    const pool = ckbToShannons("500");
    expect([...splitPool(pool, [row("a", "0.1"), row("b", "0.2")], 2)]).toEqual([["b", pool]]);
    const five = [row("a", "0.3"), row("b", "0.3"), row("c", "0.1"), row("d", "0"), row("e", "-0.1")];
    const paid = splitPool(pool, five, 2);
    expect(paid.get("a")).toBe(ckbToShannons("200")); // (50% + 30%) ÷ 2
    expect(paid.get("b")).toBe(ckbToShannons("200"));
    expect(paid.get("c")).toBe(ckbToShannons("100"));
    expect(paid.get("d") ?? 0n).toBe(0n);
    // Every shannon is paid, even when the split doesn't divide: the odd one goes to the first of the tie.
    const odd = splitPool(101n, [row("a", "0.1"), row("b", "0.1")], 2);
    expect([odd.get("a"), odd.get("b")]).toEqual([51n, 50n]);
  });

  test("fewer qualified players than min_players can't win: nothing is split", () => {
    const row = (player: string, q: boolean) => ({ player, return_pct: 0n, equity: 0n, trades: q ? 1 : 0, qualified: q });
    expect(splitPool(100n, [row("a", true), row("b", false)], 2).size).toBe(0);
  });
});
