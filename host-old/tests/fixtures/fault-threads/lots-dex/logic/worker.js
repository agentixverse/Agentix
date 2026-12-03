import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// What its orb holds: what the orb's fills moved, from a starting 100,000 paper USDC. It keeps its own
// account, so the paper venue stays out (a simulated network with a statement is a venue of its own).
async function statement(_i, env) {
  const held = new Map([["paper:usdc", { amount: 100000000000n, decimals: 6 }]]);
  for (const m of await env.fills.moved()) {
    const was = held.get(m.asset) ?? { amount: 0n, decimals: m.decimals };
    held.set(m.asset, { amount: was.amount + BigInt(m.amount), decimals: m.decimals });
  }
  return { address: "0xfault", simulated: true, next: "", as_of: Date.now(), balances: [...held].map(([asset, v]) => ({ amount: String(v.amount), asset, decimals: v.decimals })) };
}
// A venue with real-looking rules: a lot step, a minimum, and long market orders only. It fills
// whatever reaches it and keeps what it saw, so a test can read what the door really sent.
const seen = [];
const INSTRUMENTS = [
  { assets: ["x:ETH", "x:USDC"], display: "ETH/USDC", kind: "spot", base: "paper:eth", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", lot_step: "0.5", min_qty: "1", tick_size: "0.5"},
  { assets: ["x:FUT", "x:USDC"], display: "FUT/USDC", kind: "perp", base: "paper:fut", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:fut", qty_decimals: 18, contract_size: "1", contract_asset: "paper:fut", lot_step: "1", min_qty: "1", tick_size: "1"},
];
export default thread(venue({
  statement,
  tools: { seen: () => ({ seen }) },
  serves: {
    instruments: () => INSTRUMENTS,
    // A trade is its mode's JSON: this venue trades spot.
    trade(a) {
      seen.push(a);
      const { qty } = a.spot;
      return { action_id: a.action_id, state: "filled", filled: qty, price: "100", at: Date.now(), simulated: true, fee: { amount: "0", asset: "paper:usdc", decimals: 6 }, moved: [{ amount: qty.amount, asset: qty.asset, decimals: qty.decimals }] };
    },
    cancel: (a) => ({ action_id: a.action_id, state: "filled", at: Date.now(), simulated: true }),
    status: ({ action_id }) => ({ action_id, state: "not_found" }),
  },
}));
