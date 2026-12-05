/**
 * Chain List & Node Health (`packages/wallet/src/chains.ts`).
 * Owns: chains
 * Today: host-old/src/wallet/treasury-service.ts
 */
import type { Caip2, Hex } from "../../provider";

export interface NativeCurrency {
  name: string;
  symbol: string;
  decimals: number;
}

export interface ChainConfig {
  caip2: Caip2;
  chainId: number;
  name: string;
  rpcUrls: string[];
  nativeCurrency: NativeCurrency;
  explorerUrl: string;
  testnet: boolean;
  check: Hex | null;
  delegate: Hex | null;
  agentixCheckAddress?: Hex;
}

export const HSK_MAINNET: ChainConfig = {
  caip2: "eip155:177",
  chainId: 177,
  name: "HashKey Chain",
  rpcUrls: ["https://mainnet.hsk.xyz"],
  nativeCurrency: {
    name: "HashKey Platform Token",
    symbol: "HSK",
    decimals: 18,
  },
  explorerUrl: "https://hashkey.blockscout.com",
  testnet: false,
  check: null,
  delegate: null,
};

export const HSK_TESTNET: ChainConfig = {
  caip2: "eip155:133",
  chainId: 133,
  name: "HashKey Chain Testnet",
  rpcUrls: ["https://testnet.hsk.xyz"],
  nativeCurrency: {
    name: "HashKey Platform Token",
    symbol: "HSK",
    decimals: 18,
  },
  explorerUrl: "https://testnet-explorer.hsk.xyz",
  testnet: true,
  check: null,
  delegate: null,
};

export const DEFAULT_CHAINS: readonly ChainConfig[] = [
  HSK_MAINNET,
  HSK_TESTNET,
];

export interface ChainNodeHealth {
  ok: boolean;
  chainId: number | null;
  supportsSimulateV1: boolean;
  latencyMs: number;
  detail: string;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
}

async function rpcCall(
  rpcUrl: string,
  method: string,
  params: unknown[],
  fetchImpl: typeof globalThis.fetch,
  timeoutMs: number,
): Promise<JsonRpcResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        error: { code: res.status, message: `HTTP ${res.status} ${res.statusText}` },
      };
    }
    return (await res.json()) as JsonRpcResponse;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkChainNodeHealth(
  rpcUrl: string,
  options?: { fetch?: typeof globalThis.fetch; timeoutMs?: number },
): Promise<ChainNodeHealth> {
  const fetchImpl = options?.fetch ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 8_000;
  const started = performance.now();

  try {
    const chainIdResp = await rpcCall(rpcUrl, "eth_chainId", [], fetchImpl, timeoutMs);
    if (chainIdResp.error || typeof chainIdResp.result !== "string") {
      return {
        ok: false,
        chainId: null,
        supportsSimulateV1: false,
        latencyMs: Math.round(performance.now() - started),
        detail: `eth_chainId failed: ${chainIdResp.error?.message ?? "invalid response"}`,
      };
    }

    const chainId = Number.parseInt(chainIdResp.result, 16);
    if (!Number.isFinite(chainId)) {
      return {
        ok: false,
        chainId: null,
        supportsSimulateV1: false,
        latencyMs: Math.round(performance.now() - started),
        detail: `eth_chainId returned non-hex value: ${chainIdResp.result}`,
      };
    }

    const simResp = await rpcCall(
      rpcUrl,
      "eth_simulateV1",
      [
        {
          blockStateCalls: [
            {
              calls: [
                {
                  from: "0x0000000000000000000000000000000000000001",
                  to: "0x0000000000000000000000000000000000000001",
                  data: "0x",
                },
              ],
            },
          ],
          validation: false,
        },
        "latest",
      ],
      fetchImpl,
      timeoutMs,
    );

    const latencyMs = Math.round(performance.now() - started);

    if (simResp.error || !Array.isArray(simResp.result)) {
      return {
        ok: false,
        chainId,
        supportsSimulateV1: false,
        latencyMs,
        detail: `eth_simulateV1 unsupported or failed: ${simResp.error?.message ?? "non-array result"}`,
      };
    }

    return {
      ok: true,
      chainId,
      supportsSimulateV1: true,
      latencyMs,
      detail: `healthy (chainId=${chainId}, eth_simulateV1=ok)`,
    };
  } catch (err) {
    return {
      ok: false,
      chainId: null,
      supportsSimulateV1: false,
      latencyMs: Math.round(performance.now() - started),
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
