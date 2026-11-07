import { Says, assetsFrom, serve } from "agentix:mcp";
import { heard } from "agentix:broadcast";
// A test names its own assets `x:<name>`, and shows them without it.
const shown = (assets) => assets.map((a) => a.replace(/^x:/, "")).join("/");
const SAYS = {"name": "agree-net", "statement": true, "bars": true};
// Bars only, the same for any time asked, so the paper venue and a test's engine price from the same
// thing: at a bar's open, plus slippage.
const STEP = { "1s": 1000, "1m": 60_000 };
const price = (t) => 100 + (Math.floor(t / 1000) % 7);
export default serve({
  name: "agree-net",
  read(uri) {
    if (uri.startsWith("instruments://")) {
      const asked = assetsFrom(uri.slice("instruments://".length));
      const assets = asked.length ? asked : ["x:ETH", "x:USDC"];
      const one = { assets, display: shown(assets), kind: "spot", base: "paper:eth", quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", contract_size: "1", contract_asset: "paper:eth", min_qty: "0.001", lot_step: "0.001", tick_size: "0.01"};
      return uri === "instruments://" ? [one] : one;
    }
    if (uri.includes("/ohlc")) {
      const q = new URLSearchParams(uri.split("?")[1]);
      const step = STEP[q.get("interval")];
      const bars = [];
      for (let t = Math.ceil(Number(q.get("from")) / step) * step; t < Number(q.get("to")); t += step) {
        const o = price(t);
        const c = price(t + step);
        bars.push([t, o, Math.max(o, c), Math.min(o, c), c, 1_000_000]);
      }
      return { bars };
    }
    if (uri.startsWith("statement://")) return { as_of: Date.now(), balances: [] };
    throw new Says(`no ${uri}`);
  },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
