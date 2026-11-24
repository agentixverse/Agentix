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
  // `seenAt` keeps when, so a test can check a wait's timing (threads/errors.mdx, the gate).
  await env.storage.write({ ...data, seen: [...(data.seen ?? []), what], seenAt: [...(data.seenAt ?? []), [what, Date.now()]] }, version).catch(() => {});
  const fail = data.fail?.[what];
  if (fail) throw new Says(`told to fail ${what}`, fail);
}
// What it rests and what it cancelled, so a status asked about a stop says where it is.
async function remember(env, change) {
  const { data, version } = await env.storage.read();
  await env.storage.write({ ...data, ...change(data) }, version).catch(() => {});
}
export default thread(venue({
  statement: async (_i, env) => (await noted("statement", env), { address: null, as_of: Date.now(), next: "", balances: [] }),
  serves: {
    instruments: async (_i, env) => (await noted("instruments", env), [spot(["x:ETH", "x:USDC"]), spot(["x:SOL", "x:USDC"]), spot(["x:A", "x:USDC"]), spot(["x:B", "x:USDC"])]),
    quote: async (_i, env) => (await noted("quote", env), { bid: "100", ask: "100", bid_size: null, ask_size: null, as_of: Date.now(), simulated: true }),
    async status({ action_id }, env) {
      await noted("status", env);
      const { data } = await env.storage.read();
      if (data.cancelled?.[action_id]) return { action_id, state: "cancelled", at: Date.now(), simulated: true };
      if (data.resting?.[action_id]) return { action_id, state: "resting", filled: { ...data.resting[action_id], amount: "0" }, at: Date.now(), simulated: true };
      return { action_id, state: "not_found" };
    },
    async trade(a, env) {
      await noted("trade", env);
      // A stop rests until its price is reached; at 100 a stop below it never is (an entry's stop, composer/overview.12).
      if (a.spot.type === "stop_loss") {
        await remember(env, (d) => ({ resting: { ...(d.resting ?? {}), [a.action_id]: a.spot.qty } }));
        return { action_id: a.action_id, state: "resting", filled: { ...a.spot.qty, amount: "0" }, at: Date.now(), simulated: true };
      }
      return { action_id: a.action_id, state: "filled", filled: a.spot.qty, price: "100", at: Date.now(), simulated: true };
    },
    async cancel(a, env) {
      await noted("cancel", env);
      // Only a stop it rests can be cancelled; any other target is used up, and stays not_found (tools/cancel rule 2).
      await remember(env, (d) => (d.resting?.[a.target] ? { cancelled: { ...(d.cancelled ?? {}), [a.target]: true } } : { burned: { ...(d.burned ?? {}), [a.target]: true } }));
      return { action_id: a.action_id, state: "filled", at: Date.now(), simulated: true };
    },
  },
}));
