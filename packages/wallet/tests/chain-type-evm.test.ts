import { describe, expect, test } from "bun:test";
import type { AccountRef, Call, Hex } from "../src/provider";
import {
  chainTypeOf,
  encodeAssertAllowanceZeroCall,
  encodeAssertMinDeltaCall,
  encodeErc20Approve,
  encodeSnapshotCall,
  evm,
  WalletSignRefused,
  type SwapLimits,
} from "../src/chain-types";

const ROUTER: Hex = "0x1111111111111111111111111111111111111111";
const TOKEN_IN: Hex = "0x2222222222222222222222222222222222222222";
const TOKEN_OUT: Hex = "0x3333333333333333333333333333333333333333";
const CHECK: Hex = "0x4444444444444444444444444444444444444444";
const EVIL: Hex = "0x9999999999999999999999999999999999999999";

const LIMITS: SwapLimits = {
  inAsset: TOKEN_IN,
  outAsset: TOKEN_OUT,
  maxIn: 1_000n,
  minOut: 500n,
};

const ALLOWED: readonly Hex[] = [ROUTER, TOKEN_IN, TOKEN_OUT];

function expectRefused(fn: () => void, code: string) {
  let caught: unknown = null;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(WalletSignRefused);
  expect((caught as WalletSignRefused).code).toBe(code);
}

describe("chain-types/evm", () => {
  test("parseAddress & formatAddress: rejects bad hex and EIP-55 checksums lowercase input", () => {
    expect(() => evm.parseAddress("not-an-address")).toThrow();
    expect(() => evm.parseAddress("0x1234")).toThrow();
    expect(() => evm.parseAddress("0x" + "g".repeat(40))).toThrow();

    const lower = "0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029";
    const checksummed = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
    expect(evm.parseAddress(lower)).toBe(checksummed);
    expect(evm.formatAddress(lower)).toBe(checksummed);
  });

  test("assetOf & assetName: round-trip native and erc20 in host spelling", () => {
    const native = evm.assetOf("native:eip155:177");
    expect(native).toEqual({ network: "eip155:177", kind: "native" });
    expect(evm.assetName(native!)).toBe("native:eip155:177");

    // Case-insensitive prefix
    expect(evm.assetOf("NATIVE:eip155:177")).toEqual({ network: "eip155:177", kind: "native" });

    // Lowercase ERC-20 address normalizes to EIP-55 checksum
    const lowerUsdt = "0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029";
    const checksumUsdt = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
    const token = evm.assetOf(`erc20:eip155:177:${lowerUsdt}`);
    expect(token).toEqual({ network: "eip155:177", kind: "token", address: checksumUsdt });
    expect(evm.assetName(token!)).toBe(`erc20:eip155:177:${checksumUsdt}`);

    // Zero address resolves to native
    expect(evm.assetOf("erc20:eip155:177:0x0000000000000000000000000000000000000000")).toEqual({
      network: "eip155:177",
      kind: "native",
    });

    // Non-eip155 namespace returns null
    expect(evm.assetOf("native:solana:mainnet")).toBeNull();
    expect(evm.assetOf("spl:solana:mainnet:So11111111111111111111111111111111111111112")).toBeNull();
  });

  test("check() enforces sign.contracts, batch-only approvals, and max_in", () => {
    const swapCall: Call = { to: ROUTER, data: "0xdeadbeef", value: 0n };
    const approveCall: Call = { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_000n), value: 0n };

    // Valid batch
    const checked = evm.check({ payload: [approveCall, swapCall], limits: LIMITS, allowedContracts: ALLOWED });
    expect(checked.payload).toHaveLength(2);

    // Unallowed target
    expectRefused(
      () => evm.check({ payload: [{ to: EVIL, data: "0x", value: 0n }], limits: LIMITS, allowedContracts: ALLOWED }),
      "contract_not_allowed",
    );

    // Unallowed approval spender
    expectRefused(
      () =>
        evm.check({
          payload: [{ to: TOKEN_IN, data: encodeErc20Approve(EVIL, 100n), value: 0n }, swapCall],
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "spender_not_allowed",
    );

    // Standalone approve
    expectRefused(
      () => evm.check({ payload: [approveCall], limits: LIMITS, allowedContracts: ALLOWED }),
      "standalone_approve",
    );

    // Approval exceeds max_in
    expectRefused(
      () =>
        evm.check({
          payload: [{ to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_001n), value: 0n }, swapCall],
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "approval_exceeds_max_in",
    );
  });

  test("guard() wraps calls with snapshot, approve(0), assertAllowanceZero, and assertMinDelta", () => {
    const approveCall: Call = { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1_000n), value: 0n };
    const swapCall: Call = { to: ROUTER, data: "0xdeadbeef", value: 0n };
    const checked = evm.check({ payload: [approveCall, swapCall], limits: LIMITS, allowedContracts: ALLOWED });

    const wrapped = evm.guard({
      payload: [approveCall, swapCall],
      limits: LIMITS,
      checked,
      settings: { checkContract: CHECK },
    });

    expect(wrapped).toEqual([
      { to: CHECK, data: encodeSnapshotCall(TOKEN_OUT), value: 0n },
      approveCall,
      swapCall,
      { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 0n), value: 0n },
      { to: CHECK, data: encodeAssertAllowanceZeroCall(TOKEN_IN, ROUTER), value: 0n },
      { to: CHECK, data: encodeAssertMinDeltaCall(TOKEN_OUT, 500n), value: 0n },
    ]);
  });

  test("verify() enforces outflows, inflows, and approval events", () => {
    // Valid simulation
    evm.verify({
      sim: {
        ok: true,
        outflows: { [TOKEN_IN]: 1_000n },
        inflows: { [TOKEN_OUT]: 500n },
        approvals: [{ token: TOKEN_IN, spender: ROUTER, amount: 1_000n, kind: "Approval" }],
      },
      limits: LIMITS,
      allowedContracts: ALLOWED,
    });

    // Unexpected outflow
    expectRefused(
      () =>
        evm.verify({
          sim: { ok: true, outflows: { [EVIL]: 1n }, inflows: { [TOKEN_OUT]: 500n } },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "unexpected_outflow",
    );

    // Outflow exceeds max_in
    expectRefused(
      () =>
        evm.verify({
          sim: { ok: true, outflows: { [TOKEN_IN]: 1_001n }, inflows: { [TOKEN_OUT]: 500n } },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "outflow_exceeds_max_in",
    );

    // Unexpected inflow
    expectRefused(
      () =>
        evm.verify({
          sim: { ok: true, outflows: { [TOKEN_IN]: 1_000n }, inflows: { [EVIL]: 1n, [TOKEN_OUT]: 500n } },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "unexpected_inflow",
    );

    // Inflow below min_out
    expectRefused(
      () =>
        evm.verify({
          sim: { ok: true, outflows: { [TOKEN_IN]: 1_000n }, inflows: { [TOKEN_OUT]: 499n } },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "inflow_below_min_out",
    );

    // Unallowed approval event
    expectRefused(
      () =>
        evm.verify({
          sim: {
            ok: true,
            outflows: { [TOKEN_IN]: 1_000n },
            inflows: { [TOKEN_OUT]: 500n },
            approvals: [{ token: TOKEN_IN, spender: EVIL, amount: 100n, kind: "Approval" }],
          },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "approval_event_unallowed",
    );

    // Approval event exceeds max_in
    expectRefused(
      () =>
        evm.verify({
          sim: {
            ok: true,
            outflows: { [TOKEN_IN]: 1_000n },
            inflows: { [TOKEN_OUT]: 500n },
            approvals: [{ token: TOKEN_IN, spender: ROUTER, amount: 1_001n, kind: "Approval" }],
          },
          limits: LIMITS,
          allowedContracts: ALLOWED,
        }),
      "approval_event_exceeds_max_in",
    );

    expect(chainTypeOf("eip155:177")).toBe(evm);
  });

  test("buildTransfer builds native and ERC-20 transfer calls", () => {
    const nativeCalls = evm.buildTransfer({
      asset: { network: "eip155:177", kind: "native" },
      to: ROUTER,
      amount: 1_000_000n,
    });
    expect(nativeCalls).toEqual([{ to: ROUTER, data: "0x", value: 1_000_000n }]);

    const erc20Calls = evm.buildTransfer({
      asset: { network: "eip155:177", kind: "token", address: TOKEN_IN },
      to: ROUTER,
      amount: 250n,
    });
    expect(erc20Calls).toHaveLength(1);
    expect(erc20Calls[0]!.to).toBe(TOKEN_IN);
    expect(erc20Calls[0]!.value).toBe(0n);
    expect(erc20Calls[0]!.data?.startsWith("0xa9059cbb")).toBe(true);
  });

  test("balanceOf, decimalsOf, and submit talk to the node via one JSON-RPC helper", async () => {
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { id?: number; method?: string; params?: unknown[] };
        if (body.method === "eth_getBalance") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0xde0b6b3a7640000" }); // 1e18
        }
        if (body.method === "eth_call") {
          const [callObj] = (body.params ?? []) as [{ data?: string; to?: string }];
          if (callObj?.data?.startsWith("0x70a08231")) {
            return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x" + (500_000n).toString(16).padStart(64, "0") });
          }
          if (callObj?.data === "0x313ce567") {
            if (callObj.to?.toLowerCase() === EVIL.toLowerCase()) {
              return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, error: { code: -32000, message: "revert" } });
            }
            return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x" + (6).toString(16).padStart(64, "0") });
          }
        }
        if (body.method === "eth_sendRawTransaction") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x" + "ab".repeat(32) });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
      },
    });
    const node = { url: `http://127.0.0.1:${server.port}` };
    try {
      expect(await evm.balanceOf({ node, asset: { network: "eip155:177", kind: "native" }, owner: ROUTER })).toBe(10n ** 18n);
      expect(await evm.balanceOf({ node, asset: { network: "eip155:177", kind: "token", address: TOKEN_IN }, owner: ROUTER })).toBe(500_000n);

      expect(await evm.decimalsOf({ node, asset: { network: "eip155:177", kind: "native" } })).toBe(18);
      expect(await evm.decimalsOf({ node, asset: { network: "eip155:177", kind: "token", address: TOKEN_IN } })).toBe(6);
      expect(await evm.decimalsOf({ node, asset: { network: "eip155:177", kind: "token", address: EVIL }, explicitDecimals: 8 })).toBe(8);
      await expect(evm.decimalsOf({ node, asset: { network: "eip155:177", kind: "token", address: EVIL } })).rejects.toThrow(/could not read ERC-20 decimals/);

      const txHash = await evm.submit({ node, signedBytes: "0x02f8" });
      expect(txHash).toBe("0x" + "ab".repeat(32));
    } finally {
      server.stop(true);
    }
  });

  test("status & resend match host sign-handler semantics (pending, confirmed+l1Fee, resend, node refusal)", async () => {
    const TX_OK = ("0x" + "11".repeat(32)) as Hex;
    const TX_RESEND = ("0x" + "22".repeat(32)) as Hex;
    const TX_REFUSED = ("0x" + "33".repeat(32)) as Hex;
    let resentCount = 0;

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { id?: number; method?: string; params?: unknown[] };
        if (body.method === "eth_getTransactionReceipt") {
          const [hash] = (body.params ?? []) as [string];
          if (hash === TX_OK) {
            return Response.json({
              jsonrpc: "2.0",
              id: body.id ?? 1,
              result: {
                status: "0x1",
                transactionHash: TX_OK,
                blockHash: "0x" + "aa".repeat(32),
                blockNumber: "0x10",
                gasUsed: "0x5208",
                effectiveGasPrice: "0x3b9aca00",
                l1Fee: "0x64",
                logs: [],
              },
            });
          }
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
        }
        if (body.method === "eth_getTransactionByHash") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
        }
        if (body.method === "eth_sendRawTransaction") {
          const [bytes] = (body.params ?? []) as [string];
          if (bytes === "0xbad") {
            return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, error: { code: -32000, message: "nonce too low" } });
          }
          resentCount++;
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: TX_RESEND });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
      },
    });
    const node = { url: `http://127.0.0.1:${server.port}` };
    try {
      const okRes = await evm.status({ node, handle: TX_OK });
      expect(okRes.status.state).toBe("confirmed");
      expect(okRes.status.gasUsed).toBe(21_000n);
      expect(okRes.status.effectiveGasPrice).toBe(1_000_000_000n);
      expect(okRes.status.l1Fee).toBe(100n);
      expect(okRes.receipt?.status).toBe("0x1");

      const resendRes = await evm.resend({ node, handle: TX_RESEND, signedBytes: "0xgood" });
      expect(resendRes.status.state).toBe("pending");
      expect(resentCount).toBe(1);

      const refusedRes = await evm.resend({ node, handle: TX_REFUSED, signedBytes: "0xbad" });
      expect(refusedRes.status.state).toBe("failed");
      expect(refusedRes.status.detail).toContain("the node refused it:");
    } finally {
      server.stop(true);
    }
  });

  test("simulate decodes eth_simulateV1 Transfer/Approval logs and applies 7702 stateOverrides; checkNetwork validates chainId & EIP-3085", async () => {
    const ACCOUNT_ADDR: Hex = "0x5555555555555555555555555555555555555555";
    const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    let sawOverride = false;

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { id?: number; method?: string; params?: any[] };
        if (body.method === "eth_getCode") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x" });
        }
        if (body.method === "eth_chainId") {
          return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0xb1" }); // 177
        }
        if (body.method === "eth_simulateV1") {
          const bsc = body.params?.[0]?.blockStateCalls?.[0];
          if (bsc?.stateOverrides?.[ACCOUNT_ADDR]?.code) sawOverride = true;
          return Response.json({
            jsonrpc: "2.0",
            id: body.id ?? 1,
            result: [
              {
                calls: [
                  {
                    status: "0x1",
                    logs: [
                      {
                        address: TOKEN_IN,
                        topics: [
                          TRANSFER_TOPIC,
                          "0x" + ACCOUNT_ADDR.slice(2).padStart(64, "0"),
                          "0x" + ROUTER.slice(2).padStart(64, "0"),
                        ],
                        data: "0x" + (1_000n).toString(16).padStart(64, "0"),
                      },
                      {
                        address: TOKEN_OUT,
                        topics: [
                          TRANSFER_TOPIC,
                          "0x" + ROUTER.slice(2).padStart(64, "0"),
                          "0x" + ACCOUNT_ADDR.slice(2).padStart(64, "0"),
                        ],
                        data: "0x" + (500n).toString(16).padStart(64, "0"),
                      },
                    ],
                  },
                ],
              },
            ],
          });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
      },
    });
    const node = { url: `http://127.0.0.1:${server.port}` };
    try {
      const sim = await evm.simulate({
        node,
        account: { providerRef: "ref-1", address: ACCOUNT_ADDR, family: "eip155", accountType: "eip7702" },
        payload: [{ to: ROUTER, data: "0xdeadbeef", value: 0n }],
        guard: { delegateContract: CHECK },
      });
      expect(sawOverride).toBe(true);
      expect(sim.ok).toBe(true);
      expect(sim.outflows[TOKEN_IN.toLowerCase()]).toBe(1_000n);
      expect(sim.inflows[TOKEN_OUT.toLowerCase()]).toBe(500n);

      // checkNetwork: matching chainId -> ok
      const netOk = await evm.checkNetwork({
        node,
        network: "eip155:177",
        nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
        explorerUrl: "https://hashkey.blockscout.com",
      });
      expect(netOk.ok).toBe(true);
      expect(netOk.chainId).toBe(177);

      // checkNetwork: mismatched chainId -> ok: false
      const netMismatch = await evm.checkNetwork({ node, network: "eip155:1" });
      expect(netMismatch.ok).toBe(false);
      expect(netMismatch.detail).toContain("chainId mismatch");

      // checkNetwork: invalid explorerUrl -> ok: false
      const netBadUrl = await evm.checkNetwork({ node, network: "eip155:177", explorerUrl: "not-a-url" });
      expect(netBadUrl.ok).toBe(false);
      expect(netBadUrl.detail).toContain("invalid explorerUrl");
    } finally {
      server.stop(true);
    }
  });

  test("build() skips EIP-7702 authorizationList when eth_getCode already matches 0xef0100 || delegate", async () => {
    const DELEGATE: Hex = "0x5555555555555555555555555555555555555555";
    const ACCT: AccountRef = {
      providerRef: "e-7702",
      address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      family: "eip155",
      accountType: "eip7702",
    };
    let delegated = false;
    const node = {
      url: "http://stub.local",
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { id: number; method: string };
        const result =
          body.method === "eth_getCode"
            ? delegated
              ? `0xef0100${DELEGATE.slice(2)}`
              : "0x"
            : null;
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    };

    // First send (undelegated): attaches authorizationList (eip7702)
    const first = await evm.build({
      node,
      account: ACCT,
      network: "eip155:31337",
      payload: [{ to: ROUTER, data: "0x12345678", value: 0n }],
      nonce: 4,
      authorization: [{ chainId: 31337, address: DELEGATE, nonce: 5 }],
    });
    expect(first.type).toBe("eip7702");
    expect(first.authorizationList).toHaveLength(1);

    // Second send (already delegated): omits authorizationList (eip1559), using only 1 nonce
    delegated = true;
    const second = await evm.build({
      node,
      account: ACCT,
      network: "eip155:31337",
      payload: [{ to: ROUTER, data: "0x12345678", value: 0n }],
      nonce: 6,
      authorization: [{ chainId: 31337, address: DELEGATE, nonce: 7 }],
    });
    expect(second.type).toBe("eip1559");
    expect(second.authorizationList).toBeUndefined();
    expect(second.nonce).toBe(6);
  });
});
