import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// A network that reports its orb's fills like paper-net, plus whatever `drift` its storage holds:
// money that moved with no action behind it, the thing reconciliation exists to catch.
async function statement(_i, env) {
  // The moment it read the balances: what follows is only slow to answer.
  const as_of = Date.now();
  const held = new Map([["paper:usdc", { amount: 1000n, decimals: 6 }]]);
  for (const m of await env.fills.moved()) {
    const was = held.get(m.asset) ?? { amount: 0n, decimals: m.decimals };
    held.set(m.asset, { amount: was.amount + BigInt(m.amount), decimals: m.decimals });
  }
  const { data: store } = await env.storage.read();
  // A slow balance read: trades can start and finish while it is out.
  if (store.delay) await new Promise((r) => setTimeout(r, store.delay));
  if (store.drift) held.get("paper:usdc").amount += BigInt(store.drift);
  return { address: null, as_of, balances: [...held].map(([asset, v]) => ({ amount: String(v.amount), asset, decimals: v.decimals })) };
}
export default thread(venue({ statement }));
