// Part 1B (9.4a): all 7 spot order types — request builders, OCO reports, manifest. Offline.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createClockBackoff, orderRequest, reportFromOco } from "../../../threads/binance-testnet/logic/binance.js";
import { Report } from "../../src/trading/trading";

const QTY = { amount: "5000000", asset: "binance:ETH", decimals: 8 };
const BASE = { action_id: "act_1", assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY };
const SYMBOL = "ETHUSDT";

describe("orderRequest", () => {
  test("market by quantity", () => {
    expect(orderRequest({ ...BASE, type: "market" }, SYMBOL)).toEqual({
      method: "POST", path: "/api/v3/order",
      params: { symbol: SYMBOL, side: "BUY", type: "MARKET", quantity: "0.05", newClientOrderId: "act_1", newOrderRespType: "FULL" },
    });
  });
  test("market by quote qty (buy)", () => {
    const a = { ...BASE, type: "market", qty: undefined, quote_qty: { amount: "100000000", asset: "binance:USDT", decimals: 8 } };
    expect(orderRequest(a, SYMBOL).params).toMatchObject({ type: "MARKET", quoteOrderQty: "1" });
    expect(orderRequest(a, SYMBOL).params.quantity).toBeUndefined();
  });
  test("limit, default gtc", () => {
    expect(orderRequest({ ...BASE, type: "limit", price: "2000" }, SYMBOL)).toEqual({
      method: "POST", path: "/api/v3/order",
      params: { symbol: SYMBOL, side: "BUY", type: "LIMIT", price: "2000", quantity: "0.05", timeInForce: "GTC", newClientOrderId: "act_1", newOrderRespType: "FULL" },
    });
  });
  test("limit post_only is LIMIT_MAKER with no timeInForce", () => {
    const r = orderRequest({ ...BASE, type: "limit", price: "2000", post_only: true, time_in_force: "ioc" }, SYMBOL);
    expect(r.params).toMatchObject({ type: "LIMIT_MAKER", price: "2000", quantity: "0.05", newClientOrderId: "act_1" });
    expect(r.params.timeInForce).toBeUndefined();
  });
  test("limit with ioc upper-cased", () => {
    expect(orderRequest({ ...BASE, type: "limit", price: "2000", time_in_force: "ioc" }, SYMBOL).params.timeInForce).toBe("IOC");
  });
  test("stop_loss", () => {
    expect(orderRequest({ ...BASE, side: "sell", type: "stop_loss", trigger_price: "1900" }, SYMBOL)).toEqual({
      method: "POST", path: "/api/v3/order",
      params: { symbol: SYMBOL, side: "SELL", type: "STOP_LOSS", stopPrice: "1900", quantity: "0.05", newClientOrderId: "act_1", newOrderRespType: "FULL" },
    });
  });
  test("stop_loss_limit", () => {
    expect(orderRequest({ ...BASE, side: "sell", type: "stop_loss_limit", trigger_price: "1900", price: "1850" }, SYMBOL).params)
      .toMatchObject({ type: "STOP_LOSS_LIMIT", stopPrice: "1900", price: "1850", timeInForce: "GTC", quantity: "0.05", newClientOrderId: "act_1", newOrderRespType: "FULL" });
  });
  test("take_profit", () => {
    expect(orderRequest({ ...BASE, side: "sell", type: "take_profit", trigger_price: "2200" }, SYMBOL).params)
      .toMatchObject({ type: "TAKE_PROFIT", stopPrice: "2200", quantity: "0.05", newClientOrderId: "act_1", newOrderRespType: "FULL" });
  });
  test("take_profit_limit", () => {
    expect(orderRequest({ ...BASE, side: "sell", type: "take_profit_limit", trigger_price: "2200", price: "2150", time_in_force: "gtc" }, SYMBOL).params)
      .toMatchObject({ type: "TAKE_PROFIT_LIMIT", stopPrice: "2200", price: "2150", timeInForce: "GTC", quantity: "0.05", newClientOrderId: "act_1", newOrderRespType: "FULL" });
  });
  test("oco without limit prices", () => {
    const a = { ...BASE, side: "sell", type: "oco", stop_loss: { trigger_price: "1900" }, take_profit: { trigger_price: "2200" } };
    expect(orderRequest(a, SYMBOL)).toEqual({
      method: "POST", path: "/api/v3/orderList/oco",
      params: {
        symbol: SYMBOL, side: "SELL", quantity: "0.05", listClientOrderId: "act_1", newOrderRespType: "FULL",
        aboveType: "LIMIT_MAKER", abovePrice: "2200",
        belowType: "STOP_LOSS", belowStopPrice: "1900",
      },
    });
  });
  test("oco with limit prices", () => {
    const a = { ...BASE, side: "sell", type: "oco", stop_loss: { trigger_price: "1900", price: "1850" }, take_profit: { trigger_price: "2200", price: "2150" } };
    expect(orderRequest(a, SYMBOL).params).toMatchObject({
      aboveType: "TAKE_PROFIT_LIMIT", aboveStopPrice: "2200", abovePrice: "2150", aboveTimeInForce: "GTC",
      belowType: "STOP_LOSS_LIMIT", belowStopPrice: "1900", belowPrice: "1850", belowTimeInForce: "GTC",
    });
  });
  test("oco with only one limit price", () => {
    const a = { ...BASE, side: "sell", type: "oco", stop_loss: { trigger_price: "1900" }, take_profit: { trigger_price: "2200", price: "2150" } };
    expect(orderRequest(a, SYMBOL).params).toMatchObject({ aboveType: "TAKE_PROFIT_LIMIT", belowType: "STOP_LOSS" });
  });
});

describe("reportFromOco", () => {
  const leg = (status: string, executedQty = "0.00000000") => ({ symbol: SYMBOL, baseAsset: "ETH", quoteAsset: "USDT", orderId: 1, executedQty, status, side: "SELL", transactTime: 1794025474296, updateTime: 1794025474296 });
  const TRADE = { qty: "0.05000000", quoteQty: "112.25800000", price: "2245.16000000", commission: "0.00000000", commissionAsset: "ETH" };
  const LIST = (listOrderStatus: string) => ({ listOrderStatus, listClientOrderId: "act_1", updateTime: 1794025474999 });

  test("resting, nothing filled", () => {
    const r = reportFromOco("act_1", LIST("EXECUTING"), [leg("NEW"), leg("NEW")], [], QTY);
    expect(Report.parse(r)).toMatchObject({ action_id: "act_1", state: "resting", filled: { amount: "0", asset: "binance:ETH", decimals: 8 }, simulated: true });
    expect(r.price).toBeUndefined();
    expect(r.moved).toBeUndefined();
  });
  test("one leg filled, the other cancelled", () => {
    const r = Report.parse(reportFromOco("act_1", LIST("ALL_DONE"), [leg("FILLED", "0.05000000"), leg("CANCELED")], [TRADE], QTY));
    expect(r).toMatchObject({ action_id: "act_1", state: "filled", filled: QTY, price: "2245.16", simulated: true });
    expect(r.moved).toEqual([{ amount: "-5000000", asset: "binance:ETH", decimals: 8 }, { amount: "11225800000", asset: "binance:USDT", decimals: 8 }]);
  });
  test("a fee on the filled leg comes out, exactly", () => {
    const r = reportFromOco("act_1", LIST("ALL_DONE"), [leg("FILLED", "0.05000000"), leg("CANCELED")], [{ ...TRADE, commission: "0.00005000" }], QTY);
    expect(r.fee).toEqual({ amount: "5000", asset: "binance:ETH", decimals: 8 });
    expect(r.moved![0]).toEqual({ amount: "-5005000", asset: "binance:ETH", decimals: 8 });
  });
  test("partial fill across legs sums exactly, in the qty's decimals", () => {
    const r = reportFromOco("act_1", LIST("EXECUTING"), [leg("PARTIALLY_FILLED", "0.02000000"), leg("NEW", "0.00000000")],
      [{ ...TRADE, qty: "0.02000000", quoteQty: "40.00000000" }], { amount: "50000000000000000", asset: "binance:ETH", decimals: 18 });
    expect(r.state).toBe("resting");
    expect(r.filled).toEqual({ amount: "20000000000000000", asset: "binance:ETH", decimals: 18 });
    expect(r.price).toBe("2000");
  });
  test("all done with nothing executed is cancelled", () => {
    expect(reportFromOco("act_1", LIST("ALL_DONE"), [leg("CANCELED"), leg("CANCELED")], [], QTY).state).toBe("cancelled");
  });
  test("all done with partial execution is cancelled (not resting)", () => {
    const list = { listOrderStatus: "ALL_DONE", updateTime: 1_700_000_006_000 };
    const legs = [
      { orderId: 1, side: "SELL", status: "CANCELED", executedQty: "0.50000000", baseAsset: "ETH", quoteAsset: "USDT", updateTime: 1_700_000_006_000 },
      { orderId: 2, side: "SELL", status: "CANCELED", executedQty: "0.00000000", baseAsset: "ETH", quoteAsset: "USDT", updateTime: 1_700_000_006_000 },
    ];
    const trades = [
      { qty: "0.50000000", quoteQty: "1000.00000000", commission: "0", commissionAsset: "USDT" },
    ];
    const r = reportFromOco("act_oco_partial_cancel", list, legs, trades, QTY) as any;
    expect(r.state).toBe("cancelled");
    expect(r.filled.amount).toBe("50000000");
    expect(r.price).toBe("2000");
  });

  test("a rejected list is rejected", () => {
    expect(reportFromOco("act_1", LIST("REJECTED"), [leg("REJECTED"), leg("REJECTED")], [], QTY).state).toBe("rejected");
  });
});

describe("binance-testnet manifest", () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../../../threads/binance-testnet/agx.json"), "utf8"));
  test("declares all 7 spot order types and no brackets", () => {
    expect(manifest.capabilities.trade.spot.order_types).toEqual(["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit", "oco"]);
    expect(manifest.capabilities.trade.spot.brackets).toBeUndefined();
  });
});

// proves: threads/errors.11
describe("binance-testnet onClock backoff (errors rule 11)", () => {
  test("backs off from clock tick at: venue retry_after_ms (cap 5m), else 1s doubling to 60s, resets on ok, independent per key", () => {
    const b = createClockBackoff();
    expect(b.ready("statement", 10_000)).toBe(true);

    // No retry_after_ms: 1s, then 2s, timed from tick `at`.
    b.fail("statement", 10_000, { kind: "rate_limited" });
    expect(b.ready("statement", 10_999)).toBe(false);
    expect(b.ready("statement", 11_000)).toBe(true);
    // Independent key is unaffected.
    expect(b.ready("quote:BTCUSDT", 10_500)).toBe(true);

    b.fail("statement", 11_000, { kind: "unreachable" });
    expect(b.ready("statement", 12_999)).toBe(false);
    expect(b.ready("statement", 13_000)).toBe(true);

    // Venue retry_after_ms respected, capped at 5 minutes (300_000 ms).
    b.fail("statement", 13_000, { kind: "rate_limited", retry_after_ms: 900_000 });
    expect(b.ready("statement", 312_999)).toBe(false);
    expect(b.ready("statement", 313_000)).toBe(true);

    // Success resets the wait back to 1s on the next failure.
    b.ok("statement");
    b.fail("statement", 400_000, { kind: "rate_limited" });
    expect(b.ready("statement", 400_999)).toBe(false);
    expect(b.ready("statement", 401_000)).toBe(true);
  });
});
