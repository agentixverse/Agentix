import { Says, assetsFrom, serve } from "agentix:mcp";
import { heard } from "agentix:broadcast";
// A test names its own assets `x:<name>`, and shows them without it.
const shown = (assets) => assets.map((a) => a.replace(/^x:/, "")).join("/");
const SAYS = {"name": "kinds-net", "statement": true};
// A venue of its own, that says why it can't answer. A test writes in its storage which call
// fails and how: { fail: { trade: { kind, retry_after_ms }, statement: {...}, instruments: {...} } }.
// It records every order that reaches it, and every read.
const spot = (assets) => ({ assets, display: shown(assets), kind: "spot", base: "erc20:eth", quote: "erc20:usdc", settle: "erc20:usdc", price_asset: "erc20:usdc", qty_asset: "erc20:eth", contract_size: "1", contract_asset: "erc20:eth", lot_step: "0.000001", min_qty: "0.000001", tick_size: "0.01"});

// Writes down what it was asked, then fails if it was told to.
async function noted(what, env) {
  const { data, version } = await env.storage.read();
  await env.storage.write({ ...data, seen: [...(data.seen ?? []), what] }, version).catch(() => {});
  const fail = data.fail?.[what];
  if (fail) throw new Says(`told to fail ${what}`, fail);
}

export default serve({
  name: "kinds-net",
  async read(uri, env) {
    await noted(uri.split(":")[0] === "market" ? "quote" : uri.split(":")[0], env);
    if (uri.startsWith("status://")) return { action_id: uri.slice("status://action/".length), state: "not_found" };
    if (uri === "instruments://") return [spot(["x:ETH", "x:USDC"])];
    if (uri.startsWith("instruments://")) return spot(assetsFrom(uri.slice("instruments://".length)));
    if (uri.includes("/quote")) return { bid: "100", ask: "100", bid_size: null, ask_size: null, as_of: Date.now(), simulated: true };
    if (uri.startsWith("statement://")) return { address: null, as_of: Date.now(), next: "", balances: [] };
    throw new Says(`no ${uri}`);
  },
  tools: {
    async trade(a, env) {
      await noted("trade", env);
      return { action_id: a.action_id, state: "filled", filled: a.spot.qty, price: "100", at: Date.now(), simulated: true };
    },
    async cancel(a, env) {
      await noted("cancel", env);
      return { action_id: a.action_id, state: "filled", at: Date.now(), simulated: true };
    },
  },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
