import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// A test names its own assets `x:<name>`, and shows them without it.
const shown = (assets) => assets.map((a) => a.replace(/^x:/, "")).join("/");
// A venue of its own, that says why it can't answer. A test writes in its storage which call
// fails and how: { fail: { trade: { kind, retry_after_ms }, statement: {...}, instruments: {...} } }.
// It records every order that reaches it, and every read.
const spot = (assets) => ({ assets, display: shown(assets), kind: "spot", base: "erc20:eth", quote: "erc20:usdc", quote_decimals: 6, settle: "erc20:usdc", price_asset: "erc20:usdc", qty_asset: "erc20:eth", qty_decimals: 18, contract_size: "1", contract_asset: "erc20:eth", lot_step: "0.000001", min_qty: "0.000001", tick_size: "0.01"});
// Writes down what it was asked, then fails if it was told to.
async function noted(what, env) {
  const { data, version } = await env.storage.read();
  await env.storage.write({ ...data, seen: [...(data.seen ?? []), what] }, version).catch(() => {});
  const fail = data.fail?.[what];
  if (fail) throw new Says(`told to fail ${what}`, fail);
}
export default thread(venue({
  statement: async (_i, env) => (await noted("statement", env), { address: null, as_of: Date.now(), next: "", balances: [] }),
  serves: {
    instruments: async (_i, env) => (await noted("instruments", env), [spot(["x:ETH", "x:USDC"]), spot(["x:SOL", "x:USDC"]), spot(["x:A", "x:USDC"]), spot(["x:B", "x:USDC"])]),
    quote: async (_i, env) => (await noted("quote", env), { bid: "100", ask: "100", bid_size: null, ask_size: null, as_of: Date.now(), simulated: true }),
    status: async ({ action_id }, env) => (await noted("status", env), { action_id, state: "not_found" }),
    async trade(a, env) {
      await noted("trade", env);
      return { action_id: a.action_id, state: "filled", filled: a.spot.qty, price: "100", at: Date.now(), simulated: true };
    },
    async cancel(a, env) {
      await noted("cancel", env);
      return { action_id: a.action_id, state: "filled", at: Date.now(), simulated: true };
    },
  },
}));
