// What real threads would do: turn a venue's own answer into the spec's shapes. Only the
// translation lives here. The inputs in captured.json are real responses.
import captured from "./captured.json";

const str = (n: number) => n.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 18 });
const ms = (iso: string) => new Date(iso).getTime();
const ETH = "native:eth";
const USD = "fiat:usd";
const USDC = "erc20:usdc";

// Binance and Kraken give a spot quote no time, so the thread stamps when it received it.
export const binanceSpotQuote = (receivedAt: number) => {
  const b = captured.binance_spot_book;
  return { bid: b.bidPrice, bid_size: b.bidQty, ask: b.askPrice, ask_size: b.askQty, as_of: receivedAt };
};
export const krakenQuote = (receivedAt: number) => {
  const k = captured.kraken_ticker;
  return { bid: k.b[0], bid_size: k.b[2], ask: k.a[0], ask_size: k.a[2], as_of: receivedAt };
};
export const binancePerpQuote = () => {
  const b = captured.binance_perp_book;
  return { bid: b.bidPrice, bid_size: b.bidQty, ask: b.askPrice, ask_size: b.askQty, as_of: b.time };
};
export const binancePerpMark = () => {
  const m = captured.binance_perp_mark;
  return { mark: m.markPrice, index: m.indexPrice, as_of: m.time };
};
export const binancePerpFunding = () => {
  const m = captured.binance_perp_mark;
  return { next: { rate: m.lastFundingRate, at: m.nextFundingTime, interval_ms: 8 * 3_600_000 }, past: [] };
};
export const binancePerpInstrument = () => {
  const i = captured.binance_perp_info;
  const filter = (type: string) => i.filters.find((f) => f.filterType === type)!;
  return {
    assets: [ETH, USDC], display: "ETH/USDC:USDC", kind: "perp", base: ETH, quote: USDC, quote_decimals: 6, settle: USDC, price_asset: USDC,
    qty_asset: "contract:ETH/USDC:USDC", qty_decimals: 18, contract_size: "1", contract_asset: ETH,
    lot_step: filter("LOT_SIZE").stepSize, min_qty: filter("LOT_SIZE").minQty, min_notional: filter("MIN_NOTIONAL").notional,
    tick_size: filter("PRICE_FILTER").tickSize,  };
};

// Deribit's inverse perp: a contract is one US dollar, and profit is paid in ETH.
export const deribitPerpInstrument = () => {
  const i = captured.deribit_perp_instrument;
  return {
    assets: [ETH, USD], display: "ETH/USD:ETH", kind: "perp", base: ETH, quote: USD, quote_decimals: 6, settle: ETH, price_asset: USD,
    qty_asset: "contract:ETH/USD:ETH", qty_decimals: 18, contract_size: str(i.contract_size), contract_asset: USD,
    lot_step: str(i.min_trade_amount), min_qty: str(i.min_trade_amount), tick_size: str(i.tick_size),  };
};
// It accrues all the time, so there is no next moment, only a rate over eight hours.
export const deribitPerpFunding = () => ({ next: { rate: str(captured.deribit_perp_ticker.funding_8h), at: null, interval_ms: 8 * 3_600_000 }, past: [] });

// Deribit's option: the strike is in dollars, and its price is in ETH.
export const deribitOptionInstrument = () => {
  const i = captured.deribit_option_instrument;
  const day = new Date(i.expiration_timestamp).toISOString().slice(2, 10).replaceAll("-", "");
  const display = `ETH/USD:ETH-${day}-${str(i.strike)}-${i.option_type === "call" ? "C" : "P"}`;
  return {
    assets: [`contract:${display}`], display, kind: "option", base: ETH, quote: USD, quote_decimals: 6, settle: ETH, price_asset: ETH,
    qty_asset: `contract:${display}`, qty_decimals: 18, contract_size: str(i.contract_size), contract_asset: ETH,
    expiry: i.expiration_timestamp, strike: str(i.strike), right: i.option_type,
    lot_step: str(i.min_trade_amount), min_qty: str(i.min_trade_amount), tick_size: str(i.tick_size),  };
};
export const deribitOptionQuote = () => {
  const t = captured.deribit_option_ticker;
  return { bid: str(t.best_bid_price), bid_size: str(t.best_bid_amount), ask: str(t.best_ask_price), ask_size: str(t.best_ask_amount), as_of: t.timestamp };
};

// A pool gives one number for a size: what selling that much ETH would pay per ETH.
export const uniswapSell = (fee: 500 | 3000, eth: 1 | 1000 | 20000, at: number) => {
  const usdc = captured.uniswap_quotes[`${fee}:${eth}`];
  return { bid: (usdc / eth).toFixed(6), bid_size: null, ask: null, ask_size: null, as_of: at, size: String(eth) };
};

export const coinbaseDepth = () => {
  const b = captured.coinbase_book;
  const side = (rows: (string | number)[][]) => rows.map((r) => [String(r[0]), String(r[1])]);
  return { bids: side(b.bids), asks: side(b.asks), as_of: ms(b.time) };
};

export const polymarketYes = (at: number) => {
  const m = captured.polymarket_market;
  return {
    quote: { bid: str(m.bestBid), bid_size: null, ask: str(m.bestAsk), ask_size: null, as_of: at },
    instrument: {
      assets: [`outcome:${m.id}:yes`, USDC], display: `MARKET-${m.id}-YES/USDC`, kind: "outcome", base: `outcome:${m.id}:yes`, quote: USDC, quote_decimals: 6, settle: USDC, price_asset: USDC,
      qty_asset: `outcome:${m.id}:yes`, qty_decimals: 18, contract_size: "1", contract_asset: `outcome:${m.id}:yes`, expiry: ms(m.endDate),
      lot_step: "0.01", min_qty: str(m.orderMinSize), tick_size: str(m.orderPriceMinTickSize),    },
  };
};

// A stock: closed comes from the venue's own trading hours, and the last price answers for both sides.
export const yahooStock = (now: number) => {
  const y = captured.yahoo_goog;
  const { start, end } = y.currentTradingPeriod.regular;
  const open = now >= start * 1000 && now < end * 1000;
  const price = str(y.regularMarketPrice);
  return { bid: price, bid_size: null, ask: price, ask_size: null, as_of: y.regularMarketTime * 1000, ...(open ? {} : { closed: true }) };
};
export const YAHOO_OPEN = captured.yahoo_goog.currentTradingPeriod.regular.start * 1000 + 1000;

export const hnItems = () => ({
  items: captured.hn_items.map((h) => ({ time: h.created_at_i * 1000, visible_at: h.created_at_i * 1000, body: { title: h.title } })),
});
export const USD_ASSET = USD;
