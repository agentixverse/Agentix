import { Says, assetsFrom, sameAssets, serve } from "agentix:mcp";
// A venue with one pair for each rule the door checks before an entry. It answers quotes for its
// own pairs, and USD prices for paper assets, so it is also a paper sector's price source.
const pair = (name, more = {}) => ({ assets: [`x:${name}`, "x:USDC"], display: `${name}/USDC`, kind: "spot", base: "paper:eth", quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", contract_size: "1", contract_asset: "paper:eth", lot_step: "1", min_qty: "1", tick_size: "1", ...more });
const PAIRS = [pair("OPEN"), pair("SHUT"), pair("GONE", { expiry: 1000 }), pair("SOON", { expiry: 4102444800000 }), pair("BIG", { min_notional: "1000" }), pair("LOST")];
export default serve({
  name: "rules-dex",
  read(uri) {
    if (uri.startsWith("instruments://")) return PAIRS.find((p) => sameAssets(p.assets, assetsFrom(uri.slice("instruments://".length)))) ?? null;
    if (uri.startsWith(`market://${encodeURIComponent("x:LOST")}/`)) throw new Error("the venue is down");
    if (uri.startsWith("market://")) {
      const closed = uri.startsWith(`market://${encodeURIComponent("x:SHUT")}/`);
      return { bid: "100", ask: "100", as_of: Date.now() - (closed ? 86_400_000 : 0), ...(closed ? { closed: true } : {}) };
    }
    throw new Says(`no ${uri}`);
  },
  tools: {
    trade: ({ action_id, spot: { qty } }) => ({ action_id, state: "filled", filled: qty, price: "100", at: Date.now(), simulated: true, moved: [{ amount: qty.amount, asset: qty.asset, decimals: qty.decimals }] }),
  },
});
