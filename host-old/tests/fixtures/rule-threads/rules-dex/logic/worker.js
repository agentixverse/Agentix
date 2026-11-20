import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// A venue with one pair for each rule the door checks before an entry. It answers quotes for its
// own pairs, and USD prices for paper assets, so it is also a paper sector's price source.
const pair = (name, more = {}) => ({ assets: [`x:${name}`, "x:USDC"], display: `${name}/USDC`, kind: "spot", base: "paper:eth", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", lot_step: "1", min_qty: "1", tick_size: "1", ...more });
const PAIRS = [pair("OPEN"), pair("SHUT"), pair("GONE", { expiry: 1000 }), pair("SOON", { expiry: 4102444800000 }), pair("BIG", { min_notional: "1000" }), pair("LOST")];
export default thread(venue({
  serves: {
    instruments: () => PAIRS,
    quote({ assets }) {
      if (assets[0] === "x:LOST") // One list's read fails; the venue isn't said to be down for the orb.
      throw new Says("the venue is down", { kind: "refused" });
      const closed = assets[0] === "x:SHUT";
      return { bid: "100", ask: "100", as_of: Date.now() - (closed ? 86_400_000 : 0), ...(closed ? { closed: true } : {}) };
    },
    trade: ({ action_id, spot: { qty } }) => ({ action_id, state: "filled", filled: qty, price: "100", at: Date.now(), simulated: true, moved: [{ amount: qty.amount, asset: qty.asset, decimals: qty.decimals }] }),
    cancel: (a) => ({ action_id: a.action_id, state: "filled", at: Date.now(), simulated: true }),
    status: ({ action_id }) => ({ action_id, state: "not_found" }),
  },
}));
