import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// A venue whose statement says what its storage says: money that moved, its own lines, its positions.
// The test writes the storage, so each case is exactly the disagreement it wants.
async function statement(i, env) {
  const held = new Map([["paper:usdc", { amount: 1000n, decimals: 6 }]]);
  for (const m of await env.fills.moved()) {
    const was = held.get(m.asset) ?? { amount: 0n, decimals: m.decimals };
    held.set(m.asset, { amount: was.amount + BigInt(m.amount), decimals: m.decimals });
  }
  const { data: store } = await env.storage.read();
  if (store.drift) held.get("paper:usdc").amount += BigInt(store.drift);
  if (store.other) held.set("paper:other", { amount: BigInt(store.other), decimals: 6 });
  const after = Number(i?.after ?? 0);
  const lines = store.lines ?? [];
  return {
    as_of: store.as_of ?? Date.now(),
    next: String(lines.length),
    balances: [...held].map(([asset, v]) => ({ amount: String(v.amount), asset, decimals: v.decimals })),
    lines: lines.slice(after),
    ...(store.positions ? { positions: store.positions } : {}),
  };
}
export default thread(venue({ statement }));
