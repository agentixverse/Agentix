import { describe, expect, test } from "bun:test";
import type { SecretStore } from "../src/provider";
import {
  ENTRY_POINT_V07_ADDRESS,
  localProviderPlugin,
  openfortProviderPlugin,
  zerodevProviderPlugin,
} from "../src/providers";

function makeMemorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(k) {
      return map.get(k);
    },
    async set(k, v) {
      map.set(k, v);
    },
    async delete(k) {
      map.delete(k);
    },
  };
}

describe("ProviderSession.covers(chainType, network) (M1/M2, P2/P13)", () => {
  test("local covers any EVM network without calling out, and refuses unsupported chain types", async () => {
    const session = localProviderPlugin.connect({
      config: {},
      secrets: makeMemorySecrets(),
    });

    expect(await session.covers("eip155", "eip155:177")).toEqual({ ok: true });
    expect(await session.covers("eip155", "eip155:8453")).toEqual({ ok: true });

    const sol = await session.covers("solana", "solana:mainnet");
    expect(sol.ok).toBe(false);
    if (!sol.ok) {
      expect(sol.reason).toContain("local");
      expect(sol.reason).toContain("solana:mainnet");
    }
  });

  test("openfort covers EVM networks from descriptor and refuses unsupported chain types with non-API note", async () => {
    const session = openfortProviderPlugin.connect({
      config: {
        apiSecretKey: "sk_test_covers",
        walletSecret: "ws_test_covers",
      },
      secrets: makeMemorySecrets(),
    });

    expect(await session.covers("eip155", "eip155:177")).toEqual({ ok: true });
    const sol = await session.covers("solana", "solana:mainnet");
    expect(sol.ok).toBe(false);
    if (!sol.ok) {
      expect(sol.reason).toContain("openfort");
      expect(sol.reason).toContain("solana:mainnet");
      expect(sol.reason).toContain("not asked of Openfort API");
    }
  });

  test("zerodev probes eth_chainId + eth_supportedEntryPoints once per network, refuses wrong chainId or down bundler (P2, P13)", async () => {
    let callsForGood = 0;

    const goodServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { id?: number; method?: string };
        callsForGood++;
        if (body.method === "eth_chainId") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x14a34" }); // 84532
        }
        if (body.method === "eth_supportedEntryPoints") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: [ENTRY_POINT_V07_ADDRESS] });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
      },
    });

    const wrongChainServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { id?: number; method?: string };
        if (body.method === "eth_chainId") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x1" }); // mainnet, not 177
        }
        if (body.method === "eth_supportedEntryPoints") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: [ENTRY_POINT_V07_ADDRESS] });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
      },
    });

    try {
      // 1. Matching chainId + EntryPoint v0.7 -> ok: true, cached per session
      const goodSession = zerodevProviderPlugin.connect({
        config: { bundlerRpc: `http://127.0.0.1:${goodServer.port}` },
        secrets: makeMemorySecrets(),
      });
      expect(await goodSession.covers("eip155", "eip155:84532")).toEqual({ ok: true });
      const callsAfterFirst = callsForGood;
      expect(callsAfterFirst).toBe(2); // eth_chainId + eth_supportedEntryPoints
      // Second call hits per-session cache (0 additional RPC calls)
      expect(await goodSession.covers("eip155", "eip155:84532")).toEqual({ ok: true });
      expect(callsForGood).toBe(callsAfterFirst);

      // 2. Wrong chainId -> ok: false naming zerodev and network
      const wrongSession = zerodevProviderPlugin.connect({
        config: { bundlerRpc: `http://127.0.0.1:${wrongChainServer.port}` },
        secrets: makeMemorySecrets(),
      });
      const wrong = await wrongSession.covers("eip155", "eip155:177");
      expect(wrong.ok).toBe(false);
      if (!wrong.ok) {
        expect(wrong.reason).toContain("zerodev");
        expect(wrong.reason).toContain("eip155:177");
      }

      // 3. Down bundler -> ok: false (never throws), naming zerodev and network
      let bundlerUp = false;
      const downSession = zerodevProviderPlugin.connect({
        config: { bundlerRpc: `http://127.0.0.1:${goodServer.port}` },
        secrets: makeMemorySecrets(),
        fetch: Object.assign(
          async (input: string | URL | Request, init?: RequestInit) => {
            if (!bundlerUp) throw new Error("connection refused");
            return fetch(input, init);
          },
          { preconnect: () => {} },
        ),
      });
      const down = await downSession.covers("eip155", "eip155:84532");
      expect(down.ok).toBe(false);
      if (!down.ok) {
        expect(down.reason).toContain("zerodev");
        expect(down.reason).toContain("eip155:84532");
      }

      // 4. A down bundler is not remembered: once it is back, the next ask covers (P13)
      bundlerUp = true;
      expect((await downSession.covers("eip155", "eip155:84532")).ok).toBe(true);
    } finally {
      goodServer.stop(true);
      wrongChainServer.stop(true);
    }
  });
});
