/**
 * Paper Network: a simulated network thread. Everything is deterministic and nothing touches a
 * real chain. Its scope is fixed when the sandbox starts, in env.SCOPE, so no caller ever says
 * which orb it means.
 *
 *   POST /mcp   ping, and resources/read for balances://orb
 */

async function paperAddress(orbId) {
  const data = new TextEncoder().encode(`agentix-paper-wallet-${orbId}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `0x${hex.slice(0, 40)}`;
}

const rpc = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });

async function readBalances(env) {
  return {
    address: await paperAddress(env.SCOPE.orb_id),
    simulated: true,
    as_of: Date.now(),
    // Every paper account starts funded with paper dollars.
    balances: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }],
  };
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/mcp" || request.method !== "POST") {
      return new Response("Not Found", { status: 404 });
    }
    const { id, method, params } = await request.json();
    if (method === "ping") return rpc(id, { result: {} });
    if (method === "resources/read" && params?.uri === "balances://orb") {
      return rpc(id, { result: await readBalances(env) });
    }
    return rpc(id, { error: { code: -32601, message: `paper-net has no ${method}` } });
  },
};
