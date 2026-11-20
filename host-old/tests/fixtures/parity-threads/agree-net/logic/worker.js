import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// A test names its own assets `x:<name>`, and shows them without it.
const shown = (assets) => assets.map((a) => a.replace(/^x:/, "")).join("/");
// Bars only, the same for any time asked, so the paper venue and a test's engine price from the same
// thing: at a bar's open, plus slippage.
const price = (t) => 100 + (Math.floor(t / 1000) % 7);
const STEP = { "1s": 1000, "1m": 60_000 };
const one = (assets) => ({ assets, display: shown(assets), kind: "spot", base: "paper:eth", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", min_qty: "0.001", lot_step: "0.001", tick_size: "0.01"});
const LISTS = [["x:ETH", "x:USDC"], ["x:SOL", "x:USDC"], ["x:A", "x:USDC"], ["x:B", "x:USDC"]];
export default thread(venue({
  statement: () => ({ as_of: Date.now(), balances: [] }),
  serves: {
    instruments: () => LISTS.map(one),
    bars({ interval, from, to }) {
      const step = STEP[interval];
      if (!step) throw new Says(`no ${interval} bars`, { kind: "refused" });
      const bars = [];
      for (let t = Math.ceil(from / step) * step; t < to; t += step) {
        const o = price(t);
        const c = price(t + step);
        bars.push([t, o, Math.max(o, c), Math.min(o, c), c, 1_000_000]);
      }
      return bars;
    },
    status: ({ action_id }) => ({ action_id, state: "not_found" }),
    trade: (a) => ({ action_id: a.action_id, state: "rejected", reason: "it only reads" }),
    cancel: (a) => ({ action_id: a.action_id, state: "rejected", reason: "it only reads" }),
  },
}));
