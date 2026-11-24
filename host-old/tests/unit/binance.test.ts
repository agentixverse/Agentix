// What Binance's answers mean, against replies recorded from the real testnet (2026-11-07). Offline,
// so nothing here depends on Binance being up. Live: tests/live/binance-testnet.ts, and `agx test`.
import { describe, expect, test } from "bun:test";
import { barsFrom, changedTradeSymbols, clockTickAt, decimalOf, instrumentOf, reportFrom, statementFrom, units, whyFrom } from "../../../threads/binance-testnet/logic/binance.js";
import { Instrument } from "../../src/threads/market";
import { Statement } from "../../src/sandbox/sandboxes";
import { Report } from "../../src/trading/trading";

const ETHUSDT = {
  symbol: "ETHUSDT", status: "TRADING", baseAsset: "ETH", quoteAsset: "USDT", isSpotTradingAllowed: true,
  filters: [
    { filterType: "PRICE_FILTER", minPrice: "0.01000000", maxPrice: "1000000.00000000", tickSize: "0.01000000" },
    { filterType: "LOT_SIZE", minQty: "0.00010000", maxQty: "9000.00000000", stepSize: "0.00010000" },
    { filterType: "NOTIONAL", minNotional: "5.00000000", applyMinToMarket: true, maxNotional: "9000000.00000000", applyMaxToMarket: false, avgPriceMins: 5 },
  ],
};
// Binance's symbol back to its list, as the thread reads it from the exchange.
const LIST = (symbol: string) => (symbol === "ETHUSDT" ? ["binance:ETH", "binance:USDT"] : [`binance:${symbol}`]);
const QTY = { amount: "5000000", asset: "binance:ETH", decimals: 8 };

describe("instruments", () => {
  test("a recorded pair is in the spec's shape, with its rules", () => {
    const i = Instrument.parse(instrumentOf(ETHUSDT));
    expect(i).toMatchObject({ assets: ["binance:ETH", "binance:USDT"], display: "ETH/USDT", kind: "spot", base: "binance:ETH", quote: "binance:USDT", lot_step: "0.0001", min_qty: "0.0001", tick_size: "0.01", min_notional: "5"});
  });
  test.each([
    ["a halted pair", { ...ETHUSDT, status: "BREAK" }],
    ["one not tradable as spot", { ...ETHUSDT, isSpotTradingAllowed: false }],
  ])("%s isn't offered", (_n, s) => expect(instrumentOf(s)).toBeNull());
});

describe("amounts never go through a float", () => {
  test.each([["0.05000000", 5000000n], ["1", 100000000n], ["0.00000001", 1n], ["123456789.12345678", 12345678912345678n]])("%s", (text, whole) => expect(units(text)).toBe(whole));
  test("back to text, on any decimals", () => {
    expect(decimalOf("5000000", 8)).toBe("0.05");
    expect(decimalOf("50000000000000000", 18)).toBe("0.05");
    expect(decimalOf("100000000", 8)).toBe("1");
  });
});

describe("bars", () => {
  const K = (t: number) => [t, "100.0", "101.0", "99.0", "100.5", "5.5", t + 59_999, "550", 9, "2", "200", "0"];
  test("only closed ones, in the window, in the spec's shape", () => {
    const now = 300_000;
    expect(barsFrom([K(0), K(60_000), K(240_000), K(300_000)], 60_000, 60_000, 400_000, now)).toEqual([[60_000, 100, 101, 99, 100.5, 5.5], [240_000, 100, 101, 99, 100.5, 5.5]]);
  });
});

describe("what its errors mean", () => {
  test.each([
    [429, 7, { code: -1003 }, { kind: "rate_limited", retry_after_ms: 7000 }],
    [418, 60, { code: -1003 }, { kind: "rate_limited", retry_after_ms: 60000 }],
    [429, 0, null, { kind: "rate_limited" }],
    [500, 0, null, { kind: "venue_down" }],
    [503, 0, null, { kind: "venue_down" }],
    [401, 0, { code: -2015 }, { kind: "unauthorized" }],
    [400, 0, { code: -1022, msg: "Signature for this request is not valid." }, { kind: "unauthorized" }], // seen on the testnet
    [400, 0, { code: -2014 }, { kind: "unauthorized" }],
    [400, 0, { code: -2010, msg: "Account has insufficient balance" }, null],
    [400, 0, { code: -1013, msg: "Filter failure: NOTIONAL" }, null],
    [400, 0, { code: -2013, msg: "Order does not exist." }, null],
    [400, 0, { code: -1021, msg: "Timestamp for this request is outside of the recvWindow." }, null],
  ])("%i, %i, %j", (status, retry, body, want) => expect(whyFrom(status, retry, body)).toEqual(want));
});

describe("a report", () => {
  const ORDER = { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 9, clientOrderId: "act_1", executedQty: "0.05000000", status: "FILLED", side: "BUY", updateTime: 1794025474296 };
  const TRADE = { qty: "0.05000000", quoteQty: "112.25800000", price: "2245.16000000", commission: "0.00000000", commissionAsset: "ETH" };

  test("a filled buy, as recorded: position and money, with no fee", () => {
    const r = Report.parse(reportFrom("act_1", ORDER, [TRADE], QTY));
    expect(r).toMatchObject({ action_id: "act_1", state: "filled", filled: QTY, price: "2245.16", simulated: true });
    expect(r.fee).toBeUndefined();
    expect(r.moved).toEqual([{ amount: "5000000", asset: "binance:ETH", decimals: 8 }, { amount: "-11225800000", asset: "binance:USDT", decimals: 8 }]);
  });
  test("a sell moves them the other way", () => {
    expect(reportFrom("act_1", { ...ORDER, side: "SELL" }, [TRADE], QTY).moved).toEqual([{ amount: "-5000000", asset: "binance:ETH", decimals: 8 }, { amount: "11225800000", asset: "binance:USDT", decimals: 8 }]);
  });
  test("a fee in the coin bought comes out of what arrived", () => {
    const r = reportFrom("act_1", ORDER, [{ ...TRADE, commission: "0.00005000" }], QTY);
    expect(r.fee).toEqual({ amount: "5000", asset: "binance:ETH", decimals: 8 });
    expect(r.moved[0]).toEqual({ amount: "4995000", asset: "binance:ETH", decimals: 8 });
  });
  test("a fee in a third coin moves that coin", () => {
    const r = reportFrom("act_1", ORDER, [{ ...TRADE, commission: "0.00100000", commissionAsset: "BNB" }], QTY);
    expect(r.moved).toContainEqual({ amount: "-100000", asset: "binance:BNB", decimals: 8 });
  });
  test("two trades add up, at the average they came to", () => {
    const r = reportFrom("act_1", ORDER, [{ ...TRADE, qty: "0.02000000", quoteQty: "40.00000000" }, { ...TRADE, qty: "0.03000000", quoteQty: "66.00000000" }], QTY);
    expect(r.price).toBe("2120");
    expect(r.moved[0]!.amount).toBe("5000000");
  });
  test("an amount asked in other decimals comes back in them", () => {
    expect(reportFrom("act_1", ORDER, [TRADE], { amount: "50000000000000000", asset: "binance:ETH", decimals: 18 }).filled).toEqual({ amount: "50000000000000000", asset: "binance:ETH", decimals: 18 });
  });
  test.each([
    ["NEW", "resting"], ["PARTIALLY_FILLED", "resting"], ["PENDING_NEW", "resting"], ["CANCELED", "cancelled"], ["EXPIRED", "cancelled"], ["EXPIRED_IN_MATCH", "cancelled"], ["REJECTED", "rejected"], ["FILLED", "filled"],
  ])("%s is %s", (status, state) => expect(reportFrom("act_1", { ...ORDER, status, executedQty: "0" }, [], QTY).state).toBe(state));
  test("nothing filled has no price and moved nothing", () => {
    const r = reportFrom("act_1", { ...ORDER, status: "NEW", executedQty: "0.00000000" }, [], QTY);
    expect(r.price).toBeUndefined();
    expect(r.moved).toBeUndefined();
  });
});

describe("a statement", () => {
  const ACCOUNT = { balances: [{ asset: "ETH", free: "1.00000000", locked: "0.50000000" }, { asset: "USDT", free: "10000.00000000", locked: "0.00000000" }, { asset: "DUST", free: "0.00000000", locked: "0.00000000" }], commissionRates: { taker: "0.00100000" } };
  test("what it holds, locked included, with no empty coins, and declares no positions", () => {
    const s = Statement.parse(statementFrom(ACCOUNT, [], 1000, LIST));
    expect(s.balances).toEqual([{ amount: "150000000", asset: "binance:ETH", decimals: 8 }, { amount: "1000000000000", asset: "binance:USDT", decimals: 8 }]);
    expect(s.positions).toBeUndefined();
    expect(s.as_of).toBe(1000);
    expect(s.fees?.taker_bps).toBeCloseTo(10);
  });
  test("what is still waiting", () => {
    const s = Statement.parse(statementFrom(ACCOUNT, [{ clientOrderId: "act_stop", symbol: "ETHUSDT", side: "SELL" }], 1000, LIST));
    expect(s.open_orders?.[0]?.client_id).toBe("act_stop");
  });
  test("myTrades become citable statement lines with net fees folded in", () => {
    const s = Statement.parse(
      statementFrom(ACCOUNT, [], 2000, LIST, [
        { symbol: "ETHUSDT", id: 55120, qty: "0.01000000", quoteQty: "20.00000000", commission: "0.00001000", commissionAsset: "ETH", time: 1900, isBuyer: true },
        { symbol: "ETHUSDT", id: 55121, qty: "0.01000000", quoteQty: "21.00000000", commission: "0.02100000", commissionAsset: "USDT", time: 1950, isBuyer: false },
      ]),
    );
    expect(s.lines).toEqual([
      {
        id: "t-ETHUSDT-55120",
        at: 1900,
        kind: "trade",
        moved: [
          { amount: "999000", asset: "binance:ETH", decimals: 8 },
          { amount: "-2000000000", asset: "binance:USDT", decimals: 8 },
        ],
      },
      {
        id: "t-ETHUSDT-55121",
        at: 1950,
        kind: "trade",
        moved: [
          { amount: "-1000000", asset: "binance:ETH", decimals: 8 },
          { amount: "2097900000", asset: "binance:USDT", decimals: 8 },
        ],
      },
    ]);
  });
  test("changedTradeSymbols picks only pairs where both base and quote changed", () => {
    const prev = new Map([["ETH", 100n], ["USDT", 500n], ["BTC", 10n]]);
    const next = new Map([["ETH", 101n], ["USDT", 480n], ["BTC", 10n]]);
    const info = [
      { symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT" },
      { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT" },
    ];
    expect(changedTradeSymbols(prev, next, info)).toEqual(["ETHUSDT"]);
    expect(changedTradeSymbols(null, next, info)).toEqual([]);
  });
  test("clockTickAt unwraps agentix:thread { time } delivery objects as well as bare numbers", () => {
    expect(clockTickAt({ time: 1700000005000 }, 999)).toBe(1700000005000);
    expect(clockTickAt(1700000001000, 999)).toBe(1700000001000);
    expect(clockTickAt(undefined, 999)).toBe(999);
    expect(clockTickAt({}, 999)).toBe(999);
  });
});

describe("why a reply failed, as the venue actually said it", () => {
  test("limits, an outage and a refused key each have their kind", () => {
    expect(whyFrom(429, 7, {})).toEqual({ kind: "rate_limited", retry_after_ms: 7000 });
    expect(whyFrom(418, 0, {})).toEqual({ kind: "rate_limited" });
    expect(whyFrom(503, 0, {})).toEqual({ kind: "venue_down" });
    expect(whyFrom(401, 0, {})).toEqual({ kind: "unauthorized" });
  });

  test("a bad signature is a 400 here, and still unauthorized", () => {
    expect(whyFrom(400, 0, { code: -1022 })).toEqual({ kind: "unauthorized" });
  });

  test("any other refusal is the order's fault, so it isn't named", () => {
    expect(whyFrom(400, 0, { code: -1013 })).toBeNull();
  });
});
