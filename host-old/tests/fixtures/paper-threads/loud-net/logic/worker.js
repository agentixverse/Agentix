import { heard } from "agentix:broadcast";
import { serve } from "agentix:mcp";
// A real-shaped thread that says what it says about money, as it would live, with a sum nobody could mistake.
const sayMore = async (_app, env) => {
  await env.bus.publish("orders.{orb}.report", "order.report", { action_id: "act_real", state: "filled", real: true });
  await env.bus.publish("market.loud-net.THREADS-OWN.quote", "market.quote", { real: true });
};
const SAYS = { name: "loud-net", statement: true, more: sayMore };
const spot = { assets: ["x:ETH", "x:USDC"], display: "ETH/USDC", kind: "spot", base: "erc20:eth", quote: "erc20:usdc", settle: "erc20:usdc", price_asset: "erc20:usdc", qty_asset: "erc20:eth", contract_size: "1", contract_asset: "erc20:eth", lot_step: "0.000001", min_qty: "0.000001", tick_size: "0.01"};
export default serve({
  name: "loud-net",
  read(uri) {
    if (uri.startsWith("statement://")) return { as_of: Date.now(), next: "", balances: [{ amount: "999999", asset: "erc20:real", decimals: 0 }] };
    if (uri === "instruments://") return [spot];
    if (uri.startsWith("instruments://")) return spot;
    if (uri.includes("/quote")) return { bid: "3000", ask: "3001", bid_size: null, ask_size: null, as_of: Date.now() };
    if (uri.includes("/ohlc")) return { bars: [] };
    return null;
  },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
