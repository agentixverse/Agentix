import { Says } from "agentix:thread";

export const MCP_ORIGIN = "https://agent-registry-mcp.concordium.com";

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export interface BadgeCheckResult {
  badge: string;
  badge_valid: boolean;
  network: string;
  owner_account?: string;
  agent_uri?: string;
  issues?: string[];
}

export interface VerifyKeyResult {
  registered: boolean;
  owner_account?: string;
  network: string;
}

export interface VerifyAgentCardResult {
  verified: boolean;
  token_id: string;
  network: string;
  detail?: string;
}

function normalizeNetwork(network?: unknown): string {
  if (typeof network === "string") {
    const n = network.trim().toLowerCase();
    if (n === "mainnet" || n === "testnet" || n === "devnet") return n;
  }
  return "testnet";
}

export async function checkBadge(badge: string, network?: unknown): Promise<BadgeCheckResult> {
  const id = badge.trim();
  if (!id) {
    throw new Says("badge is required", { kind: "refused" });
  }
  const net = normalizeNetwork(network);
  let res: Response;
  try {
    res = await fetch(`${MCP_ORIGIN}/v1/check-badge/${encodeURIComponent(id)}?network=${encodeURIComponent(net)}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new Says(`Concordium MCP unreachable: ${e instanceof Error ? e.message : String(e)}`, {
      kind: "venue_down",
    });
  }

  if (res.status === 429) {
    throw new Says("Concordium MCP rate limited", { kind: "rate_limited", retry_after_ms: 5_000 });
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new Says(`Concordium MCP returned invalid JSON (HTTP ${res.status})`, { kind: "venue_down" });
  }

  if (res.status === 400 || res.status === 404) {
    const msg =
      isRecord(data) && typeof data.message === "string"
        ? data.message
        : isRecord(data) && typeof data.error === "string"
          ? data.error
          : `HTTP ${res.status}`;
    return { badge: id, badge_valid: false, network: net, issues: [msg] };
  }

  if (!res.ok || !isRecord(data)) {
    throw new Says(`Concordium MCP check-badge failed (HTTP ${res.status})`, { kind: "venue_down" });
  }

  const badgeValid = data.badge_valid === true;
  const onChain = isRecord(data.on_chain) ? data.on_chain : null;
  const ownerAccount =
    onChain && typeof onChain.owner_account === "string" ? onChain.owner_account : undefined;
  const agentUri =
    typeof data.agent_uri === "string"
      ? data.agent_uri
      : onChain && typeof onChain.agent_uri === "string"
        ? onChain.agent_uri
        : undefined;
  const resolvedNet = typeof data.network === "string" ? data.network : net;

  const issues: string[] = [];
  if (Array.isArray(data.issues)) {
    for (const item of data.issues) {
      if (isRecord(item) && typeof item.message === "string") {
        issues.push(item.message);
      } else if (typeof item === "string") {
        issues.push(item);
      }
    }
  }

  return {
    badge: id,
    badge_valid: badgeValid,
    network: resolvedNet,
    ...(ownerAccount ? { owner_account: ownerAccount } : {}),
    ...(agentUri ? { agent_uri: agentUri } : {}),
    ...(issues.length > 0 ? { issues } : {}),
  };
}

async function callMcpTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${MCP_ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new Says(`Concordium MCP unreachable: ${e instanceof Error ? e.message : String(e)}`, {
      kind: "venue_down",
    });
  }

  if (res.status === 429) {
    throw new Says("Concordium MCP rate limited", { kind: "rate_limited", retry_after_ms: 5_000 });
  }
  if (!res.ok) {
    throw new Says(`Concordium MCP HTTP ${res.status}`, { kind: "venue_down" });
  }

  const rawText = await res.text();
  let rpc: unknown = null;
  if (rawText.trim().startsWith("{")) {
    try {
      rpc = JSON.parse(rawText);
    } catch {
      rpc = null;
    }
  } else {
    // Parse SSE data: line if MCP responded with text/event-stream
    for (const line of rawText.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.startsWith("data:")) {
        try {
          rpc = JSON.parse(trimmed.slice(5).trim());
          break;
        } catch {
          // continue
        }
      }
    }
  }

  if (!isRecord(rpc)) {
    throw new Says("Concordium MCP returned unreadable JSON-RPC response", { kind: "venue_down" });
  }
  if (isRecord(rpc.error)) {
    const msg = typeof rpc.error.message === "string" ? rpc.error.message : "MCP tool error";
    throw new Says(msg, { kind: "refused" });
  }
  const result = rpc.result;
  if (isRecord(result) && Array.isArray(result.content)) {
    for (const item of result.content) {
      if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
        try {
          return JSON.parse(item.text);
        } catch {
          return { text: item.text };
        }
      }
    }
  }
  return result;
}

export async function verifyKey(input: {
  namespace: string;
  key_type: string;
  public_key_hex: string;
  network?: unknown;
}): Promise<VerifyKeyResult> {
  const net = normalizeNetwork(input.network);
  const res = await callMcpTool("owner_of_key", {
    network: net,
    external_key: {
      namespace: input.namespace,
      key_type: input.key_type,
      public_key_hex: input.public_key_hex,
    },
  });

  if (isRecord(res)) {
    const owner =
      typeof res.owner_account === "string"
        ? res.owner_account
        : typeof res.owner === "string"
          ? res.owner
          : typeof res.account === "string"
            ? res.account
            : undefined;
    if (owner) {
      return { registered: true, owner_account: owner, network: net };
    }
  }
  return { registered: false, network: net };
}

export async function verifyAgentCard(input: {
  token_id: string;
  network?: unknown;
}): Promise<VerifyAgentCardResult> {
  const tokenId = input.token_id.trim();
  if (!tokenId) {
    throw new Says("token_id is required", { kind: "refused" });
  }
  const net = normalizeNetwork(input.network);
  const res = await callMcpTool("verify_agent_card", {
    network: net,
    token_id: tokenId,
    fetch: true,
  });

  if (isRecord(res)) {
    const verified =
      res.match === true ||
      res.verified === true ||
      res.valid === true ||
      res.hash_matches_on_chain === true ||
      res.badge_valid === true;
    const parts: string[] = [];
    if (typeof res.detail === "string") parts.push(res.detail);
    else if (typeof res.message === "string") parts.push(res.message);
    if (typeof res.on_chain_uri === "string") parts.push(`uri=${res.on_chain_uri}`);
    if (isRecord(res.fetched) && typeof res.fetched.http_status === "number") {
      parts.push(`http_status=${res.fetched.http_status}`);
    }
    const detail = parts.length > 0 ? parts.join("; ") : undefined;
    return {
      verified,
      token_id: tokenId,
      network: net,
      ...(detail ? { detail } : {}),
    };
  }
  return { verified: false, token_id: tokenId, network: net };
}
