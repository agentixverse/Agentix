import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// A venue of its own, for the threads that misbehave on purpose: a simulated network whose balances
// are what its orb's fills moved. Its extensions answer their own orders, so the paper venue stays out.
async function statement(_i, env) {
  const held = new Map([["paper:usdc", { amount: 100000000000n, decimals: 6 }]]);
  for (const m of await env.fills.moved()) {
    const was = held.get(m.asset) ?? { amount: 0n, decimals: m.decimals };
    held.set(m.asset, { amount: was.amount + BigInt(m.amount), decimals: m.decimals });
  }
  return { address: "0xfault", simulated: true, next: "", as_of: Date.now(), balances: [...held].map(([asset, v]) => ({ amount: String(v.amount), asset, decimals: v.decimals })) };
}
export default thread(venue({ statement }));
