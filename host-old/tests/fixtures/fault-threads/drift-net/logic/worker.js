import { serve, Says } from "agentix:mcp";
import { heard } from "agentix:broadcast";
const SAYS = {"name": "drift-net", "statement": true};
// A network that reports its orb's fills like paper-net, plus whatever `drift` its storage holds:
// money that moved with no action behind it, the thing reconciliation exists to catch.
export default serve({
  name: "drift-net",
  async read(uri, env) {
    if (uri.split("?")[0] !== "statement://orb") throw new Says(`no ${uri}`);
    const held = new Map([["paper:usdc", { amount: 1000n, decimals: 6 }]]);
    for (const m of await env.fills.moved()) {
      const was = held.get(m.asset) ?? { amount: 0n, decimals: m.decimals };
      held.set(m.asset, { amount: was.amount + BigInt(m.amount), decimals: m.decimals });
    }
    const { data: store } = await env.storage.read();
    // A slow balance read: trades can start and finish while it is out.
    if (store.delay) await new Promise((r) => setTimeout(r, store.delay));
    if (store.drift) held.get("paper:usdc").amount += BigInt(store.drift);
    return { address: null, as_of: Date.now(), balances: [...held].map(([asset, v]) => ({ amount: String(v.amount), asset, decimals: v.decimals })) };
  },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
