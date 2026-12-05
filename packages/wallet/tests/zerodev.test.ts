import { describe, expect, test } from "bun:test";
import { getUserOperationHash } from "viem/account-abstraction";
import {
  defaultProviderRegistry,
  ENTRY_POINT_V07_ADDRESS,
  zerodevProviderPlugin,
  type Hex,
  type SecretStore,
} from "../src/index";
import {
  createInMemoryPipelineStore,
  createSigningPipeline,
  encodeErc20Approve,
  type ActionContext,
} from "../src/pipeline";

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

const ROUTER: Hex = "0x1111111111111111111111111111111111111111";
const TOKEN_IN: Hex = "0x2222222222222222222222222222222222222222";
const TOKEN_OUT: Hex = "0x3333333333333333333333333333333333333333";
const CHECK_CONTRACT: Hex = "0x4444444444444444444444444444444444444444";

describe("12.3i ZeroDev ERC-4337 Kernel engine plugin", () => {
  test("defaultProviderRegistry.listJson() exposes zerodev with dynamic config fields", () => {
    const list = defaultProviderRegistry.listJson();
    const zd = list.find((e) => e.id === "zerodev");
    expect(zd).toBeDefined();
    expect(zd!.name).toBe("ZeroDev (Kernel 4337)");
    expect(zd!.custody).toBe("local");
    expect(zd!.chainTypes).toEqual({ eip155: { accounts: ["smart-4337"] } });
    expect(zd!.export).toBe("passphrase");
    expect(zd!.defaultBroadcast).toBe("provider");
    expect(zd!.capabilities).toEqual({
      atomicBatch: true,
      gasSponsorship: true,
      sessionKeys: true,
      signMessage: true,
      signTypedData: true,
    });
    const keys = zd!.config.map((c) => c.key);
    expect(keys).toContain("projectId");
    expect(keys).toContain("bundlerRpc");
    expect(keys).toContain("paymasterRpc");
    expect(keys).toContain("sponsor");
    expect(keys).toContain("chains");
  });

  test("health() probes eth_supportedEntryPoints and reports only chains answering v0.7", async () => {
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const body = (await req.json()) as { id: number; method: string };
        if (body.method === "eth_supportedEntryPoints") {
          if (url.pathname.endsWith("/chain/84532")) {
            return Response.json({
              jsonrpc: "2.0",
              id: body.id,
              result: [ENTRY_POINT_V07_ADDRESS],
            });
          }
          // Chain 177 returns only v0.6
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: ["0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789"],
          });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id, result: null });
      },
    });

    try {
      const session = zerodevProviderPlugin.connect({
        config: {
          projectId: "proj-test",
          bundlerRpc: `http://127.0.0.1:${server.port}/chain/{chainId}`,
          chains: "eip155:84532,eip155:177",
        },
        secrets: makeMemorySecrets(),
      });

      const h = await session.health();
      expect(h.ok).toBe(true);
      expect(h.detail).toContain("eip155:84532");
      expect(h.detail).not.toContain("eip155:177");
    } finally {
      server.stop(true);
    }
  });

  test("two-step prepare -> store userOpHash -> submit -> status runs through createSigningPipeline", async () => {
    const submittedOps: Array<{ op: Record<string, unknown>; entryPoint: string; hash: Hex }> = [];
    const MOCK_TX_HASH: Hex =
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const MOCK_ACTUAL_GAS_USED = 120_000n;
    const MOCK_GAS_PRICE = 2_000_000_000n; // 2 gwei
    const MOCK_ACTUAL_GAS_COST = MOCK_ACTUAL_GAS_USED * MOCK_GAS_PRICE;

    let receiptSuccess = true;

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as {
          id: number;
          method: string;
          params?: unknown[];
        };
        const reply = (result: unknown) =>
          Response.json({ jsonrpc: "2.0", id: body.id, result });

        switch (body.method) {
          case "eth_chainId":
            return reply("0x14a34"); // 84532
          case "eth_getCode":
            return reply("0x"); // counterfactual (not yet deployed)
          case "eth_call": {
            const [callObj] = (body.params ?? []) as [{ data?: string }];
            const data = (callObj?.data ?? "").toLowerCase();
            // EntryPoint.getSenderAddress(bytes) -> selector 0x9b249f69
            // Must revert with SenderAddressResult(address) -> selector 0x6ca7b806
            if (data.startsWith("0x9b249f69")) {
              const mockSmartAccount = "0x5555555555555555555555555555555555555555";
              return Response.json({
                jsonrpc: "2.0",
                id: body.id,
                error: {
                  code: 3,
                  message: "execution reverted",
                  data: "0x6ca7b806" + mockSmartAccount.slice(2).padStart(64, "0"),
                },
              });
            }
            // EntryPoint.getNonce returns 0
            return reply("0x" + "0".repeat(64));
          }
          case "eth_gasPrice":
            return reply("0x" + MOCK_GAS_PRICE.toString(16));
          case "zd_getUserOperationGasPrice":
            return reply({
              slow: { maxFeePerGas: "0x77359400", maxPriorityFeePerGas: "0x3b9aca00" },
              standard: { maxFeePerGas: "0x77359400", maxPriorityFeePerGas: "0x3b9aca00" },
              fast: { maxFeePerGas: "0x77359400", maxPriorityFeePerGas: "0x3b9aca00" },
            });
          case "eth_maxPriorityFeePerGas":
            return reply("0x3b9aca00");
          case "eth_getBlockByNumber":
            return reply({
              number: "0x10",
              baseFeePerGas: "0x3b9aca00",
              gasLimit: "0x1c9c380",
              timestamp: "0x67000000",
            });
          case "eth_estimateUserOperationGas":
            return reply({
              preVerificationGas: "0xc350",
              verificationGasLimit: "0x30d40",
              callGasLimit: "0x30d40",
              paymasterVerificationGasLimit: "0x186a0",
              paymasterPostOpGasLimit: "0x186a0",
            });
          case "zd_sponsorUserOperation":
            return reply({
              preVerificationGas: "0xc350",
              verificationGasLimit: "0x30d40",
              callGasLimit: "0x30d40",
              paymaster: "0x6666666666666666666666666666666666666666",
              paymasterVerificationGasLimit: "0x186a0",
              paymasterPostOpGasLimit: "0x186a0",
              paymasterData: "0x1234",
            });
          case "eth_sendUserOperation": {
            const [rpcOp, ep] = body.params as [Record<string, string>, Hex];
            const hash = getUserOperationHash({
              chainId: 84532,
              entryPointAddress: ep,
              entryPointVersion: "0.7",
              userOperation: {
                sender: rpcOp.sender as Hex,
                nonce: BigInt(rpcOp.nonce ?? "0x0"),
                factory: rpcOp.factory as Hex | undefined,
                factoryData: rpcOp.factoryData as Hex | undefined,
                callData: rpcOp.callData as Hex,
                callGasLimit: BigInt(rpcOp.callGasLimit ?? "0x0"),
                verificationGasLimit: BigInt(rpcOp.verificationGasLimit ?? "0x0"),
                preVerificationGas: BigInt(rpcOp.preVerificationGas ?? "0x0"),
                maxFeePerGas: BigInt(rpcOp.maxFeePerGas ?? "0x0"),
                maxPriorityFeePerGas: BigInt(rpcOp.maxPriorityFeePerGas ?? "0x0"),
                paymaster: rpcOp.paymaster as Hex | undefined,
                paymasterVerificationGasLimit: rpcOp.paymasterVerificationGasLimit
                  ? BigInt(rpcOp.paymasterVerificationGasLimit)
                  : undefined,
                paymasterPostOpGasLimit: rpcOp.paymasterPostOpGasLimit
                  ? BigInt(rpcOp.paymasterPostOpGasLimit)
                  : undefined,
                paymasterData: rpcOp.paymasterData as Hex | undefined,
                signature: rpcOp.signature as Hex,
              },
            });
            submittedOps.push({ op: rpcOp, entryPoint: ep, hash });
            return reply(hash);
          }
          case "eth_getUserOperationReceipt": {
            const [hash] = body.params as [string];
            const found = submittedOps.find(
              (s) => s.hash.toLowerCase() === hash.toLowerCase(),
            );
            if (!found) return reply(null);
            return reply({
              userOpHash: found.hash,
              entryPoint: found.entryPoint,
              sender: found.op.sender,
              nonce: found.op.nonce,
              success: receiptSuccess,
              actualGasCost: "0x" + MOCK_ACTUAL_GAS_COST.toString(16),
              actualGasUsed: "0x" + MOCK_ACTUAL_GAS_USED.toString(16),
              logs: [],
              receipt: {
                transactionHash: MOCK_TX_HASH,
                blockNumber: "0x2a",
                status: "0x1", // outer bundle succeeded even if individual userOp failed!
              },
            });
          }
          default:
            return reply(null);
        }
      },
    });

    try {
      const secrets = makeMemorySecrets();
      const session = zerodevProviderPlugin.connect({
        config: {
          projectId: "proj-test",
          bundlerRpc: `http://127.0.0.1:${server.port}`,
          rpcUrl: `http://127.0.0.1:${server.port}`,
          sponsor: "off",
          chains: "eip155:84532",
        },
        secrets,
      });

      const account = await session.createAddress({
        chainType: "eip155",
        label: "orb-zerodev-1",
        idempotencyKey: "orb-zerodev-idem-1",
        chain: "eip155:84532",
      });
      expect(account.accountType).toBe("smart-4337");
      expect(account.address).toMatch(/^0x[0-9a-fA-F]{40}$/);

      // Idempotency check
      const sameAccount = await session.createAddress({
        chainType: "eip155",
        label: "orb-zerodev-1",
        idempotencyKey: "orb-zerodev-idem-1",
        chain: "eip155:84532",
      });
      expect(sameAccount.address).toBe(account.address);

      const store = createInMemoryPipelineStore();
      let handleIdPersistedBeforeSubmit: string | undefined;
      let submittedCountAtPrepare = -1;

      const action: ActionContext = {
        actionId: "act-zd-1",
        state: "sent",
        orbId: 7,
        sectorMode: "live",
        releaseHash: "rel-1",
        trustedReleaseHash: "rel-1",
        inDoorInvocation: true,
        limits: {
          inAsset: TOKEN_IN,
          outAsset: TOKEN_OUT,
          maxIn: 1_000_000n,
          minOut: 900_000n,
        },
      };

      const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
      const OTHER = "0x0000000000000000000000009999999999999999999999999999999999999999";
      const padAddr = (addr: string) => `0x${addr.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
      const padAmt = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`;

      const pipeline = createSigningPipeline({
        getAction: (id) => (id === action.actionId ? action : null),
        getKillLevel: () => "none",
        provider: session,
        store,
        node: () => ({
          url: `http://127.0.0.1:${server.port}`,
          fetch: (async (url: string | URL | Request, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body ?? "{}")) as { id: number; method: string };
            if (body.method === "eth_simulateV1") {
              return new Response(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: body.id,
                  result: [
                    {
                      calls: [
                        {
                          status: "0x1",
                          logs: [
                            { address: TOKEN_IN, topics: [TRANSFER_TOPIC, padAddr(account.address), OTHER], data: padAmt(1_000_000n) },
                            { address: TOKEN_OUT, topics: [TRANSFER_TOPIC, OTHER, padAddr(account.address)], data: padAmt(950_000n) },
                          ],
                        },
                      ],
                    },
                  ],
                }),
                { headers: { "content-type": "application/json" } },
              );
            }
            return fetch(url, init);
          }) as typeof fetch,
        }),
        onAfterPrepare: (intent) => {
          handleIdPersistedBeforeSubmit = intent.handleId;
          submittedCountAtPrepare = submittedOps.length;
        },
      });

      const outcome = await pipeline.sign({
        actionId: action.actionId,
        account,
        accountId: "acc-zd-1",
        chain: "eip155:84532",
        calls: [
          { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_000_000n) },
          { to: ROUTER, data: "0xdeadbeef" },
        ],
        allowedContracts: [TOKEN_IN, ROUTER],
        checkContract: CHECK_CONTRACT,
        sponsor: "zerodev-paymaster",
      });

      // Verify prepare persisted userOpHash BEFORE eth_sendUserOperation was called
      expect(submittedCountAtPrepare).toBe(0);
      expect(handleIdPersistedBeforeSubmit).toMatch(/^0x[0-9a-fA-F]{64}$/);
      expect(submittedOps.length).toBe(1);
      expect(outcome.handleId).toBe(handleIdPersistedBeforeSubmit!);
      expect(outcome.txHash).toBe(MOCK_TX_HASH);
      expect(outcome.status.state).toBe("confirmed");

      // Verify journal recorded actualGasCost + sponsor
      expect(store.journal.length).toBe(1);
      expect(store.journal[0]!.txHash).toBe(MOCK_TX_HASH);
      expect(store.journal[0]!.feeWei).toBe(MOCK_ACTUAL_GAS_COST);
      expect(store.journal[0]!.sponsor).toBe("zerodev-paymaster");

      // Verify individual UserOp failure is reported as "failed" even when outer bundle receipt status is 0x1
      receiptSuccess = false;
      const failedStatus = await session.status(outcome.handleId, "eip155:84532");
      expect(failedStatus.state).toBe("failed");
      expect(failedStatus.txHash).toBe(MOCK_TX_HASH);
    } finally {
      server.stop(true);
    }
  });
});
