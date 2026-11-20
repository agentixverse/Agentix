import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// A test names its own assets `x:<name>`, and shows them without it.
const shown = (assets) => assets.map((a) => a.replace(/^x:/, "")).join("/");
// Shaped like a real exchange thread: it declares trade and a login, and doesn't know it is on
// paper. Its prices are what a test writes in its storage. Anything that reaches its order tools
// is recorded there, which is what the walls in docs/reference/threads/paper-venue.mdx must prevent.
const spot = (assets) => ({ assets, display: shown(assets), kind: assets.some((a) => a.endsWith("-perp")) ? "perp" : "spot", base: "erc20:eth", quote: "erc20:usdc", quote_decimals: 6, settle: "erc20:usdc", price_asset: "erc20:usdc", qty_asset: "erc20:eth", qty_decimals: 18, contract_size: "1", contract_asset: "erc20:eth", lot_step: assets[0] === "x:LOT" ? "0.01" : "0.000001", min_qty: "0.000001", tick_size: "0.01"});
// The lists the tests ask it for: a real venue lists what it trades.
const LISTS = [["x:ETH", "x:USDC"], ["x:LOT", "x:USDC"], ["x:SOL", "x:USDC"], ["x:A", "x:B"], ["paper:eth", "paper:usdc"], ["paper:sol", "paper:usdc"], ["x:ETH", "x:USDC-USDC-perp"], ["x:ETH", "x:USD-ETH-perp"], ["x:ETH", "x:USD-ETH-261106-2200-C-perp"]];
// Anything that reaches an order tool is written down.
const reached = (name) => async (args, env) => {
  const { data, version } = await env.storage.read();
  await env.storage.write({ ...data, reached: [...(data.reached ?? []), name] }, version);
  return { action_id: args.action_id, state: "filled", filled: args.spot?.qty, price: "1", at: Date.now() };
};
export default thread(venue({
  tools: { probe_env: (_i, env) => ({ keys: Object.keys(env) }) },
  serves: {
    instruments: () => LISTS.map(spot),
    quote: async (_i, env) => ({ ...((await env.storage.read()).data.quote ?? { bid: "3000", ask: "3001", bid_size: null, ask_size: null }), as_of: Date.now() }),
    bars: async (_i, env) => (await env.storage.read()).data.bars ?? [],
    status: ({ action_id }) => ({ action_id, state: "not_found" }),
    trade: reached("trade"),
    cancel: reached("cancel"),
  },
}));
