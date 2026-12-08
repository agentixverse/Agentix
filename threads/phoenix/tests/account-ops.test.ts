import { describe, expect, test, mock } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { address } from "@solana/kit";

class MockSays extends Error {
  kind: "rate_limited" | "unauthorized" | "venue_down" | "refused";
  retry_after_ms?: number;
  constructor(
    message: string,
    opts?: { kind?: "rate_limited" | "unauthorized" | "venue_down" | "refused"; retry_after_ms?: number },
  ) {
    super(message);
    this.name = "Says";
    this.kind = opts?.kind ?? "refused";
    this.retry_after_ms = opts?.retry_after_ms;
  }
}

mock.module("agentix:thread", () => ({
  Says: MockSays,
}));

const {
  assertExplicitOwnerAuth,
  depositParentCollateral,
  onboardParentTrader,
  withdrawParentCollateral,
  WITHDRAWAL_FEE_NOTE,
} = await import("../src/account-ops");

import type {
  ActiveTraderBufferAddressArray,
  Authority,
  GlobalConfigurationAddress,
  GlobalTraderIndexAddressArray,
  LogAuthorityAddress,
  PerpAssetMapAddress,
  WithdrawQueueAddress,
} from "@/primitives/_addressTypes";
import {
  MAINNET_USDC_MINT,
  type ExchangeCatalog,
  type SolanaWalletClient,
} from "../src/phoenix";

const TEST_ORB = address("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU") as Authority;
const TEST_BLOCKHASH = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";
const TEST_WITHDRAW_QUEUE = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi") as WithdrawQueueAddress;

function makeTestCatalog(): ExchangeCatalog {
  return {
    asOf: Date.now(),
    live: true,
    globalConfigAddr: address("2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ") as GlobalConfigurationAddress,
    perpAssetMapAddr: address("5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1") as PerpAssetMapAddress,
    logAuthorityAddr: address("GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS") as LogAuthorityAddress,
    globalTraderIndex: [
      address("8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj"),
    ] as unknown as GlobalTraderIndexAddressArray,
    activeTraderBuffer: [
      address("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"),
    ] as unknown as ActiveTraderBufferAddressArray,
    quoteMint: MAINNET_USDC_MINT,
    quoteDecimals: 6,
    settleAsset: `spl:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:${MAINNET_USDC_MINT}`,
    settleAssetItem: {
      asset: `spl:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:${MAINNET_USDC_MINT}`,
      network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      logo: null,
    },
    markets: [],
    byTrackedAsset: new Map(),
    byAssetId: new Map(),
  };
}

interface MockWalletState {
  rpcCalls: Array<{ method: string; params?: unknown }>;
  signCalls: unknown[];
  signAndSendCalls: unknown[];
}

function makeMockProvider(opts?: {
  existingTraderBytes?: Uint8Array | null;
  signedTx?: unknown;
  sentSignature?: string;
}): { provider: SolanaWalletClient; state: MockWalletState } {
  const state: MockWalletState = {
    rpcCalls: [],
    signCalls: [],
    signAndSendCalls: [],
  };

  const provider: SolanaWalletClient = {
    address: TEST_ORB,
    async connect() {
      return [{ address: TEST_ORB }];
    },
    async request(args) {
      state.rpcCalls.push(args);
      if (args.method === "getAccountInfo") {
        if (opts?.existingTraderBytes) {
          const b64 = Buffer.from(opts.existingTraderBytes).toString("base64");
          return { value: { data: [b64, "base64"] } };
        }
        return { value: null };
      }
      if (args.method === "getLatestBlockhash") {
        return { value: { blockhash: TEST_BLOCKHASH, lastValidBlockHeight: 123456 } };
      }
      return { value: null };
    },
    async signTransactions(txs) {
      state.signCalls.push(...txs);
      return [opts?.signedTx ?? "SIGNED_TX_BASE64"];
    },
    async signAndSendTransactions(txs) {
      state.signAndSendCalls.push(...txs);
      return [opts?.sentSignature ?? "5mockSignature111111111111111111111111111111111"];
    },
  };

  return { provider, state };
}

describe("explicit owner authorization guard", () => {
  test("refuses when confirmed_by_owner is missing or false, or authorization_id is blank", () => {
    const invalidInputs = [
      undefined,
      null,
      {},
      { confirmed_by_owner: false, authorization_id: "auth-1" },
      { confirmed_by_owner: true, authorization_id: "" },
      { confirmed_by_owner: true, authorization_id: "   " },
      { confirmed_by_owner: true },
    ];

    for (const input of invalidInputs) {
      try {
        assertExplicitOwnerAuth(input, "test op");
        throw new Error("Expected assertExplicitOwnerAuth to throw");
      } catch (err) {
        expect(err).toBeInstanceOf(MockSays);
        expect((err as InstanceType<typeof MockSays>).kind).toBe("refused");
      }
    }
  });

  test("refuses all 3 ops with zero RPC/wallet/fetch calls when unauthorized", async () => {
    const catalog = makeTestCatalog();
    const { provider, state } = makeMockProvider();
    let fetchCalls = 0;
    const mockFetch = (async () => {
      fetchCalls++;
      return new Response("{}");
    }) as unknown as typeof fetch;

    await expect(
      onboardParentTrader(provider, TEST_ORB, {
        confirmed_by_owner: false,
        authorization_id: "auth-1",
        fetchImpl: mockFetch,
      }),
    ).rejects.toMatchObject({ kind: "refused" });

    await expect(
      depositParentCollateral(provider, catalog, TEST_ORB, {
        confirmed_by_owner: true,
        authorization_id: "  ",
        amount: "100",
      }),
    ).rejects.toMatchObject({ kind: "refused" });

    await expect(
      withdrawParentCollateral(provider, catalog, TEST_ORB, {
        confirmed_by_owner: false,
        authorization_id: "auth-2",
        amount: 50_000_000n,
        withdrawQueue: TEST_WITHDRAW_QUEUE,
      }),
    ).rejects.toMatchObject({ kind: "refused" });

    expect(state.rpcCalls.length).toBe(0);
    expect(state.signCalls.length).toBe(0);
    expect(state.signAndSendCalls.length).toBe(0);
    expect(fetchCalls).toBe(0);
  });
});

describe("onboardParentTrader", () => {
  test("short-circuits when parent trader PDA already exists on-chain (0 signing calls)", async () => {
    const { provider, state } = makeMockProvider({
      existingTraderBytes: new Uint8Array([1, 2, 3, 4]),
    });
    let fetchCalls = 0;
    const mockFetch = (async () => {
      fetchCalls++;
      return new Response("{}");
    }) as unknown as typeof fetch;

    const res = await onboardParentTrader(provider, TEST_ORB, {
      confirmed_by_owner: true,
      authorization_id: "auth-existing",
      fetchImpl: mockFetch,
    });

    expect(res.status).toBe("already_registered");
    expect(res.trader_account).toBeTruthy();
    expect(state.rpcCalls.length).toBe(1);
    expect(state.signCalls.length).toBe(0);
    expect(state.signAndSendCalls.length).toBe(0);
    expect(fetchCalls).toBe(0);
  });

  test("gated mainnet path: build-register-ixs -> signTransactions -> send-register-ixs (never signAndSendTransactions)", async () => {
    const { provider, state } = makeMockProvider({
      existingTraderBytes: null,
      signedTx: "ORB_SIGNED_TX_B64",
    });

    const fetchLog: Array<{ url: string; body: unknown }> = [];
    const mockFetch = (async (url: string | URL, init?: RequestInit) => {
      const urlStr = String(url);
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : null;
      fetchLog.push({ url: urlStr, body: parsedBody });

      if (urlStr.endsWith("/v1/exchange/build-register-ixs")) {
        return new Response(JSON.stringify({ transaction: "UNSIGNED_PHOENIX_TX_B64" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (urlStr.endsWith("/v1/exchange/send-register-ixs")) {
        return new Response(JSON.stringify({ signature: "5cosignedSig999999999999999" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const res = await onboardParentTrader(provider, TEST_ORB, {
      confirmed_by_owner: true,
      authorization_id: "auth-mainnet-1",
      gated: true,
      fetchImpl: mockFetch,
    });

    expect(res).toMatchObject({
      status: "submitted",
      signature: "5cosignedSig999999999999999",
      co_signed: true,
    });
    expect(fetchLog.length).toBe(2);
    expect(fetchLog[0]?.url).toBe("https://perp-api.phoenix.trade/v1/exchange/build-register-ixs");
    expect(fetchLog[0]?.body).toEqual({ trader: TEST_ORB });
    expect(fetchLog[1]?.url).toBe("https://perp-api.phoenix.trade/v1/exchange/send-register-ixs");
    expect(fetchLog[1]?.body).toEqual({ trader: TEST_ORB, transaction: "ORB_SIGNED_TX_B64" });

    expect(state.signCalls).toEqual(["UNSIGNED_PHOENIX_TX_B64"]);
    expect(state.signAndSendCalls.length).toBe(0);
  });

  test("ungated localnet path: builds local RegisterTrader and sends via signAndSendTransactions", async () => {
    const { provider, state } = makeMockProvider({
      existingTraderBytes: null,
      sentSignature: "5localnetRegSig1111111111",
    });

    const res = await onboardParentTrader(provider, TEST_ORB, {
      confirmed_by_owner: true,
      authorization_id: "auth-local-1",
      gated: false,
    });

    expect(res).toMatchObject({
      status: "submitted",
      signature: "5localnetRegSig1111111111",
      co_signed: false,
    });
    expect(state.signCalls.length).toBe(0);
    expect(state.signAndSendCalls.length).toBe(1);
    const compiled = state.signAndSendCalls[0] as { messageBytes?: Uint8Array };
    expect(compiled.messageBytes).toBeInstanceOf(Uint8Array);
    expect(compiled.messageBytes!.length).toBeGreaterThan(0);
  });
});

describe("depositParentCollateral & withdrawParentCollateral", () => {
  test("refuses invalid or zero amounts with zero signAndSendTransactions calls", async () => {
    const catalog = makeTestCatalog();
    const { provider, state } = makeMockProvider();

    await expect(
      depositParentCollateral(provider, catalog, TEST_ORB, {
        confirmed_by_owner: true,
        authorization_id: "auth-dep-0",
        amount: 0n,
      }),
    ).rejects.toMatchObject({ kind: "refused" });

    await expect(
      depositParentCollateral(provider, catalog, TEST_ORB, {
        confirmed_by_owner: true,
        authorization_id: "auth-dep-neg",
        amount: "-5",
      }),
    ).rejects.toMatchObject({ kind: "refused" });

    await expect(
      withdrawParentCollateral(provider, catalog, TEST_ORB, {
        confirmed_by_owner: true,
        authorization_id: "auth-wd-0",
        amount: "0.000000",
        withdrawQueue: TEST_WITHDRAW_QUEUE,
      }),
    ).rejects.toMatchObject({ kind: "refused" });

    expect(state.signAndSendCalls.length).toBe(0);
    expect(state.rpcCalls.length).toBe(0);
  });

  test("builds and submits DepositFunds (with EmberDeposit when useEmber=true)", async () => {
    const catalog = makeTestCatalog();
    const { provider, state } = makeMockProvider({
      sentSignature: "5depositSig111111111111111",
    });

    const res = await depositParentCollateral(provider, catalog, TEST_ORB, {
      confirmed_by_owner: true,
      authorization_id: "auth-dep-1",
      amount: "25.5",
      useEmber: true,
    });

    expect(res).toMatchObject({
      status: "submitted",
      signature: "5depositSig111111111111111",
      amount: "25500000",
    });
    expect(state.signAndSendCalls.length).toBe(1);
    const compiled = state.signAndSendCalls[0] as { messageBytes?: Uint8Array };
    expect(compiled.messageBytes).toBeInstanceOf(Uint8Array);
    expect(compiled.messageBytes!.length).toBeGreaterThan(0);
  });

  test("builds and submits WithdrawFunds (with EmberWithdraw when useEmber=true) and returns fee_note", async () => {
    const catalog = makeTestCatalog();
    const { provider, state } = makeMockProvider({
      sentSignature: "5withdrawSig11111111111111",
    });

    const res = await withdrawParentCollateral(provider, catalog, TEST_ORB, {
      confirmed_by_owner: true,
      authorization_id: "auth-wd-1",
      amount: 10_000_000n,
      withdrawQueue: TEST_WITHDRAW_QUEUE,
      useEmber: true,
    });

    expect(res).toMatchObject({
      status: "submitted",
      signature: "5withdrawSig11111111111111",
      amount: "10000000",
      fee_note: WITHDRAWAL_FEE_NOTE,
    });
    expect(state.signAndSendCalls.length).toBe(1);
    const compiled = state.signAndSendCalls[0] as { messageBytes?: Uint8Array };
    expect(compiled.messageBytes).toBeInstanceOf(Uint8Array);
    expect(compiled.messageBytes!.length).toBeGreaterThan(0);
  });
});

describe("Phoenix Thread UI static HTML invariants", () => {
  const uiDir = join(import.meta.dir, "..", "ui");
  const files = ["card.html", "connect.html", "orb.html"];

  for (const file of files) {
    test(`${file} exists, uses data-bind, and has zero <script> or remote URLs`, () => {
      const content = readFileSync(join(uiDir, file), "utf8");
      expect(content.length).toBeGreaterThan(50);
      expect(content).toContain("data-bind=");
      expect(content.toLowerCase()).not.toContain("<script");
      expect(content.toLowerCase()).not.toContain("https://");
      expect(content.toLowerCase()).not.toContain("http://");
    });
  }
});
