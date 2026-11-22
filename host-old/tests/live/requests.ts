// Pure request builders and read-outs for the 9.6a live harness. No network calls, no side effects.
//
// The spot orders are built by the thread's own `orderRequest`, so the harness sends exactly what
// `threads/binance-testnet` sends, and the far prices are the ones `agx test --orders` uses
// (host-old/src/agx/test.ts `far`). Unit-tested in tests/testnet-96a.test.ts.

import { orderRequest } from "../../../threads/binance-testnet/logic/binance.js";

export type VenueRequest = { method: string; path: string; params: Record<string, string> };

/** A price `mult` times the reference, snapped to the tick, as `agx test` places a resting order. */
export function farPrice(ref: number, tickSize: string, mult: number): string {
  const places = (tickSize.split(".")[1] ?? "").replace(/0+$/, "").length;
  const tick = Number(tickSize) || 0;
  const snapped = tick > 0 ? Math.max(tick, Math.round((ref * mult) / tick) * tick) : ref * mult;
  return snapped.toFixed(places);
}

/** A sell stop's trigger just below the bid, snapped down to the tick: valid, and it fires on a small dip. */
export function stopBelowBid(bid: number, tickSize: string, bps = 5): string {
  const places = (tickSize.split(".")[1] ?? "").replace(/0+$/, "").length;
  const tick = Number(tickSize) || 0;
  const raw = bid * (1 - bps / 10_000);
  const snapped = tick > 0 ? Math.floor(raw / tick) * tick : raw;
  return snapped.toFixed(places);
}

type Qty = { amount: string; asset: string; decimals: number };

/**
 * 9.4a Spike 1: the seven spot order types. A market buy first, so the six sells after it have
 * something to rest against; each resting sell sits where `agx test` puts it (take-profit and
 * limit above the ask, stop-loss below, OCO with its take-profit above and its stop below).
 */
export function spikeOrders(symbol: string, ask: number, tickSize: string, qty: Qty, id: (name: string) => string): Array<[string, VenueRequest]> {
  const far = (m: number) => farPrice(ask, tickSize, m);
  const sell = { side: "sell", qty };
  const specs: Array<[string, Record<string, unknown>]> = [
    ["market", { type: "market", side: "buy", qty }],
    ["limit", { ...sell, type: "limit", price: far(1.2) }],
    ["stop_loss", { ...sell, type: "stop_loss", trigger_price: far(0.8) }],
    ["stop_loss_limit", { ...sell, type: "stop_loss_limit", trigger_price: far(0.8), price: far(0.79) }],
    ["take_profit", { ...sell, type: "take_profit", trigger_price: far(1.2) }],
    ["take_profit_limit", { ...sell, type: "take_profit_limit", trigger_price: far(1.2), price: far(1.19) }],
    ["oco", { ...sell, type: "oco", take_profit: { trigger_price: far(1.2) }, stop_loss: { trigger_price: far(0.8) } }],
  ];
  return specs.map(([name, spec]) => [name, orderRequest({ ...spec, action_id: id(name) }, symbol) as VenueRequest]);
}

/** A sell stop-loss at `trigger`, as the thread sends one (Spike 2's old and new stop). */
export function sellStop(symbol: string, trigger: string, qty: Qty, actionId: string): VenueRequest {
  return orderRequest({ type: "stop_loss", side: "sell", qty, trigger_price: trigger, action_id: actionId }, symbol) as VenueRequest;
}

/** The cancel for what a placement answered: an order list by `orderListId`, an order by `orderId`. */
export function cancelFor(symbol: string, placed: VenueRequest, answer: { orderId?: number; orderListId?: number } | null): VenueRequest | null {
  if (placed.path === "/api/v3/orderList/oco") {
    return answer?.orderListId !== undefined && answer.orderListId !== -1
      ? { method: "DELETE", path: "/api/v3/orderList", params: { symbol, orderListId: String(answer.orderListId) } }
      : null;
  }
  return answer?.orderId !== undefined ? { method: "DELETE", path: "/api/v3/order", params: { symbol, orderId: String(answer.orderId) } } : null;
}

/**
 * Spike 2: moving a stop is cancel-then-place, and between the two nothing protects the position.
 * The uncovered window runs from sending the cancel to the new stop's ack.
 */
export function cancelStopGap(t: { cancelSentAt: number; cancelAckAt: number; stopAckAt: number }): { cancelMs: number; placeMs: number; uncoveredMs: number } {
  return { cancelMs: t.cancelAckAt - t.cancelSentAt, placeMs: t.stopAckAt - t.cancelAckAt, uncoveredMs: t.stopAckAt - t.cancelSentAt };
}

/**
 * Row 4: one poll of `GET /bus` `room_counts`. Every room whose count rose since the last poll
 * gets an arrival stamped `at`; a rise of more than one in a poll is counted as coalesced, so a
 * gap shorter than the poll is never invented.
 */
export function roomArrivals(
  prev: Record<string, number>,
  next: Record<string, number>,
  at: number,
  stamps: Map<string, number[]>,
  coalesced: Map<string, number>,
): void {
  for (const [room, count] of Object.entries(next)) {
    const rose = count - (prev[room] ?? count);
    if (rose <= 0) continue;
    stamps.set(room, [...(stamps.get(room) ?? []), at]);
    if (rose > 1) coalesced.set(room, (coalesced.get(room) ?? 0) + rose - 1);
  }
}

/** Row 6: the host's own `gate-shut` log lines, which say how long the gate stayed shut. */
export function gateShuts(logLines: readonly string[]): Array<{ thread: string; waitMs: number }> {
  const out: Array<{ thread: string; waitMs: number }> = [];
  for (const l of logLines) {
    try {
      const e = JSON.parse(l);
      if (e.event === "gate-shut" && typeof e.wait_ms === "number") out.push({ thread: String(e.thread), waitMs: e.wait_ms });
    } catch {}
  }
  return out;
}

/** Row 7: the first spot symbol the venue says is not trading, as the `[base, quote]` pair to try. */
export function closedMarket(symbols: ReadonlyArray<{ symbol: string; status: string; baseAsset: string; quoteAsset: string; isSpotTradingAllowed?: boolean }>):
  { symbol: string; status: string; assets: [string, string] } | null {
  const s = symbols.find((x) => x.status !== "TRADING" && x.isSpotTradingAllowed !== false);
  return s ? { symbol: s.symbol, status: s.status, assets: [`binance:${s.baseAsset}`, `binance:${s.quoteAsset}`] } : null;
}
