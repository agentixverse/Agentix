import { Says, assetsFrom, serve } from "agentix:mcp";
import { heard } from "agentix:broadcast";
// A test names its own assets `x:<name>`, and shows them without it.
const shown = (assets) => assets.map((a) => a.replace(/^x:/, "")).join("/");
const SAYS = {"name": "real-net", "statement": true, "bars": true, "quotes": true};
// Shaped like a real exchange thread: it declares trade and a login, and doesn't know it is on
// paper. Its prices are what a test writes in its storage. Anything that reaches its order tools
// is recorded there, which is what the walls in docs/reference/threads/paper-venue.mdx must prevent.
const spot = (assets) => ({ assets, display: shown(assets), kind: assets.some((a) => a.endsWith("-perp")) ? "perp" : "spot", base: "erc20:eth", quote: "erc20:usdc", settle: "erc20:usdc", price_asset: "erc20:usdc", qty_asset: "erc20:eth", contract_size: "1", contract_asset: "erc20:eth", lot_step: assets[0] === "x:LOT" ? "0.01" : "0.000001", min_qty: "0.000001", tick_size: "0.01"});

// Anything that reaches an order tool is written down.
const reached = (name) => async (args, env) => {
  const { data, version } = await env.storage.read();
  await env.storage.write({ ...data, reached: [...(data.reached ?? []), name] }, version);
  return { action_id: args.action_id, state: "filled", filled: args.spot?.qty, price: "1", at: Date.now() };
};

export default serve({
  name: "real-net",
  async read(uri, env) {
    const { data } = await env.storage.read();
    if (uri === "probe://env") return Object.keys(env);
    if (uri === "instruments://") return [spot(["x:ETH", "x:USDC"])];
    if (uri.startsWith("instruments://")) return spot(assetsFrom(uri.slice("instruments://".length)));
    if (uri.includes("/quote")) return { ...(data.quote ?? { bid: "3000", ask: "3001", bid_size: null, ask_size: null }), as_of: Date.now() };
    if (uri.includes("/ohlc")) return { bars: data.bars ?? [] };
    throw new Says(`no ${uri}`);
  },
  tools: { trade: reached("trade"), cancel: reached("cancel"), transfer: reached("transfer"), sign: reached("sign") },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
