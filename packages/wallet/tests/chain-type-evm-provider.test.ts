import { describe, expect, test } from "bun:test";
import {
  createInvocationRegistry,
  encodeErc20Approve,
  evm,
  type Caip2,
  type EvmWalletProvider,
  type WalletScopeContext,
} from "../src";

const ORB_ADDRESS = "0x1111111111111111111111111111111111111111" as const;
const ROUTER_ADDRESS = "0x56d15cF00b5D853D6eE4CbB1463E6DAD2899fBf5" as const;
const WHSK_ADDRESS = "0xB210D2120d57b758EE163cFfb43e73728c471Cf1" as const;
const TRUSTED_SCOPE: WalletScopeContext = {
  orb_id: 7,
  release_hash: "sha256:trusted-release-abc",
  thread: "hsk-chain",
};
const UNTRUSTED_SCOPE: WalletScopeContext = {
  orb_id: 7,
  release_hash: "sha256:untrusted-release-xyz",
  thread: "hsk-chain",
};

function makeHarness(opts: {
  sponsored?: boolean;
  network?: Caip2;
  proposeNetwork?: (input: { orbId: number; network: Caip2 }) => Promise<"approved" | "proposed">;
} = {}) {
  const network: Caip2 = opts.network ?? "eip155:177";
  const invocations = createInvocationRegistry();
  const rpcCalls: { chainId: number; method: string; params: unknown[] }[] = [];
  const signCalls: { actionId: string; kind: string; callsCount?: number; chainId: number; requestId?: string }[] = [];

  let receiptToReturn: {
    logs: unknown[];
    status: string;
    blockHash: string;
    blockNumber: string;
    gasUsed: string;
    transactionHash: string;
  } | null = {
    logs: [],
    status: "0x1",
    blockHash: "0x" + "11".repeat(32),
    blockNumber: "0x2a",
    gasUsed: "0x186a0",
    transactionHash: "0x" + "ab".repeat(32),
  };

  const provider: EvmWalletProvider = evm.provider!({
    network,
    deps: {
      isTrustedRelease: (scope) => scope.release_hash === TRUSTED_SCOPE.release_hash,
      getAccount: (orbId) =>
        orbId === 7 ? { address: ORB_ADDRESS, sponsored: opts.sponsored ?? false } : null,
      invocations,
      allowedTypedDataTypes: new Set<string>(),
      proposeNetwork: opts.proposeNetwork,
      rpcCall: async (chainId, method, params) => {
        rpcCalls.push({ chainId, method, params });
        if (method === "eth_getBalance") return "0xde0b6b3a7640000";
        if (method === "eth_estimateGas") return "0x5208";
        if (method === "eth_getTransactionReceipt") return receiptToReturn;
        return "0x0";
      },
      signHandler: async (ctx, req) => {
        signCalls.push({
          actionId: ctx.actionId,
          kind: req.kind,
          callsCount: req.kind === "send_calls" ? req.calls.length : undefined,
          chainId: ctx.chainId,
          requestId: req.kind === "send_calls" ? req.requestId : undefined,
        });
        if (req.kind === "send_calls") {
          return {
            batchId: req.requestId ?? "0xbatch0001",
            txHash: "0x" + "ab".repeat(32),
          };
        }
        if (req.kind === "send_transaction") {
          return { txHash: "0x" + "cd".repeat(32) };
        }
        return { signature: "0x" + "ef".repeat(65) };
      },
    },
  });

  function makeEnvWallet(scope: WalletScopeContext, invocationId: string | null) {
    return {
      async request(args: { method: string; params?: unknown }, explicitInvocation?: string) {
        const res = await provider.handle(scope, args, explicitInvocation ?? invocationId);
        if ("error" in res) {
          const err = new Error(res.error.message) as Error & { code?: number };
          err.code = res.error.code;
          throw err;
        }
        return res.result;
      },
    };
  }

  return {
    invocations,
    provider,
    rpcCalls,
    signCalls,
    makeEnvWallet,
    setReceipt: (r: typeof receiptToReturn) => {
      receiptToReturn = r;
    },
  };
}

describe("12.3k M1: chain-types/evm/provider (ported from wallet-binding.test.ts)", () => {
  test("1. approve + swap via wallet_sendCalls and wallet_getCallsStatus", async () => {
    const { invocations, signCalls, makeEnvWallet } = makeHarness();
    const invId = invocations.register(TRUSTED_SCOPE.orb_id, "act_swap_01", TRUSTED_SCOPE.release_hash);
    const eip1193 = makeEnvWallet(TRUSTED_SCOPE, invId);

    const [addr] = (await eip1193.request({ method: "eth_accounts" })) as string[];
    expect(addr).toBe(ORB_ADDRESS);
    expect(Number.parseInt(String(await eip1193.request({ method: "eth_chainId" })), 16)).toBe(177);

    const approveData = encodeErc20Approve(ROUTER_ADDRESS, 1_000_000n);
    const swapData = "0x04e45aaf" + "00".repeat(32);

    const result = (await eip1193.request({
      method: "wallet_sendCalls",
      params: [
        {
          version: "2.0.0",
          chainId: "0xb1",
          from: addr,
          calls: [
            { to: WHSK_ADDRESS, data: approveData, value: "0x0" },
            { to: ROUTER_ADDRESS, data: swapData, value: "0x0" },
          ],
        },
      ],
    })) as { id: string };

    expect(result.id).toBe("0xbatch0001");
    expect(signCalls).toEqual([{ actionId: "act_swap_01", kind: "send_calls", callsCount: 2, chainId: 177 }]);

    const status = (await eip1193.request({
      method: "wallet_getCallsStatus",
      params: [result.id],
    })) as { status: number; receipts: { status: string; transactionHash: string }[] };
    expect(status.status).toBe(200);
    expect(status.receipts[0]?.status).toBe("0x1");
  });

  test("2. eth_sign, eth_signTransaction, eth_decrypt, wallet_switchEthereumChain return 4200", async () => {
    const { invocations, makeEnvWallet } = makeHarness();
    const invId = invocations.register(TRUSTED_SCOPE.orb_id, "act_refused_02", TRUSTED_SCOPE.release_hash);
    const eip1193 = makeEnvWallet(TRUSTED_SCOPE, invId);

    for (const method of ["eth_sign", "eth_signTransaction", "eth_decrypt", "wallet_switchEthereumChain"]) {
      let caught: (Error & { code?: number }) | null = null;
      try {
        await eip1193.request({ method, params: [] });
      } catch (err) {
        caught = err as Error & { code?: number };
      }
      expect(caught).not.toBeNull();
      expect(caught?.code).toBe(4200);
    }
  });

  test("3. standalone approve is refused with exact guidance message", async () => {
    const { invocations, makeEnvWallet } = makeHarness();
    const invId = invocations.register(TRUSTED_SCOPE.orb_id, "act_approve_03", TRUSTED_SCOPE.release_hash);
    const eip1193 = makeEnvWallet(TRUSTED_SCOPE, invId);

    const approveData = encodeErc20Approve(ROUTER_ADDRESS, 1_000_000n);

    await expect(
      eip1193.request({
        method: "wallet_sendCalls",
        params: [{ calls: [{ to: WHSK_ADDRESS, data: approveData, value: "0x0" }] }],
      }),
    ).rejects.toThrow("send it with its swap in one wallet_sendCalls");

    await expect(
      eip1193.request({
        method: "eth_sendTransaction",
        params: [{ to: WHSK_ADDRESS, data: approveData, value: "0x0" }],
      }),
    ).rejects.toThrow("send it with its swap in one wallet_sendCalls");
  });

  test("4. wallet_sendCalls after door call ended returns 4100, while reads and wallet_getCallsStatus succeed", async () => {
    const { invocations, makeEnvWallet } = makeHarness();
    const invId = invocations.register(TRUSTED_SCOPE.orb_id, "act_lifecycle_04", TRUSTED_SCOPE.release_hash);
    const eip1193 = makeEnvWallet(TRUSTED_SCOPE, invId);

    const { id: batchId } = (await eip1193.request({
      method: "wallet_sendCalls",
      params: [{ calls: [{ to: ROUTER_ADDRESS, data: "0x04e45aaf", value: "0x1" }] }],
    })) as { id: string };

    invocations.delete(TRUSTED_SCOPE.orb_id, invId);

    let caught: (Error & { code?: number }) | null = null;
    try {
      await eip1193.request({
        method: "wallet_sendCalls",
        params: [{ calls: [{ to: ROUTER_ADDRESS, data: "0x04e45aaf", value: "0x1" }] }],
      });
    } catch (err) {
      caught = err as Error & { code?: number };
    }
    expect(caught?.code).toBe(4100);

    const balance = await eip1193.request({ method: "eth_getBalance", params: [ORB_ADDRESS, "latest"] });
    expect(balance).toBe("0xde0b6b3a7640000");

    const status = (await eip1193.request({ method: "wallet_getCallsStatus", params: [batchId] })) as { status: number };
    expect(status.status).toBe(200);
  });

  test("5. untrusted release gets 4100 for both reads and writes", async () => {
    const { makeEnvWallet } = makeHarness();
    const eip1193 = makeEnvWallet(UNTRUSTED_SCOPE, null);

    for (const method of ["eth_chainId", "eth_getBalance", "wallet_sendCalls"]) {
      let caught: (Error & { code?: number }) | null = null;
      try {
        await eip1193.request({ method, params: [] });
      } catch (err) {
        caught = err as Error & { code?: number };
      }
      expect(caught?.code).toBe(4100);
    }
  });

  test("6. eth_estimateGas injects balance stateOverride when account is gas-sponsored", async () => {
    const { rpcCalls, makeEnvWallet } = makeHarness({ sponsored: true });
    const eip1193 = makeEnvWallet(TRUSTED_SCOPE, null);

    const gas = await eip1193.request({
      method: "eth_estimateGas",
      params: [{ from: ORB_ADDRESS, to: ROUTER_ADDRESS, data: "0x04e45aaf" }],
    });
    expect(gas).toBe("0x5208");
    expect(rpcCalls).toHaveLength(1);
    const override = rpcCalls[0]?.params[2] as Record<string, { balance?: string }>;
    expect(override?.[ORB_ADDRESS]?.balance).toBeDefined();
  });

  test("7. wallet_getCallsStatus returns 100 while receipt is null, then 200/500 with real receipt", async () => {
    const { invocations, makeEnvWallet, setReceipt } = makeHarness();
    const invId = invocations.register(TRUSTED_SCOPE.orb_id, "act_m3_1", TRUSTED_SCOPE.release_hash);
    const eip1193 = makeEnvWallet(TRUSTED_SCOPE, invId);

    setReceipt(null);
    const sent = (await eip1193.request({
      method: "wallet_sendCalls",
      params: [
        {
          version: "2.0.0",
          chainId: "0xb1",
          from: ORB_ADDRESS,
          calls: [{ to: ROUTER_ADDRESS, data: "0xdeadbeef", value: "0x0" }],
        },
      ],
    })) as { id: string };

    const pendingStatus = (await eip1193.request({
      method: "wallet_getCallsStatus",
      params: [sent.id],
    })) as { status: number; receipts: unknown[] };
    expect(pendingStatus.status).toBe(100);
    expect(pendingStatus.receipts).toEqual([]);

    setReceipt({
      logs: [],
      status: "0x0",
      blockHash: "0x" + "22".repeat(32),
      blockNumber: "0x2b",
      gasUsed: "0x15f90",
      transactionHash: "0x" + "ab".repeat(32),
    });
    const revertedStatus = (await eip1193.request({
      method: "wallet_getCallsStatus",
      params: [sent.id],
    })) as { status: number; receipts: Array<{ blockHash: string; gasUsed: string; status: string }> };
    expect(revertedStatus.status).toBe(500);
    expect(revertedStatus.receipts[0]?.blockHash).toBe("0x" + "22".repeat(32));
    expect(revertedStatus.receipts[0]?.gasUsed).toBe("0x15f90");
    expect(revertedStatus.receipts[0]?.status).toBe("0x0");
  });

  test("8. empty allowedTypedDataTypes refuses every eth_signTypedData_v4 request", async () => {
    const { invocations, makeEnvWallet } = makeHarness();
    const invId = invocations.register(TRUSTED_SCOPE.orb_id, "act_m3_2", TRUSTED_SCOPE.release_hash);
    const eip1193 = makeEnvWallet(TRUSTED_SCOPE, invId);

    await expect(
      eip1193.request({
        method: "eth_signTypedData_v4",
        params: [
          ORB_ADDRESS,
          JSON.stringify({
            types: { EIP712Domain: [], Permit: [{ name: "owner", type: "address" }] },
            primaryType: "Permit",
            domain: { name: "Test" },
            message: { owner: ORB_ADDRESS },
          }),
        ],
      }),
    ).rejects.toThrow(/unknown typed data primaryType Permit/i);
  });

  test("9. eth_chainId answers the provider's bound network chain id (Base eip155:8453 -> 0x2105)", async () => {
    const { makeEnvWallet } = makeHarness({ network: "eip155:8453" });
    const eip1193 = makeEnvWallet(TRUSTED_SCOPE, null);
    expect(await eip1193.request({ method: "eth_chainId" })).toBe("0x2105");
  });

  test("10. wallet_addEthereumChain: bad params -> -32602; approved -> null; proposed -> 4001", async () => {
    let outcome: "approved" | "proposed" = "proposed";
    const { makeEnvWallet } = makeHarness({
      proposeNetwork: async () => outcome,
    });
    const eip1193 = makeEnvWallet(TRUSTED_SCOPE, null);

    // Bad params (non-https rpcUrl) -> -32602
    let badErr: (Error & { code?: number }) | null = null;
    try {
      await eip1193.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: "0x2105",
            chainName: "Base",
            rpcUrls: ["http://insecure.example"],
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          },
        ],
      });
    } catch (err) {
      badErr = err as Error & { code?: number };
    }
    expect(badErr?.code).toBe(-32602);

    const validParams = {
      chainId: "0x2105",
      chainName: "Base",
      rpcUrls: ["https://mainnet.base.org"],
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      blockExplorerUrls: ["https://basescan.org"],
    };

    // Proposed -> 4001 with exact message
    let propErr: (Error & { code?: number }) | null = null;
    try {
      await eip1193.request({ method: "wallet_addEthereumChain", params: [validParams] });
    } catch (err) {
      propErr = err as Error & { code?: number };
    }
    expect(propErr?.code).toBe(4001);
    expect(propErr?.message).toBe("network eip155:8453 proposed; waiting for the owner's approval");

    // Approved -> resolves null
    outcome = "approved";
    const res = await eip1193.request({ method: "wallet_addEthereumChain", params: [validParams] });
    expect(res).toBeNull();
  });

  test("11. wallet_sendCalls caller-supplied id is validated, forwarded as requestId, returned as { id }, and accepted by wallet_getCallsStatus", async () => {
    const { invocations, makeEnvWallet, signCalls } = makeHarness();
    const inv = invocations.register(TRUSTED_SCOPE.orb_id, "act_reqid", TRUSTED_SCOPE.release_hash);
    const eip1193 = makeEnvWallet(TRUSTED_SCOPE, inv);

    const requestId = "agx:act_reqid:1";
    const sent = (await eip1193.request({
      method: "wallet_sendCalls",
      params: [
        {
          version: "2.0.0",
          id: requestId,
          chainId: "0xb1",
          from: ORB_ADDRESS,
          calls: [{ to: "0x1111111111111111111111111111111111111111", data: "0x1234" }],
        },
      ],
    })) as { id: string };

    expect(sent).toEqual({ id: requestId });
    expect(signCalls).toHaveLength(1);
    expect(signCalls[0]?.requestId).toBe(requestId);

    const status = (await eip1193.request({
      method: "wallet_getCallsStatus",
      params: [requestId],
    })) as { id: string; status: number };
    expect(status.id).toBe(requestId);
    expect(status.status).toBe(200);

    // Invalid id values -> -32602
    for (const badId of ["", 123, "x".repeat(257)]) {
      let err: (Error & { code?: number }) | null = null;
      try {
        await eip1193.request({
          method: "wallet_sendCalls",
          params: [
            {
              version: "2.0.0",
              id: badId,
              chainId: "0xb1",
              from: ORB_ADDRESS,
              calls: [{ to: "0x1111111111111111111111111111111111111111", data: "0x1234" }],
            },
          ],
        });
      } catch (e) {
        err = e as Error & { code?: number };
      }
      expect(err?.code).toBe(-32602);
    }
  });
});
