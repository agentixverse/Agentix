import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CHAINS,
  HSK_MAINNET,
  HSK_TESTNET,
  checkChainNodeHealth,
} from "../src/chain-types/evm/network";

describe("chains", () => {
  test("default chains include HSK Mainnet (eip155:177) and HSK Testnet (eip155:133)", () => {
    expect(HSK_MAINNET.caip2).toBe("eip155:177");
    expect(HSK_MAINNET.chainId).toBe(177);
    expect(HSK_MAINNET.rpcUrls).toContain("https://mainnet.hsk.xyz");
    expect(HSK_MAINNET.nativeCurrency.symbol).toBe("HSK");
    expect(HSK_MAINNET.explorerUrl).toBe("https://hashkey.blockscout.com");

    expect(HSK_TESTNET.caip2).toBe("eip155:133");
    expect(HSK_TESTNET.chainId).toBe(133);
    expect(HSK_TESTNET.rpcUrls).toContain("https://testnet.hsk.xyz");
    expect(HSK_TESTNET.nativeCurrency.symbol).toBe("HSK");
    expect(HSK_TESTNET.explorerUrl).toBe("https://testnet-explorer.hsk.xyz");

    expect(DEFAULT_CHAINS.map((c) => c.caip2)).toEqual([
      "eip155:177",
      "eip155:133",
      "eip155:1",
      "eip155:10",
      "eip155:130",
      "eip155:8453",
      "eip155:42161",
    ]);
  });

  test("checkChainNodeHealth returns ok: true when node answers eth_chainId and eth_simulateV1", async () => {
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { id: number; method: string };
        if (body.method === "eth_chainId") {
          return Response.json({ jsonrpc: "2.0", id: body.id, result: "0x85" });
        }
        if (body.method === "eth_simulateV1") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: [{ calls: [{ status: "0x1", returnData: "0x" }] }],
          });
        }
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "Method not found" },
        });
      },
    });

    try {
      const result = await checkChainNodeHealth(`http://127.0.0.1:${server.port}`);
      expect(result.ok).toBe(true);
      expect(result.chainId).toBe(133);
      expect(result.supportsSimulateV1).toBe(true);
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    } finally {
      server.stop(true);
    }
  });

  test("checkChainNodeHealth returns ok: false when node rejects eth_simulateV1", async () => {
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { id: number; method: string };
        if (body.method === "eth_chainId") {
          return Response.json({ jsonrpc: "2.0", id: body.id, result: "0xb1" });
        }
        if (body.method === "eth_simulateV1") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32601, message: "the method eth_simulateV1 does not exist/is not available" },
          });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id, result: null });
      },
    });

    try {
      const result = await checkChainNodeHealth(`http://127.0.0.1:${server.port}`);
      expect(result.ok).toBe(false);
      expect(result.chainId).toBe(177);
      expect(result.supportsSimulateV1).toBe(false);
      expect(result.detail).toContain("eth_simulateV1");
    } finally {
      server.stop(true);
    }
  });

  test("checkChainNodeHealth returns ok: false when node is unreachable", async () => {
    const result = await checkChainNodeHealth("http://127.0.0.1:1");
    expect(result.ok).toBe(false);
    expect(result.supportsSimulateV1).toBe(false);
    expect(result.chainId).toBeNull();
  });
});
