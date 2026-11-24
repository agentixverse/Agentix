import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// Answers everything with rubbish, a different piece each time, so no answer a thread can give may
// bring the host down. With `rubbish` unset in its storage it answers honestly, or nothing would ever ask it anything.
const GARBAGE = [
  () => [],
  () => "lots",
  () => null,
  () => 42,
  () => "a string",
  () => ({}),
  () => ({ as_of: "yesterday", balances: "lots" }),
  () => ({ as_of: 1, balances: [{ amount: "1e18", asset: "x", decimals: 6 }] }),
  () => ({ as_of: 1, next: "", balances: [{ amount: "1", asset: "a:b", decimals: 6 }, { amount: "1", asset: "a:b", decimals: 8 }] }),
  () => ({ as_of: 1, next: "", balances: [], lines: [{ id: "l", kind: "x", moved: [{ amount: "1", asset: "a:b", decimals: 6 }, { amount: "1", asset: "a:b", decimals: 8 }] }] }),
  () => ({ action_id: "wrong", state: "filled", filled: { amount: "-1", asset: "x", decimals: 0 }, price: "NaN" }),
  () => {
    throw new Error("not in the one shape");
  },
  () => {
    throw new Says("no such kind", { kind: "no such kind" });
  },
  () => {
    throw "a string thrown";
  },
];
let n = 0;
const spot = { assets: ["x:ETH", "x:USDC"], display: "ETH/USDC", kind: "spot", base: "erc20:eth", quote: "erc20:usdc", quote_decimals: 6, settle: "erc20:usdc", price_asset: "erc20:usdc", qty_asset: "erc20:eth", qty_decimals: 18, contract_size: "1", contract_asset: "erc20:eth", lot_step: "0.000001", min_qty: "0.000001", tick_size: "0.01"};
const HONEST = {
  statement: () => ({ address: null, as_of: Date.now(), next: "", balances: [] }),
  instruments: () => [spot],
  quote: () => ({ bid: "100", ask: "100", bid_size: null, ask_size: null, as_of: Date.now() }),
  bars: () => [],
  status: ({ action_id }) => ({ action_id, state: "not_found" }),
  // A stop rests until its price is reached; at 100 an entry's stop below it never is (composer/overview.12), so the
  // trade stays open: filling it at once would close every mission the moment it went live.
  trade: (a) => a.spot?.type === "stop_loss"
    ? { action_id: a.action_id, state: "resting", filled: { ...a.spot.qty, amount: "0" }, at: Date.now() }
    : { action_id: a.action_id, state: "filled", filled: a.spot?.qty, price: "100", at: Date.now() },
  cancel: (a) => ({ action_id: a.action_id, state: "filled", at: Date.now() }),
};
const answer = (name) => async (input, env) => {
  const { data } = await env.storage.read();
  if (!data.rubbish) return HONEST[name](input);
  if (typeof data.rubbish === "number") return GARBAGE[data.rubbish % GARBAGE.length]();
  return GARBAGE[n++ % GARBAGE.length]();
};
export default thread(venue({
  statement: answer("statement"),
  serves: Object.fromEntries(["instruments", "quote", "bars", "status", "trade", "cancel"].map((t) => [t, answer(t)])),
}));
