import { describe, expect, test } from "bun:test";
import type { ProviderSession, Family, SecretStore } from "../src/provider";
import { defaultProviderRegistry } from "../src/providers";

const ALL_FAMILIES: Family[] = ["eip155", "solana"];
const DUMMY_SIG = "0x" + "11".repeat(32) + "22".repeat(32) + "1b";

function makeMemorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(key: string) {
      return map.get(key);
    },
    async set(key: string, value: string) {
      map.set(key, value);
    },
    async delete(key: string) {
      map.delete(key);
    },
  };
}

async function makeP256WalletSecret(): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  return Buffer.from(pkcs8).toString("base64");
}

interface Harness {
  session: ProviderSession;
  cleanup: () => void;
}

async function connectHarness(engineId: string): Promise<Harness> {
  const plugin = defaultProviderRegistry.get(engineId);
  if (!plugin) throw new Error(`Unknown engine: ${engineId}`);

  if (engineId === "local") {
    return {
      session: plugin.connect({ config: {}, secrets: makeMemorySecrets() }),
      cleanup: () => {},
    };
  }

  if (engineId === "openfort") {
    const walletSecret = await makeP256WalletSecret();
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v2/accounts/backend" && req.method === "POST") {
          return Response.json({
            id: "acc-conformance-1",
            address: "0x1111111111111111111111111111111111111111",
          });
        }
        if (url.pathname.endsWith("/sign") && req.method === "POST") {
          return Response.json({ signature: DUMMY_SIG });
        }
        if (url.pathname === "/v2/accounts" && req.method === "GET") {
          return Response.json({ data: [] });
        }
        return new Response("Not found", { status: 404 });
      },
    });
    return {
      session: plugin.connect({
        config: {
          apiSecretKey: "sk_test_conformance",
          walletSecret,
          baseUrl: `http://127.0.0.1:${server.port}`,
        },
        secrets: makeMemorySecrets(),
      }),
      cleanup: () => server.stop(true),
    };
  }

  if (engineId === "zerodev") {
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { id?: number; method?: string; params?: unknown[] };
        if (body.method === "eth_chainId") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x14a34" });
        }
        if (body.method === "eth_getCode") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x" });
        }
        if (body.method === "eth_call") {
          const [callObj] = (body.params ?? []) as [{ data?: string }];
          const data = (callObj?.data ?? "").toLowerCase();
          if (data.startsWith("0x9b249f69")) {
            const mockSmartAccount = "0x5555555555555555555555555555555555555555";
            return Response.json({
              jsonrpc: "2.0",
              id: body.id ?? 1,
              error: {
                code: 3,
                message: "execution reverted",
                data: "0x6ca7b806" + mockSmartAccount.slice(2).padStart(64, "0"),
              },
            });
          }
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x" + "0".repeat(64) });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x0" });
      },
    });
    const rpcUrl = `http://127.0.0.1:${server.port}`;
    return {
      session: plugin.connect({
        config: {
          projectId: "proj-conformance",
          bundlerRpc: rpcUrl,
          paymasterRpc: rpcUrl,
          sponsor: "off",
          chains: "eip155:84532",
        },
        secrets: makeMemorySecrets(),
      }),
      cleanup: () => server.stop(true),
    };
  }

  throw new Error(`No test harness configured for engine "${engineId}"`);
}

describe("Engine conformance (every registered engine implements what it declares)", () => {
  for (const plugin of defaultProviderRegistry.list()) {
    const { id, chainTypes, capabilities } = plugin.descriptor;
    const supportedFamilies = ALL_FAMILIES.filter((f) => Boolean(chainTypes[f]));

    test(`${id}: createAddress succeeds for declared chainTypes, refuses undeclared ones, and covers() never throws`, async () => {
      const { session, cleanup } = await connectHarness(id);
      try {
        expect(supportedFamilies.length).toBeGreaterThan(0);

        for (const chainType of supportedFamilies) {
          const acc = await session.createAddress({
            chainType,
            label: `conformance-${id}-${chainType}`,
            idempotencyKey: `conformance-${id}-${chainType}`,
          });
          expect(acc.family).toBe(chainType);
          expect(acc.providerRef).toBeTruthy();
          expect(acc.address).toBeTruthy();

          const cov = await session.covers(chainType, "eip155:84532");
          expect(typeof cov.ok).toBe("boolean");
          if (!cov.ok) expect(typeof cov.reason).toBe("string");
        }

        const undeclared = ALL_FAMILIES.filter((f) => !chainTypes[f]);
        for (const chainType of undeclared) {
          let err: unknown = null;
          try {
            await session.createAddress({
              chainType,
              label: `conformance-${id}-bad-${chainType}`,
              idempotencyKey: `conformance-${id}-bad-${chainType}`,
            });
          } catch (e) {
            err = e;
          }
          expect(err).not.toBeNull();

          const cov = await session.covers(chainType, "solana:mainnet");
          expect(cov.ok).toBe(false);
        }
      } finally {
        cleanup();
      }
    });

    test(`${id}: every capability set true in descriptor is implemented on session`, async () => {
      const { session, cleanup } = await connectHarness(id);
      try {
        const acc = await session.createAddress({
          chainType: supportedFamilies[0]!,
          label: `conformance-cap-${id}`,
          idempotencyKey: `conformance-cap-${id}`,
        });

        if (capabilities.signMessage) {
          expect(typeof session.signMessage).toBe("function");
          const sig = await session.signMessage!({
            account: acc,
            message: "agentix conformance check",
          });
          expect(sig.startsWith("0x")).toBe(true);
        }

        if (capabilities.signTypedData) {
          expect(typeof session.signTypedData).toBe("function");
          const sig = await session.signTypedData!({
            account: acc,
            domain: { name: "Agentix", version: "1", chainId: 177 },
            types: { Ping: [{ name: "nonce", type: "uint256" }] },
            primaryType: "Ping",
            message: { nonce: "1" },
          });
          expect(sig.startsWith("0x")).toBe(true);
        }

        if (capabilities.atomicBatch) {
          const mode = plugin.descriptor.broadcastByChain("eip155:177");
          if (mode === "host") {
            expect(typeof session.sign).toBe("function");
          } else {
            expect(typeof session.send).toBe("function");
          }
        }
      } finally {
        cleanup();
      }
    });
  }
});
