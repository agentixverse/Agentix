import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// A test names its own assets `x:<name>`, and shows them without it.
const shown = (assets) => assets.map((a) => a.replace(/^x:/, "")).join("/");
// One-second bars and a quote, at one flat price, so a block that reads a quote can only have heard it.
const one = (assets) => ({ assets, display: shown(assets), kind: "spot", base: "paper:eth", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", min_qty: "1", lot_step: "1", tick_size: "0.01"});
export default thread(venue({
  serves: {
    instruments: () => [one(["x:QUOTE", "x:USDC"]), one(["x:SILENT", "x:USDC"])],
    // SILENT has no market maker, so nothing is ever broadcast for it.
    quote: ({ assets }) => (assets[0] === "x:SILENT" ? { as_of: Date.now(), simulated: true } : { bid: "100", ask: "100", as_of: Date.now(), simulated: true }),
    bars({ from, to }) {
      const bars = [];
      for (let t = Math.ceil(from / 1000) * 1000; t < to; t += 1000) bars.push([t, 100, 100, 100, 100, 1_000_000]);
      return bars;
    },
    status: ({ action_id }) => ({ action_id, state: "not_found" }),
    trade: ({ action_id, spot: { qty } }) => ({ action_id, state: "filled", filled: qty, price: "100", at: Date.now(), simulated: true, moved: [qty, { amount: "-100000000", asset: "paper:usdc", decimals: 6 }] }),
    cancel: (a) => ({ action_id: a.action_id, state: "filled", at: Date.now(), simulated: true }),
  },
}));
