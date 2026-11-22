import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// One pair for each thing the door can say about a pair, at one flat price, so the door and a test
// are asked about exactly the same world. It only ever reads: a paper orb's trades don't reach it.
const pair = (name, more = {}) => ({ assets: [`x:${name}`, "x:USDC"], display: `${name}/USDC`, kind: "spot", base: "paper:eth", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", min_qty: "0.001", lot_step: "0.001", tick_size: "0.01", ...more });
const PAIRS = [pair("OPEN"), pair("GONE", { expiry: 1000 }), pair("DEAR", { min_notional: "1000000" }), pair("HUGE", { min_qty: "1000" }), pair("PERP", { kind: "perp" }), pair("OPTN", { kind: "option", expiry: 4102444800000, strike: "100", right: "call" }), pair("COIN", { qty_asset: "paper:other" })];
const PRICE = 100;
// USDC is the dollar: a pair of the quote asset against fiat:usd quotes 1, not the coin's USD price.
const USD = 250; // What a coin is worth against the dollar, apart from what it trades at in USDC.
const at = (assets) => (assets.includes("fiat:usd") ? (assets.includes("paper:usdc") || assets.includes("x:USDC") ? 1 : USD) : PRICE);
export default thread(venue({
  statement: () => ({ as_of: Date.now(), balances: [] }),
  serves: {
    instruments: () => PAIRS,
    quote: ({ assets }) => ({ bid: String(at(assets)), ask: String(at(assets)), as_of: Date.now() }),
    bars({ assets, interval, from, to }) {
      const ms = { "1s": 1_000, "1m": 60_000 }[interval] ?? 60_000;
      const bars = [];
      for (let t = Math.ceil(from / ms) * ms; t < to; t += ms) bars.push([t, at(assets), at(assets), at(assets), at(assets), 1_000_000]);
      return bars;
    },
    status: ({ action_id }) => ({ action_id, state: "not_found" }),
    trade: (a) => ({ action_id: a.action_id, state: "rejected", reason: "it only reads" }),
    cancel: (a) => ({ action_id: a.action_id, state: "rejected", reason: "it only reads" }),
  },
}));
