import { describe, expect, test } from "bun:test";
import { impliedTools } from "../../src/infrastructure/declared";
import { MODES } from "../../src/modes";
import { e18, firedAtQuote, firedInBar } from "../../src/threads/kit/fill.js";
// @ts-expect-error - fill.d.ts doesn't declare the new perp helpers yet; imported from fill.js directly.
import { perpFundingPayment, perpLiquidationPrice, perpRealizedPnl } from "../../src/threads/kit/fill.js";
// @ts-expect-error - paper-core.js is untyped kit JavaScript.
import { handle } from "../../src/threads/kit/paper-core.js";
import type { Manifest } from "../../src/threads/manifest";

const ASSETS = ["native:solana:sol", "spl:solana:usdc"];
const QUOTE_ASSET = "spl:solana:usdc";
const CONTRACT_ASSET = "contract:phoenix:SOL-USDC";
const PERP_MODE = {
  name: "perp::isolated",
  fills: { stopType: "stop_loss", openSide: "long", closeSide: "short", bidirectional: true },
  accrues: "funding",
};

function makePerpEnv(opts: {
  quote?: { bid: string; ask: string; as_of: number };
  mark?: { mark: string; index: string | null; as_of: number } | null;
  funding?: { next: { rate: string; at: number | null; interval_ms: number }; past: { rate: string; at: number }[] } | null;
  bars?: [number, number, number, number, number, number][];
} = {}) {
  let stored: Record<string, unknown> | null = null;
  let currentQuote = opts.quote ?? { bid: "100", ask: "100", as_of: Date.now() };
  let currentMark = opts.mark ?? null;
  let currentFunding = opts.funding ?? null;
  let currentBars = opts.bars ?? [];

  const env = {
    prices: {
      instrument: async () => ({
        kind: "perp",
        quote: QUOTE_ASSET,
        lot_step: "0.01",
        maintenance_rate_bps: 50,
      }),
      quote: async () => ({ ...currentQuote, as_of: Date.now() }),
      market: async () => ({ quotes: true, intervals: ["1m"], marks: true, funding: true }),
      bars: async () => currentBars,
      mark: async () => (currentMark ? { ...currentMark, as_of: Date.now() } : null),
      funding: async () => currentFunding,
    },
    account: {
      read: async () => ({ data: stored, version: 0 }),
      write: async (blob: unknown) => {
        stored = JSON.parse(JSON.stringify(blob));
        return true;
      },
    },
    PAPER: {
      thread: "phoenix",
      speaks: false,
      market: { quotes: true, intervals: ["1m"] },
      modes: { "perp::isolated": PERP_MODE },
    },
  };

  return {
    env,
    setQuote: (q: { bid: string; ask: string }) => { currentQuote = { ...q, as_of: Date.now() }; },
    setMark: (m: { mark: string; index?: string | null } | null) => {
      currentMark = m ? { mark: m.mark, index: m.index ?? null, as_of: Date.now() } : null;
    },
    setFunding: (f: typeof currentFunding) => { currentFunding = f; },
    setBars: (b: [number, number, number, number, number, number][]) => { currentBars = b; },
    blob: () => stored,
  };
}

describe("perp::isolated math & bidirectional triggers (fill.js)", () => {
  const words = PERP_MODE.fills;

  test("perpLiquidationPrice computes linear isolated long and short liquidation prices", () => {
    // Entry 100, 1 unit (6 dec), margin 10 USDC (10x), maintenance 50 bps (0.5%), deduction 0
    const longLiq = perpLiquidationPrice({
      isLong: true,
      entryPrice: e18("100"),
      units: 1_000_000n,
      decimals: 6,
      quoteDecimals: 6,
      margin: 10_000_000n,
      maintenanceRateBps: 50,
    });
    // (100 - 10) / 0.995 = 90.452261306532663316...
    expect(longLiq).toBe(90_452_261_306_532_663_316n);

    const shortLiq = perpLiquidationPrice({
      isLong: false,
      entryPrice: e18("100"),
      units: 1_000_000n,
      decimals: 6,
      quoteDecimals: 6,
      margin: 10_000_000n,
      maintenanceRateBps: 50,
    });
    // (100 + 10) / 1.005 = 109.452736318407960199...
    expect(shortLiq).toBe(109_452_736_318_407_960_199n);
  });

  test("perpRealizedPnl computes exact signed PnL for long and short", () => {
    expect(perpRealizedPnl({ isLong: true, entryPrice: e18("100"), exitPrice: e18("115"), units: 2_000_000n, decimals: 6, quoteDecimals: 6 })).toBe(30_000_000n);
    expect(perpRealizedPnl({ isLong: false, entryPrice: e18("100"), exitPrice: e18("85"), units: 2_000_000n, decimals: 6, quoteDecimals: 6 })).toBe(30_000_000n);
    expect(perpRealizedPnl({ isLong: false, entryPrice: e18("100"), exitPrice: e18("110"), units: 2_000_000n, decimals: 6, quoteDecimals: 6 })).toBe(-20_000_000n);
  });

  test("perpFundingPayment charges longs and pays shorts when rate > 0, and reverses when rate < 0", () => {
    const longPos = perpFundingPayment({ isLong: true, markPrice: e18("100"), units: 1_000_000n, decimals: 6, quoteDecimals: 6, rateE18: "0.0001" });
    const shortPos = perpFundingPayment({ isLong: false, markPrice: e18("100"), units: 1_000_000n, decimals: 6, quoteDecimals: 6, rateE18: "0.0001" });
    expect(longPos).toBe(-10_000n);
    expect(shortPos).toBe(10_000n);

    const longNeg = perpFundingPayment({ isLong: true, markPrice: e18("100"), units: 1_000_000n, decimals: 6, quoteDecimals: 6, rateE18: "-0.0001" });
    expect(longNeg).toBe(10_000n);
  });

  test("bidirectional stop_loss and take_profit fire on the right bar extremes and quote sides", () => {
    // Bar: [time, open=100, high=112, low=88, close=105, vol=1000]
    const bar = [1000, 100, 112, 88, 105, 1000];
    // Closing a long (side: short): stop_loss fires on low <= 90, take_profit fires on high >= 110
    expect(firedInBar({ order_type: "stop_loss", side: "short", trigger_price: "90" }, bar, 0, words)).toBe(e18("90"));
    expect(firedInBar({ order_type: "stop_loss", side: "short", trigger_price: "85" }, bar, 0, words)).toBeNull();
    expect(firedInBar({ order_type: "take_profit", side: "short", trigger_price: "110" }, bar, 0, words)).toBe(e18("110"));
    expect(firedInBar({ order_type: "take_profit", side: "short", trigger_price: "115" }, bar, 0, words)).toBeNull();

    // Closing a short (side: long): stop_loss fires on high >= 110, take_profit fires on low <= 90
    expect(firedInBar({ order_type: "stop_loss", side: "long", trigger_price: "110" }, bar, 0, words)).toBe(e18("110"));
    expect(firedInBar({ order_type: "stop_loss", side: "long", trigger_price: "115" }, bar, 0, words)).toBeNull();
    expect(firedInBar({ order_type: "take_profit", side: "long", trigger_price: "90" }, bar, 0, words)).toBe(e18("90"));
    expect(firedInBar({ order_type: "take_profit", side: "long", trigger_price: "85" }, bar, 0, words)).toBeNull();

    // Quote checks
    const quote = { bid: "111", ask: "112", as_of: Date.now() };
    expect(firedAtQuote({ order_type: "stop_loss", side: "long", trigger_price: "110" }, quote, 0, words)).toBe(e18("112"));
    expect(firedAtQuote({ order_type: "take_profit", side: "short", trigger_price: "110" }, quote, 0, words)).toBe(e18("111"));
  });
});

describe("perp::isolated paper venue rehearsal", () => {
  test("1. long open -> partial & full reduce_only close -> exact fee, PnL, and collateral accounting", async () => {
    const { env, setQuote } = makePerpEnv({ quote: { bid: "100", ask: "100", as_of: Date.now() } });
    await handle(env, "open_account", {
      starting: [{ amount: "1000000000", asset: QUOTE_ASSET, decimals: 6 }], // 1000 USDC
      costs: { fee_bps: 10, slippage_bps: 0 },
    });

    // Open 2 SOL long at 100 with 5x leverage -> notional = 200 USDC, margin = 40 USDC, open fee = 0.20 USDC (200_000)
    const open = await handle(env, "trade", {
      action_id: "open-long",
      "perp::isolated": {
        assets: ASSETS,
        side: "long",
        qty: { amount: "200", asset: CONTRACT_ASSET, decimals: 2 },
        type: "market",
        leverage: 5,
      },
    });
    expect(open.state).toBe("filled");
    expect(open.fee.amount).toBe("200000");

    // Partial close 1 SOL at 120 -> raw PnL = +20 USDC, close fee = 0.12 USDC (120_000), net = +19.88 USDC
    setQuote({ bid: "120", ask: "120" });
    const partial = await handle(env, "trade", {
      action_id: "close-half",
      "perp::isolated": {
        assets: ASSETS,
        side: "short",
        qty: { amount: "100", asset: CONTRACT_ASSET, decimals: 2 },
        type: "market",
        reduce_only: true,
      },
    });
    expect(partial.state).toBe("filled");
    expect(partial.pnl.amount).toBe("19880000");

    const midStmt = await handle(env, "statement", {});
    expect(midStmt.positions).toHaveLength(1);
    expect(midStmt.positions[0].side).toBe("long");
    expect(midStmt.positions[0].qty.amount).toBe("100");
    expect(midStmt.positions[0].margin.amount).toBe("20000000");

    // Close remaining 1 SOL at 110 -> raw PnL = +10 USDC, close fee = 0.11 USDC (110_000), net = +9.89 USDC
    setQuote({ bid: "110", ask: "110" });
    const full = await handle(env, "trade", {
      action_id: "close-rest",
      "perp::isolated": {
        assets: ASSETS,
        side: "short",
        qty: { amount: "100", asset: CONTRACT_ASSET, decimals: 2 },
        type: "market",
        reduce_only: true,
      },
    });
    expect(full.state).toBe("filled");
    expect(full.pnl.amount).toBe("9890000");

    const endStmt = await handle(env, "statement", {});
    expect(endStmt.positions).toEqual([]);
    // 1000 - 0.20 + 19.88 + 9.89 = 1029.57 USDC
    expect(endStmt.balances[0].amount).toBe("1029570000");
  });

  test("2. short open -> profitable close on price drop & losing close on price rise", async () => {
    const { env, setQuote } = makePerpEnv({ quote: { bid: "100", ask: "100", as_of: Date.now() } });
    await handle(env, "open_account", {
      starting: [{ amount: "1000000000", asset: QUOTE_ASSET, decimals: 6 }],
      costs: { fee_bps: 10, slippage_bps: 0 },
    });

    // Open 1 SOL short at 100 -> fee = 0.10 USDC
    const openWin = await handle(env, "trade", {
      action_id: "short-win-open",
      "perp::isolated": { assets: ASSETS, side: "short", qty: { amount: "100", asset: CONTRACT_ASSET, decimals: 2 }, type: "market", leverage: 5 },
    });
    expect(openWin.state).toBe("filled");

    // Price drops to 80 -> raw PnL = +20 USDC, close fee = 0.08 USDC -> net +19.92 USDC
    setQuote({ bid: "80", ask: "80" });
    const closeWin = await handle(env, "trade", {
      action_id: "short-win-close",
      "perp::isolated": { assets: ASSETS, side: "long", qty: { amount: "100", asset: CONTRACT_ASSET, decimals: 2 }, type: "market", reduce_only: true },
    });
    expect(closeWin.state).toBe("filled");
    expect(closeWin.pnl.amount).toBe("19920000");

    // Open 1 SOL short at 80, price rises to 90 -> raw PnL = -10 USDC, close fee = 0.09 USDC -> net -10.09 USDC
    await handle(env, "trade", {
      action_id: "short-lose-open",
      "perp::isolated": { assets: ASSETS, side: "short", qty: { amount: "100", asset: CONTRACT_ASSET, decimals: 2 }, type: "market", leverage: 5 },
    });
    setQuote({ bid: "90", ask: "90" });
    const closeLose = await handle(env, "trade", {
      action_id: "short-lose-close",
      "perp::isolated": { assets: ASSETS, side: "long", qty: { amount: "100", asset: CONTRACT_ASSET, decimals: 2 }, type: "market", reduce_only: true },
    });
    expect(closeLose.state).toBe("filled");
    expect(closeLose.pnl.amount).toBe("-10090000");
  });

  test("3. funding accrual across intervals posts funding line with right sign", async () => {
    const { env, setFunding, setMark, blob } = makePerpEnv({ quote: { bid: "100", ask: "100", as_of: Date.now() } });
    await handle(env, "open_account", {
      starting: [{ amount: "1000000000", asset: QUOTE_ASSET, decimals: 6 }],
      costs: { fee_bps: 0, slippage_bps: 0 },
    });

    await handle(env, "trade", {
      action_id: "long-fund",
      "perp::isolated": { assets: ASSETS, side: "long", qty: { amount: "100", asset: CONTRACT_ASSET, decimals: 2 }, type: "market", leverage: 5 },
    });

    // Simulate one elapsed funding interval without sleeping
    const stored = blob() as { perpPositions: Record<string, { lastFundingAt: number }> };
    const posKey = Object.keys(stored.perpPositions)[0]!;
    stored.perpPositions[posKey]!.lastFundingAt -= 3_600_000;

    setMark({ mark: "100" });
    const now = Date.now();
    // Positive funding rate (+0.001 = 0.1%): long pays 0.10 USDC (100_000)
    setFunding({
      next: { rate: "0.001", at: now + 3_600_000, interval_ms: 3_600_000 },
      past: [{ rate: "0.001", at: now - 1_000 }],
    });

    const stmt = await handle(env, "statement", {});
    const fundingLines = stmt.lines.filter((l: { kind: string }) => l.kind === "funding");
    expect(fundingLines).toHaveLength(1);
    expect(fundingLines[0].moved[0].amount).toBe("-100000");
  });

  test("4. mark price breaching isolated liquidation threshold wipes position, cancels resting orders, and posts liquidation line", async () => {
    const { env, setMark } = makePerpEnv({ quote: { bid: "100", ask: "100", as_of: Date.now() } });
    await handle(env, "open_account", {
      starting: [{ amount: "1000000000", asset: QUOTE_ASSET, decimals: 6 }],
      costs: { fee_bps: 0, slippage_bps: 0 },
    });

    // Open 1 SOL long at 100 with 10x leverage -> margin = 10 USDC, liq ~ 90.45
    await handle(env, "trade", {
      action_id: "long-liq",
      "perp::isolated": { assets: ASSETS, side: "long", qty: { amount: "100", asset: CONTRACT_ASSET, decimals: 2 }, type: "market", leverage: 10 },
    });

    // Place a resting take_profit order on the position
    const tp = await handle(env, "trade", {
      action_id: "tp-order",
      "perp::isolated": { assets: ASSETS, side: "short", qty: { amount: "100", asset: CONTRACT_ASSET, decimals: 2 }, type: "take_profit", trigger_price: "150", reduce_only: true },
    });
    expect(tp.state).toBe("resting");

    // Mark price crashes below liquidation price (~90.45)
    setMark({ mark: "89" });
    const stmt = await handle(env, "statement", {});
    expect(stmt.positions).toEqual([]);
    expect(stmt.open_orders).toEqual([]);
    const liqLines = stmt.lines.filter((l: { kind: string }) => l.kind === "liquidation");
    expect(liqLines).toHaveLength(1);
    expect(liqLines[0].moved[0].amount).toBe("-10000000");

    const tpStatus = await handle(env, "status", { action_id: "tp-order" });
    expect(tpStatus.state).toBe("cancelled");
  });

  test("5. impliedTools includes margin when trade['perp::isolated'] is declared", () => {
    const manifest = {
      name: "phoenix",
      version: "1.0.0",
      description: "Phoenix perps",
      network: true,
      hosts: [],
      capabilities: {
        instruments: { kinds: ["perp"] },
        market_data: { marks: true, funding: true },
        trade: { "perp::isolated": { order_types: ["market", "limit", "stop_loss"], sides: ["long", "short"], max_leverage: 20 } },
      },
    } as unknown as Manifest;
    const tools = impliedTools(manifest);
    expect(tools).toContain("margin");
    expect(tools).toContain("mark");
    expect(tools).toContain("funding");
    expect(MODES["perp::isolated"]?.impliedTools).toEqual(["margin"]);
  });
});
