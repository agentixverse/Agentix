import { Says, assetsFrom, sameAssets, serve } from "agentix:mcp";
// A venue with real-looking rules: a lot step, a minimum, and long market orders only. It fills
// whatever reaches it and keeps what it saw, so a test can read what the door really sent.
const seen = [];
const INSTRUMENTS = [
  { assets: ["x:ETH", "x:USDC"], display: "ETH/USDC", kind: "spot", base: "paper:eth", quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", contract_size: "1", contract_asset: "paper:eth", lot_step: "0.5", min_qty: "1", tick_size: "0.5"},
  { assets: ["x:FUT", "x:USDC"], display: "FUT/USDC", kind: "perp", base: "paper:fut", quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:fut", contract_size: "1", contract_asset: "paper:fut", lot_step: "1", min_qty: "1", tick_size: "1"},
];
export default serve({
  name: "lots-dex",
  read(uri) {
    if (uri === "probe://seen") return seen;
    if (uri === "instruments://") return INSTRUMENTS;
    if (uri.startsWith("instruments://")) return INSTRUMENTS.find((i) => sameAssets(i.assets, assetsFrom(uri.slice("instruments://".length)))) ?? null;
    throw new Says("no such read");
  },
  tools: {
    trade(a) {
      seen.push(a);
      return { action_id: a.action_id, state: "filled", filled: a.qty, price: "100", at: Date.now(), simulated: true, fee: { amount: "0", asset: "paper:usdc", decimals: 6 }, moved: [{ amount: a.qty.amount, asset: a.qty.asset, decimals: a.qty.decimals }] };
    },
  },
});
