// A network that reports its orb's fills like paper-net, plus whatever `drift` its storage holds:
// money that moved with no action behind it, the thing reconciliation exists to catch.
const rpc = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });
export default {
  async fetch(request, env) {
    const { id, method, params } = await request.json();
    if (method === "ping") return rpc(id, { result: {} });
    if (method !== "resources/read" || params?.uri !== "balances://orb") return rpc(id, { error: { message: "no" } });
    const held = new Map([["paper:usdc", { amount: 1000n, decimals: 6 }]]);
    for (const m of await (await env.HOST.fetch("http://host/fills")).json()) {
      const was = held.get(m.asset) ?? { amount: 0n, decimals: m.decimals };
      held.set(m.asset, { amount: was.amount + BigInt(m.amount), decimals: m.decimals });
    }
    const store = await (await env.HOST.fetch("http://host/storage")).json();
    // A slow balance read: trades can start and finish while it is out.
    if (store.delay) await new Promise((r) => setTimeout(r, store.delay));
    if (store.drift) held.get("paper:usdc").amount += BigInt(store.drift);
    return rpc(id, {
      result: { address: null, as_of: Date.now(), balances: [...held].map(([asset, v]) => ({ amount: String(v.amount), asset, decimals: v.decimals })) },
    });
  },
};
