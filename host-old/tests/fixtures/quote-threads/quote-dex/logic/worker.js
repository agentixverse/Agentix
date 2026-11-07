import { Says, assetsFrom, serve } from "agentix:mcp";
import { heard } from "agentix:broadcast";
// A test names its own assets `x:<name>`, and shows them without it.
const shown = (assets) => assets.map((a) => a.replace(/^x:/, "")).join("/");
const SAYS = { name: "quote-dex", bars: true, quotes: true };
// One-second bars and a quote, at one flat price, so a block that reads a quote can only have heard it.
export default serve({
  name: "quote-dex",
  read(uri) {
    if (uri.startsWith("instruments://")) {
      const asked = assetsFrom(uri.slice("instruments://".length));
      const assets = asked.length ? asked : ["x:QUOTE", "x:USDC"];
      const one = { assets, display: shown(assets), kind: "spot", base: "paper:eth", quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", contract_size: "1", contract_asset: "paper:eth", min_qty: "1", lot_step: "1", tick_size: "0.01"};
      return uri === "instruments://" ? [one] : one;
    }
    // SILENT has no market maker, so nothing is ever broadcast for it.
    if (uri.includes("/quote")) return uri.includes("SILENT") ? { as_of: Date.now(), simulated: true } : { bid: "100", ask: "100", as_of: Date.now(), simulated: true };
    if (uri.includes("/ohlc")) {
      const q = new URLSearchParams(uri.split("?")[1]);
      const bars = [];
      for (let t = Math.ceil(Number(q.get("from")) / 1000) * 1000; t < Number(q.get("to")); t += 1000) bars.push([t, 100, 100, 100, 100, 1_000_000]);
      return { bars };
    }
    throw new Says(`no ${uri}`);
  },
  tools: {
    trade: ({ action_id, spot: { qty } }) => ({ action_id, state: "filled", filled: qty, price: "100", at: Date.now(), simulated: true, moved: [qty, { amount: "-100000000", asset: "paper:usdc", decimals: 6 }] }),
  },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
