import { describe, expect, test } from "bun:test";
import {
  ARBITRUM_MAINNET,
  BASE_MAINNET,
  CALIBUR_CANONICAL_ADDRESS,
  DEFAULT_CHAINS,
  ETHEREUM_MAINNET,
  OPTIMISM_MAINNET,
  UNICHAIN_MAINNET,
  WalletSignRefused,
  createInMemoryPipelineStore,
  createSigningPipeline,
  decodeErc20Approve,
  encodeErc20Approve,
  evm,
  simulateEvmBatch,
  type Call,
  type Hex,
  type ProviderSession,
  type SwapLimits,
  type UnsignedEvmTx,
} from "../src";

const ROUTER: Hex = "0x1111111111111111111111111111111111111111";
const TOKEN_IN: Hex = "0x2222222222222222222222222222222222222222";
const TOKEN_OUT: Hex = "0x3333333333333333333333333333333333333333";
const OTHER_TOKEN: Hex = "0x4444444444444444444444444444444444444444";
const UNLISTED_SPENDER: Hex = "0x5555555555555555555555555555555555555555";
const CHECK_CONTRACT: Hex = "0x6666666666666666666666666666666666666666";
const ACCOUNT_ADDR: Hex = "0x7777777777777777777777777777777777777777";
const ZERO_ADDR: Hex = "0x0000000000000000000000000000000000000000";

const LIMITS: SwapLimits = {
  inAsset: TOKEN_IN,
  outAsset: TOKEN_OUT,
  maxIn: 1_000_000n,
  minOut: 900_000n,
};

function expectRefused(fn: () => unknown, expectedCode: string): void {
  try {
    fn();
    throw new Error(`Expected WalletSignRefused(${expectedCode}), but succeeded`);
  } catch (err) {
    expect(err).toBeInstanceOf(WalletSignRefused);
    expect((err as WalletSignRefused).code).toBe(expectedCode);
  }
}

describe("Decision 74: unlisted inAsset ERC-20 approve", () => {
  const swapCall: Call = { to: ROUTER, data: "0xdeadbeef", value: 0n };

  test("allows exact 68-byte approve on unlisted limits.inAsset when spender is allowed, value=0, amount<=maxIn, batch>=2", () => {
    const approveCall: Call = {
      to: TOKEN_IN,
      data: encodeErc20Approve(ROUTER, 1_000_000n),
      value: 0n,
    };
    const checked = evm.check({
      payload: [approveCall, swapCall],
      limits: LIMITS,
      allowedContracts: [ROUTER], // TOKEN_IN intentionally NOT in sign.contracts!
    });
    expect(checked.meta).toHaveLength(1);
    expect(checked.meta![0]!.token.toLowerCase()).toBe(TOKEN_IN.toLowerCase());
    expect(checked.meta![0]!.spender.toLowerCase()).toBe(ROUTER.toLowerCase());
    expect(checked.meta![0]!.amount).toBe(1_000_000n);

    // evm.guard() resets allowance to 0 and calls assertAllowanceZero on the unlisted token
    const guarded = evm.guard({
      payload: checked.payload,
      limits: LIMITS,
      checked,
      settings: { checkContract: CHECK_CONTRACT },
    });
    // [snapshot, approve(maxIn), swap, approve(0), assertAllowanceZero, assertMinDelta]
    expect(guarded).toHaveLength(6);
    expect(guarded[3]!.to.toLowerCase()).toBe(TOKEN_IN.toLowerCase());
    expect(guarded[3]!.data).toBe(encodeErc20Approve(ROUTER, 0n));
    expect(guarded[4]!.to.toLowerCase()).toBe(CHECK_CONTRACT.toLowerCase());
  });

  test("refuses approve on wrong (non-inAsset) unlisted token", () => {
    const wrongTokenApprove: Call = {
      to: OTHER_TOKEN,
      data: encodeErc20Approve(ROUTER, 100n),
      value: 0n,
    };
    expectRefused(
      () =>
        evm.check({
          payload: [wrongTokenApprove, swapCall],
          limits: LIMITS,
          allowedContracts: [ROUTER],
        }),
      "contract_not_allowed",
    );
  });

  test("refuses approve when limits.inAsset is native 0x0", () => {
    const zeroApprove: Call = {
      to: ZERO_ADDR,
      data: encodeErc20Approve(ROUTER, 100n),
      value: 0n,
    };
    expectRefused(
      () =>
        evm.check({
          payload: [zeroApprove, swapCall],
          limits: { ...LIMITS, inAsset: ZERO_ADDR },
          allowedContracts: [ROUTER],
        }),
      "contract_not_allowed",
    );
  });

  test("refuses non-zero native value on unlisted approve", () => {
    const valueApprove: Call = {
      to: TOKEN_IN,
      data: encodeErc20Approve(ROUTER, 100n),
      value: 1n,
    };
    expectRefused(
      () =>
        evm.check({
          payload: [valueApprove, swapCall],
          limits: LIMITS,
          allowedContracts: [ROUTER],
        }),
      "value_on_approve",
    );
  });

  test("refuses approve with trailing calldata (> 138 chars)", () => {
    const extraBytes = `${encodeErc20Approve(ROUTER, 100n)}00` as Hex;
    expect(extraBytes.length).toBe(140);
    expect(decodeErc20Approve({ to: TOKEN_IN, data: extraBytes, value: 0n })).toBeNull();
    expectRefused(
      () =>
        evm.check({
          payload: [{ to: TOKEN_IN, data: extraBytes, value: 0n }, swapCall],
          limits: LIMITS,
          allowedContracts: [ROUTER],
        }),
      "contract_not_allowed",
    );
  });

  test("refuses unlisted spender on unlisted inAsset approve", () => {
    const badSpender: Call = {
      to: TOKEN_IN,
      data: encodeErc20Approve(UNLISTED_SPENDER, 100n),
      value: 0n,
    };
    expectRefused(
      () =>
        evm.check({
          payload: [badSpender, swapCall],
          limits: LIMITS,
          allowedContracts: [ROUTER],
        }),
      "spender_not_allowed",
    );
  });

  test("refuses approval amount > limits.maxIn", () => {
    const tooMuch: Call = {
      to: TOKEN_IN,
      data: encodeErc20Approve(ROUTER, 1_000_001n),
      value: 0n,
    };
    expectRefused(
      () =>
        evm.check({
          payload: [tooMuch, swapCall],
          limits: LIMITS,
          allowedContracts: [ROUTER],
        }),
      "approval_exceeds_max_in",
    );
  });

  test("refuses standalone approve (batch length < 2)", () => {
    const standalone: Call = {
      to: TOKEN_IN,
      data: encodeErc20Approve(ROUTER, 100n),
      value: 0n,
    };
    expectRefused(
      () =>
        evm.check({
          payload: [standalone],
          limits: LIMITS,
          allowedContracts: [ROUTER],
        }),
      "standalone_approve",
    );
  });
});

describe("simulateEvmBatch gasUsed & pipeline buffered gasLimit", () => {
  const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const padAddr = (a: string) => `0x${a.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
  const padUint = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`;

  test("simulateEvmBatch sums gasUsed across callResults", async () => {
    const mockFetch = (async () =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: [
          {
            calls: [
              { status: "0x1", gasUsed: "0x30d40", logs: [] }, // 200,000
              { status: "0x1", gasUsed: "0x61a80", logs: [] }, // 400,000
            ],
          },
        ],
      })) as unknown as typeof fetch;

    const sim = await simulateEvmBatch({
      node: { url: "http://rpc.local", fetch: mockFetch },
      account: { providerRef: "r1", address: ACCOUNT_ADDR, family: "eip155", accountType: "eoa" },
      payload: [{ to: ROUTER, data: "0xdeadbeef", value: 0n }],
    });
    expect(sim.ok).toBe(true);
    expect(sim.gasUsed).toBe(600_000n);
  });

  test("pipeline passes buffered gasLimit (>500k without capping) into ct.build() when broadcastMode === 'host'", async () => {
    const capturedUnsigned: UnsignedEvmTx[] = [];
    const txHash: Hex = `0x${"ab".repeat(32)}`;
    const mockFetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
      if (body.method === "eth_simulateV1") {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id ?? 1,
          result: [
            {
              calls: [
                {
                  status: "0x1",
                  gasUsed: "0x927c0", // 600,000 gas (> 500k default!)
                  logs: [
                    { address: TOKEN_IN, topics: [TRANSFER_TOPIC, padAddr(ACCOUNT_ADDR), padAddr(ROUTER)], data: padUint(1_000_000n) },
                    { address: TOKEN_OUT, topics: [TRANSFER_TOPIC, padAddr(ROUTER), padAddr(ACCOUNT_ADDR)], data: padUint(950_000n) },
                  ],
                },
              ],
            },
          ],
        });
      }
      if (body.method === "eth_getTransactionCount") return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x1" });
      if (body.method === "eth_gasPrice") return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x3b9aca00" });
      if (body.method === "eth_maxPriorityFeePerGas") return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x3b9aca00" });
      if (body.method === "eth_sendRawTransaction") return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: txHash });
      if (body.method === "eth_getTransactionReceipt") {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id ?? 1,
          result: { status: "0x1", transactionHash: txHash, blockHash: txHash, blockNumber: "0x1", gasUsed: "0x927c0", logs: [] },
        });
      }
      return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
    }) as unknown as typeof fetch;

    const provider: ProviderSession = {
      descriptor: {
        id: "local-test",
        name: "Local Test",
        kinds: ["wallet"],
        chainTypes: { eip155: { accounts: ["eip7702"] } },
        custody: "local",
        export: "none",
        config: [],
        broadcastByChain: () => "host",
        capabilities: { atomicBatch: true, gasSponsorship: false, sessionKeys: false, signMessage: true, signTypedData: true },
      },
      async health() { return { ok: true, detail: "ok", latencyMs: 1 }; },
      async covers() { return { ok: true }; },
      async createAddress() { throw new Error("unused"); },
      async sign(_family, unsigned) {
        capturedUnsigned.push(unsigned as UnsignedEvmTx);
        return { id: txHash, signedBytes: "0x02f8" };
      },
      async status(id) { return { id, state: "confirmed", txHash }; },
    };

    const store = createInMemoryPipelineStore();
    const pipeline = createSigningPipeline({
      getAction: () => ({
        actionId: "act-gas-1",
        orbId: 1,
        sectorMode: "live",
        state: "sent",
        inDoorInvocation: true,
        releaseHash: "rel-1",
        trustedReleaseHash: "rel-1",
        limits: LIMITS,
      }),
      getKillLevel: () => "none",
      provider,
      store,
      node: () => ({ url: "http://rpc.local", fetch: mockFetch }),
    });

    await pipeline.sign({
      actionId: "act-gas-1",
      account: { providerRef: "r1", address: ACCOUNT_ADDR, family: "eip155", accountType: "eip7702" },
      accountId: "oa-1",
      chain: "eip155:8453",
      calls: [
        { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_000_000n), value: 0n },
        { to: ROUTER, data: "0xdeadbeef", value: 0n },
      ],
      allowedContracts: [ROUTER],
      checkContract: CHECK_CONTRACT,
      delegateContract: CALIBUR_CANONICAL_ADDRESS,
    });

    expect(capturedUnsigned).toHaveLength(1);
    // (600_000 * 13 / 10) + 60_000 (eip7702 auth) = 780_000 + 60_000 = 840_000n
    expect(capturedUnsigned[0]!.gas).toBe(840_000n);
  });
});

describe("DEFAULT_CHAINS exports", () => {
  test("includes Base, Arbitrum, Ethereum, Optimism, and Unichain with Calibur delegate", () => {
    const ids = DEFAULT_CHAINS.map((c) => c.caip2);
    expect(ids).toContain("eip155:8453");
    expect(ids).toContain("eip155:42161");
    expect(ids).toContain("eip155:1");
    expect(ids).toContain("eip155:10");
    expect(ids).toContain("eip155:130");
    for (const c of [BASE_MAINNET, ARBITRUM_MAINNET, ETHEREUM_MAINNET, OPTIMISM_MAINNET, UNICHAIN_MAINNET]) {
      expect(c.delegate).toBe(CALIBUR_CANONICAL_ADDRESS);
    }
  });
});
