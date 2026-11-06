import { serve, Says } from "agentix:mcp";
import { heard } from "agentix:broadcast";
const SAYS = {"name": "fault-net", "statement": true};
// A venue of its own, for the threads that misbehave on purpose: a simulated network whose balances
// are what its orb's fills moved. Its extensions answer their own orders, so the paper venue stays out.

export default serve({
  name: "fault-net",
  async read(uri, env) {
    if (uri.split("?")[0] !== "statement://orb") throw new Says(`no ${uri}`);
    const held = new Map([["paper:usdc", { amount: 100000000000n, decimals: 6 }]]);
    for (const m of await env.fills.moved()) {
      const was = held.get(m.asset) ?? { amount: 0n, decimals: m.decimals };
      held.set(m.asset, { amount: was.amount + BigInt(m.amount), decimals: m.decimals });
    }
    return { address: "0xfault", simulated: true, next: "", as_of: Date.now(), balances: [...held].map(([asset, v]) => ({ amount: String(v.amount), asset, decimals: v.decimals })) };
  },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
