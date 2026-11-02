/**
 * Paper Network — network_infra thread provider (self-contained workerd module).
 *
 * Serves the thread wire contract:
 *   GET  /initialize  → thread config (none for network_infra)
 *   POST /wallet/rpc  → JSON-RPC 2.0 paper wallet (fake balances, simulated sends)
 *   POST /mcp         → minimal MCP streamable-HTTP endpoint (no tools)
 *
 * Everything is deterministic and simulated — nothing touches a real chain.
 */

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function paperAddress(orbId) {
  const hash = await sha256Hex(`agentix-paper-wallet-${orbId}`);
  return `0x${hash.slice(0, 40)}`;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function rpcResult(id, result) {
  return json({ jsonrpc: "2.0", id, result });
}

function rpcError(id, code, message) {
  return json({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleWalletRpc(request) {
  const { method, params, id } = await request.json();
  const p = Array.isArray(params) ? params[0] || {} : params || {};
  const orbId = p.id ?? p.orbId ?? 0;
  const address = await paperAddress(orbId);

  switch (method) {
    case "wallet_generate":
      return rpcResult(id, { address, publicKey: address, chainType: "paper" });
    case "wallet_getAddress":
      return rpcResult(id, address);
    case "wallet_getBalance":
      // Every paper wallet is comfortably funded.
      return rpcResult(id, "1000000000000000000");
    case "wallet_signMessage":
    case "wallet_signTransaction": {
      const signature = `0x${await sha256Hex(JSON.stringify(p))}`;
      return rpcResult(id, { signature });
    }
    case "wallet_sendTransaction": {
      const transactionHash = `0x${await sha256Hex(`${JSON.stringify(p)}-${Date.now()}`)}`;
      return rpcResult(id, { transactionHash, simulated: true });
    }
    default:
      return rpcError(id, -32601, `Paper network does not support method: ${method}`);
  }
}

async function handleMcp(request) {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  const message = await request.json();
  const { method, id } = message;

  // Notifications carry no id and expect 202.
  if (id === undefined || id === null) {
    return new Response(null, { status: 202 });
  }

  switch (method) {
    case "initialize":
      return rpcResult(id, {
        protocolVersion: "2025-03-26",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "paper-network", version: "0.1.0" },
      });
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: [] });
    case "tools/call":
      return rpcError(id, -32602, "Paper network exposes no tools");
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/initialize") {
      return json({});
    }
    if (url.pathname === "/wallet/rpc") {
      return handleWalletRpc(request);
    }
    if (url.pathname === "/mcp") {
      return handleMcp(request);
    }
    return new Response("Not Found", { status: 404 });
  },
};
