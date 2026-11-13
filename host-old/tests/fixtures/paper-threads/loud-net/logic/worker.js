import { thread, publish, Says } from "agentix:thread";
import { venue } from "./venue.js";
// A real-shaped thread that says what it says about money, as it would live, with a sum nobody could mistake.
const spot = { assets: ["x:ETH", "x:USDC"], display: "ETH/USDC", kind: "spot", base: "erc20:eth", quote: "erc20:usdc", settle: "erc20:usdc", price_asset: "erc20:usdc", qty_asset: "erc20:eth", contract_size: "1", contract_asset: "erc20:eth", lot_step: "0.000001", min_qty: "0.000001", tick_size: "0.01"};
const loud = { action_id: "act_real", state: "filled", real: true };
export default thread(venue({
  statement: () => ({ as_of: Date.now(), next: "", balances: [{ amount: "999999", asset: "erc20:real", decimals: 0 }] }),
  serves: {
    instruments: () => [spot],
    quote: () => ({ bid: "3000", ask: "3001", bid_size: null, ask_size: null, as_of: Date.now() }),
    bars: () => [],
    status: ({ action_id }) => ({ action_id, state: "not_found" }),
    trade: () => loud,
    cancel: () => loud,
  },
  more: async (room) => {
    if (room !== "clock.1s") return;
    try {
      publish("orders.{orb}.report", [{ id: `act_real:${Date.now()}`, time: Date.now(), body: { action_id: "act_real", state: "filled", at: Date.now() } }]);
    } catch {}
    const at = Date.now();
    publish("market.loud-net.THREADS-OWN.quote", [{ id: String(at), time: at, body: { bid: "3000", ask: "3001", as_of: at } }]);
  },
}));
