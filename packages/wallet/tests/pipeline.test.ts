// proves: threads/bindings/wallet.1
// proves: threads/bindings/wallet.2
// proves: threads/bindings/wallet.3
// proves: threads/bindings/wallet.4
// proves: threads/bindings/wallet.6

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import {
  type AccountRef,
  type ActionContext,
  type Caip2,
  type Call,
  type ChainNode,
  type ProviderSession,
  type Hex,
  type KillLevel,
  type SendStatus,
  type SimulationResult,
  NATIVE_TOKEN,
  WalletSignRefused,
  createInMemoryPipelineStore,
  createSigningPipeline,
  encodeErc20Approve,
} from "../src/index";

const TOKEN_IN: Hex = "0x1111111111111111111111111111111111111111";
const TOKEN_OUT: Hex = "0x2222222222222222222222222222222222222222";
const ROUTER: Hex = "0x3333333333333333333333333333333333333333";
const ROGUE_CONTRACT: Hex = "0x4444444444444444444444444444444444444444";
const CHECK_CONTRACT: Hex = "0x5555555555555555555555555555555555555555";
const CHAIN: Caip2 = "eip155:31337";

const ACCOUNT: AccountRef = {
  providerRef: "anvil-0",
  address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  family: "eip155",
  accountType: "eip7702",
};

interface WalletSpecCase {
  name: string;
  proves: string[];
  scenario: string;
  expect: "refuses" | "signs" | "serial_nonces" | "single_tx";
  code?: string;
}

const CASES_PATH = join(import.meta.dir, "../../spec/cases/wallet.json");
const CASES = JSON.parse(readFileSync(CASES_PATH, "utf8")) as WalletSpecCase[];

const swapGuardCases: Omit<WalletSpecCase, "proves">[] = [
  {
    name: "a standalone approve without its swap is refused",
    scenario: "standalone_approve",
    expect: "refuses",
    code: "standalone_approve",
  },
  {
    name: "a batch that reverts during simulation is refused",
    scenario: "approve_returns_false_reverts",
    expect: "refuses",
    code: "simulation_failed",
  },
  {
    name: "a sell into the native coin passes without AgentixCheck wrapping",
    scenario: "native_coin_sell_passes",
    expect: "signs",
  },
];

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const APPROVAL_TOPIC = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const APPROVAL_FOR_ALL_TOPIC = "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31";
const NATIVE_TRACE_ADDR = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const COUNTERPARTY = "0x0000000000000000000000009999999999999999999999999999999999999999";

function padAddr(addr: string): string {
  return `0x${addr.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
}
function padAmount(n: bigint): string {
  return `0x${n.toString(16).padStart(64, "0")}`;
}

function makeStubEvmNode(opts: {
  sim: () => SimulationResult;
  nextNonce?: () => number;
}): ChainNode {
  let txSeq = 0;
  const receipts = new Map<string, Record<string, unknown>>();
  const stubFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      id: number;
      method: string;
      params?: unknown[];
    };
    const reply = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        headers: { "content-type": "application/json" },
      });
    switch (body.method) {
      case "eth_simulateV1": {
        const sim = opts.sim();
        if (!sim.ok) {
          return reply([
            { calls: [{ status: "0x0", error: { message: sim.revertReason ?? "reverted" } }] },
          ]);
        }
        const logs: Array<{ address: string; topics: string[]; data: string }> = [];
        const acctTopic = padAddr(ACCOUNT.address);
        for (const [asset, amt] of Object.entries(sim.outflows)) {
          if (amt <= 0n) continue;
          const logAddr = asset.toLowerCase() === NATIVE_TOKEN ? NATIVE_TRACE_ADDR : asset;
          logs.push({ address: logAddr, topics: [TRANSFER_TOPIC, acctTopic, COUNTERPARTY], data: padAmount(amt) });
        }
        for (const [asset, amt] of Object.entries(sim.inflows)) {
          if (amt <= 0n) continue;
          const logAddr = asset.toLowerCase() === NATIVE_TOKEN ? NATIVE_TRACE_ADDR : asset;
          logs.push({ address: logAddr, topics: [TRANSFER_TOPIC, COUNTERPARTY, acctTopic], data: padAmount(amt) });
        }
        for (const a of sim.approvals ?? []) {
          if (a.kind === "ApprovalForAll") {
            logs.push({
              address: a.token,
              topics: [APPROVAL_FOR_ALL_TOPIC, acctTopic, padAddr(a.spender)],
              data: padAmount(1n),
            });
          } else {
            logs.push({
              address: a.token,
              topics: [APPROVAL_TOPIC, acctTopic, padAddr(a.spender)],
              data: padAmount(a.amount),
            });
          }
        }
        return reply([{ calls: [{ status: "0x1", logs }] }]);
      }
      case "eth_getTransactionCount": {
        const n = opts.nextNonce ? opts.nextNonce() : 0;
        return reply(`0x${n.toString(16)}`);
      }
      case "eth_getBlockByNumber":
        return reply({ baseFeePerGas: "0x3b9aca00" });
      case "eth_maxPriorityFeePerGas":
        return reply("0x3b9aca00");
      case "eth_sendRawTransaction": {
        txSeq += 1;
        const hash = `0x${txSeq.toString(16).padStart(64, "0")}`;
        receipts.set(hash.toLowerCase(), {
          transactionHash: hash,
          blockHash: `0x${"11".repeat(32)}`,
          blockNumber: "0x1",
          status: "0x1",
          gasUsed: "0x5208",
          effectiveGasPrice: "0x3b9aca00",
          logs: [],
        });
        return reply(hash);
      }
      case "eth_getTransactionReceipt": {
        const hash = String(body.params?.[0] ?? "").toLowerCase();
        return reply(receipts.get(hash) ?? null);
      }
      default:
        return reply(null);
    }
  }) as typeof fetch;
  return { url: "http://stub.local", fetch: stubFetch };
}

let anvilProc: Subprocess | null = null;
let anvilUrl = "";

async function rpc(method: string, params: unknown[] = []): Promise<unknown> {
  const res = await fetch(anvilUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (json.error) throw new Error(json.error.message);
  return json.result;
}

function makeAnvilBackedEngine(opts?: {
  onPrepare?: (nonce: number | undefined) => void;
  delaySubmitMs?: number;
}): { engine: ProviderSession; submitCount: () => number; noncesSeen: number[] } {
  let submits = 0;
  const noncesSeen: number[] = [];
  const txs = new Map<string, SendStatus>();

  const engine: ProviderSession = {
    descriptor: {
      id: "anvil-test",
      name: "Anvil Test",
      kinds: ["wallet"],
      chainTypes: { eip155: { accounts: ["eip7702"] } },
      custody: "local",
      export: "none",
      config: [],
      broadcastByChain: () => "host",
      capabilities: {
        atomicBatch: true,
        gasSponsorship: false,
        sessionKeys: false,
        signMessage: true,
        signTypedData: true,
      },
    },
    async health() {
      await rpc("eth_chainId");
      return { ok: true, detail: "anvil ok", latencyMs: 1 };
    },
    async covers() {
      return { ok: true as const };
    },
    async createAddress() {
      return ACCOUNT;
    },
    async sign(_ct, unsigned) {
      const nonce = "nonce" in unsigned ? unsigned.nonce : 0;
      noncesSeen.push(nonce);
      opts?.onPrepare?.(nonce);
      const id = `0x${(submits + 1).toString(16).padStart(64, "0")}` as Hex;
      if (opts?.delaySubmitMs) {
        await Bun.sleep(opts.delaySubmitMs);
      }
      submits++;
      // Send a real zero-value self-transfer on Anvil to get a live mined block & receipt!
      const liveHash = (await rpc("eth_sendTransaction", [
        { from: ACCOUNT.address, to: ACCOUNT.address, value: "0x0" },
      ])) as Hex;
      type RpcReceipt = {
        blockNumber: string;
        gasUsed: string;
        effectiveGasPrice: string;
        status: string;
      };
      let receipt: RpcReceipt | null = null;
      for (let i = 0; i < 20 && !receipt; i++) {
        receipt = (await rpc("eth_getTransactionReceipt", [liveHash])) as RpcReceipt | null;
        if (!receipt) await Bun.sleep(10);
      }
      if (!receipt) throw new Error(`No receipt for ${liveHash}`);
      const gasUsed = BigInt(receipt.gasUsed);
      const effectiveGasPrice = BigInt(receipt.effectiveGasPrice);
      txs.set(id, {
        id,
        state: receipt.status === "0x1" ? "confirmed" : "reverted",
        txHash: liveHash,
        blockNumber: BigInt(receipt.blockNumber),
        gasUsed,
        effectiveGasPrice,
        l1Fee: 0n,
      });
      return { id, signedBytes: "0xdeadbeef" as Hex };
    },
    async status(id) {
      return (
        txs.get(id) ?? {
          id,
          state: "pending",
        }
      );
    },
  };

  return { engine, submitCount: () => submits, noncesSeen };
}

beforeAll(async () => {
  const port = 18545 + Math.floor(Math.random() * 10000);
  anvilUrl = `http://127.0.0.1:${port}`;
  anvilProc = Bun.spawn(["anvil", "--port", String(port), "--silent"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  for (let i = 0; i < 40; i++) {
    try {
      await rpc("eth_chainId");
      return;
    } catch {
      await Bun.sleep(100);
    }
  }
  throw new Error("Anvil failed to start");
});

afterAll(() => {
  anvilProc?.kill();
  anvilProc = null;
});

function baseAction(overrides: Partial<ActionContext> = {}): ActionContext {
  return {
    actionId: "act-1",
    state: "sent",
    orbId: 1,
    sectorMode: "live",
    releaseHash: "rel-trusted",
    trustedReleaseHash: "rel-trusted",
    inDoorInvocation: true,
    limits: {
      inAsset: TOKEN_IN,
      outAsset: TOKEN_OUT,
      maxIn: 1000n,
      minOut: 500n,
      expiry: Date.now() + 60_000,
    },
    ...overrides,
  };
}

describe("12.3a Signing Pipeline & packages/spec/cases/wallet.json (Anvil)", () => {
  test("wallet.json covers each active wallet rule", () => {
    const covered = new Set<string>();
    for (const c of CASES) {
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.proves.length).toBeGreaterThan(0);
      for (const r of c.proves) covered.add(r);
    }
    for (const i of [1, 2, 3, 4, 6]) {
      expect(covered.has(`threads/bindings/wallet.${i}`)).toBe(true);
    }
  });

  for (const c of [...CASES, ...swapGuardCases]) {
    test(c.name, async () => {
      const store = createInMemoryPipelineStore();
      let killLevel: KillLevel = "none";
      let action: ActionContext | null = baseAction();
      let simResult = {
        ok: true,
        revertReason: undefined as string | undefined,
        outflows: { [TOKEN_IN]: 1000n } as Record<string, bigint>,
        inflows: { [TOKEN_OUT]: 600n } as Record<string, bigint>,
      };
      let calls: Call[] = [
        { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1000n), value: 0n },
        { to: ROUTER, data: "0x12345678", value: 0n },
      ];
      let crashOnSubmit = false;
      let nextNonce = 0;

      if (c.scenario === "no_action") {
        action = null;
      } else if (c.scenario === "action_not_sent") {
        action = baseAction({ state: "requested" });
      } else if (c.scenario === "kill_freeze") {
        killLevel = "freeze";
      } else if (c.scenario === "kill_reduce_close") {
        killLevel = "reduce";
        // treasury.md H6 & door rule 13: risk-reducing close skips sizeLimit (1000n),
        // but still enforces maxIn (5000n) matching the trade's held position.
        action = baseAction({
          riskReducing: true,
          sizeLimit: 1000n,
          limits: { inAsset: TOKEN_IN, outAsset: TOKEN_OUT, maxIn: 5000n, minOut: 500n, riskReducing: true },
        });
        simResult = {
          ok: true,
          revertReason: undefined,
          outflows: { [TOKEN_IN]: 5000n }, // above sizeLimit (1000n), within maxIn (5000n)
          inflows: { [TOKEN_OUT]: 600n },
        };
      } else if (c.scenario === "kill_reduce_open") {
        killLevel = "reduce";
        action = baseAction({ riskReducing: false });
      } else if (c.scenario === "swap_below_min_out") {
        simResult = {
          ok: true,
          revertReason: undefined,
          outflows: { [TOKEN_IN]: 1000n },
          inflows: { [TOKEN_OUT]: 100n }, // below minOut 500n
        };
      } else if (c.scenario === "standalone_approve") {
        calls = [{ to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1000n), value: 0n }];
      } else if (c.scenario === "outside_sign_contracts") {
        calls = [{ to: ROGUE_CONTRACT, data: "0x12345678", value: 0n }];
      } else if (c.scenario === "simulation_reverts") {
        simResult = { ok: false, revertReason: "execution reverted", outflows: {}, inflows: {} };
      } else if (c.scenario === "approve_returns_false_reverts") {
        simResult = {
          ok: false,
          revertReason: "AllowanceNotZero(token, spender, 1000)",
          outflows: {},
          inflows: {},
        };
      } else if (c.scenario === "native_coin_sell_passes") {
        action = baseAction({
          limits: { inAsset: TOKEN_IN, outAsset: NATIVE_TOKEN, maxIn: 1000n, minOut: 500n },
        });
        simResult = {
          ok: true,
          revertReason: undefined,
          outflows: { [TOKEN_IN]: 1000n },
          inflows: { [NATIVE_TOKEN]: 550n },
        };
      } else if (c.scenario === "paper_sector") {
        action = baseAction({ sectorMode: "paper" });
      } else if (c.scenario === "crash_restart_single_tx") {
        crashOnSubmit = true;
      }

      const { engine, submitCount, noncesSeen } = makeAnvilBackedEngine({
        delaySubmitMs: c.scenario === "concurrent_nonce_serialization" ? 30 : 0,
      });

      const stubNode = makeStubEvmNode({ sim: () => simResult, nextNonce: () => nextNonce++ });
      const pipeline = createSigningPipeline({
        getAction: () => action,
        getKillLevel: () => killLevel,
        provider: engine,
        store,
        node: () => stubNode,
        onAfterSubmit: crashOnSubmit
          ? () => {
              throw new Error("INJECTED_CRASH_AFTER_SUBMIT");
            }
          : undefined,
      });

      if (c.expect === "refuses") {
        try {
          await pipeline.sign({
            actionId: "act-1",
            account: ACCOUNT,
            accountId: "wa_1",
            chain: CHAIN,
            calls,
            allowedContracts: [TOKEN_IN, ROUTER],
          });
          throw new Error(`Expected refusal (${c.code}) but sign() succeeded`);
        } catch (err) {
          expect(err).toBeInstanceOf(WalletSignRefused);
          expect((err as WalletSignRefused).code).toBe(c.code!);
          if (c.scenario === "standalone_approve") {
            expect((err as Error).message).toBe("send it with its swap in one wallet_sendCalls");
          }
        }
        expect(submitCount()).toBe(0);
      } else if (c.expect === "signs") {
        const res = await pipeline.sign({
          actionId: "act-1",
          account: ACCOUNT,
          accountId: "wa_1",
          chain: CHAIN,
          calls,
          allowedContracts: [TOKEN_IN, ROUTER],
        });
        expect(res.status.state).toBe("confirmed");
        expect(res.txHash).toMatch(/^0x[0-9a-fA-F]{64}$/);
        if (c.scenario === "native_coin_sell_passes") {
          expect(res.wrappedCalls.length).toBe(calls.length);
        }
        expect(store.journal.length).toBe(1);
        expect(store.journal[0]!.feeWei).toBeGreaterThan(0n);
      } else if (c.expect === "serial_nonces") {
        const [r1, r2] = await Promise.all([
          pipeline.sign({
            actionId: "act-1",
            account: ACCOUNT,
            accountId: "wa_1",
            chain: CHAIN,
            calls: [{ to: ROUTER, data: "0xaaaa0001", value: 0n }],
            allowedContracts: [TOKEN_IN, ROUTER],
          }),
          pipeline.sign({
            actionId: "act-2",
            account: ACCOUNT,
            accountId: "wa_1",
            chain: CHAIN,
            calls: [{ to: ROUTER, data: "0xaaaa0002", value: 0n }],
            allowedContracts: [TOKEN_IN, ROUTER],
          }),
        ]);
        expect(r1.status.state).toBe("confirmed");
        expect(r2.status.state).toBe("confirmed");
        expect(noncesSeen).toEqual([0, 1]);
      } else if (c.expect === "single_tx") {
        await expect(
          pipeline.sign({
            actionId: "act-1",
            account: ACCOUNT,
            accountId: "wa_1",
            chain: CHAIN,
            calls,
            allowedContracts: [TOKEN_IN, ROUTER],
          })
        ).rejects.toThrow("INJECTED_CRASH_AFTER_SUBMIT");

        expect(submitCount()).toBe(1);

        // Restart recovery queries status(id) without re-sending
        const recovered = await pipeline.recoverPendingSends();
        expect(recovered.length).toBe(1);
        expect(recovered[0]!.state).toBe("confirmed");
        expect(submitCount()).toBe(1);
        expect(store.journal.length).toBe(1);
      }
    });
  }

  test("Decision 84: signs authorized non-swap action without swap limits or checkContract", async () => {
    const store = createInMemoryPipelineStore();
    const { engine } = makeAnvilBackedEngine();
    const action: ActionContext = {
      actionId: "act-no-limits",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-1",
      trustedReleaseHash: "rel-1",
      inDoorInvocation: true,
    };
    const stubNode = makeStubEvmNode({ sim: () => ({ ok: true, outflows: {}, inflows: {} }) });
    const pipeline = createSigningPipeline({
      getAction: () => action,
      getKillLevel: () => "none",
      provider: engine,
      store,
      node: () => stubNode,
    });

    const outcome = await pipeline.sign({
      actionId: action.actionId,
      account: ACCOUNT,
      accountId: "wa_1",
      chain: CHAIN,
      calls: [{ to: ROUTER, data: "0xdeadbeef", value: 0n }],
      allowedContracts: [ROUTER],
    });
    expect(outcome.status.state).toBe("confirmed");
  });

  test("Decision 84: refuses atomic multi-call batch or atomicRequired on plain EOA before signing", async () => {
    const store = createInMemoryPipelineStore();
    const { engine, submitCount } = makeAnvilBackedEngine();
    const action: ActionContext = {
      actionId: "act-eoa-atomic",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-1",
      trustedReleaseHash: "rel-1",
      inDoorInvocation: true,
      limits: {
        inAsset: TOKEN_IN,
        outAsset: TOKEN_OUT,
        maxIn: 100n,
        minOut: 90n,
      },
    };
    const eoaAccount: AccountRef = { ...ACCOUNT, accountType: "eoa" };
    const stubNode = makeStubEvmNode({
      sim: () => ({
        ok: true,
        outflows: { [TOKEN_IN]: 100n },
        inflows: { [TOKEN_OUT]: 95n },
      }),
    });
    const pipeline = createSigningPipeline({
      getAction: () => action,
      getKillLevel: () => "none",
      provider: engine,
      store,
      node: () => stubNode,
    });

    // Multi-call batch on plain EOA must fail before sending any call
    try {
      await pipeline.sign({
        actionId: action.actionId,
        account: eoaAccount,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [
          { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 100n), value: 0n },
          { to: ROUTER, data: "0xdeadbeef", value: 0n },
        ],
        allowedContracts: [ROUTER],
      });
      expect.unreachable("expected atomic_batch_unsupported refusal");
    } catch (err) {
      expect(err).toBeInstanceOf(WalletSignRefused);
      expect((err as WalletSignRefused).code).toBe("atomic_batch_unsupported");
    }
    expect(submitCount()).toBe(0);

    // Single call with atomicRequired: true on plain EOA must also fail
    try {
      await pipeline.sign({
        actionId: action.actionId,
        account: eoaAccount,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [{ to: ROUTER, data: "0xdeadbeef", value: 0n }],
        allowedContracts: [ROUTER],
        atomicRequired: true,
      });
      expect.unreachable("expected atomic_batch_unsupported refusal");
    } catch (err) {
      expect(err).toBeInstanceOf(WalletSignRefused);
      expect((err as WalletSignRefused).code).toBe("atomic_batch_unsupported");
    }
    expect(submitCount()).toBe(0);

    // Single call without atomicRequired on plain EOA is allowed
    const singleOutcome = await pipeline.sign({
      actionId: action.actionId,
      account: eoaAccount,
      accountId: "wa_1",
      chain: CHAIN,
      calls: [{ to: ROUTER, data: "0xdeadbeef", value: 0n }],
      allowedContracts: [ROUTER],
    });
    expect(singleOutcome.status.state).toBe("confirmed");
    expect(submitCount()).toBe(1);
  });

  test("M1.3: risk-reducing close still enforces action budget", async () => {
    const store = createInMemoryPipelineStore();
    const { engine } = makeAnvilBackedEngine();
    const action: ActionContext = {
      actionId: "act-close-maxin",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-1",
      trustedReleaseHash: "rel-1",
      inDoorInvocation: true,
      riskReducing: true,
      limits: {
        inAsset: TOKEN_IN,
        outAsset: TOKEN_OUT,
        maxIn: 100n,
        minOut: 90n,
        riskReducing: true,
      },
    };

    // Second distinct call on the same risk-reducing action exceeds action budget
    const stubNodeOk = makeStubEvmNode({
      sim: () => ({
        ok: true,
        outflows: { [TOKEN_IN]: 100n },
        inflows: { [TOKEN_OUT]: 95n },
      }),
    });
    const pipelineOk = createSigningPipeline({
      getAction: () => action,
      getKillLevel: () => "reduce",
      provider: engine,
      store,
      node: () => stubNodeOk,
    });
    const first = await pipelineOk.sign({
      actionId: action.actionId,
      account: ACCOUNT,
      accountId: "wa_1",
      chain: CHAIN,
      calls: [{ to: ROUTER, data: "0xdead0002", value: 0n }],
      allowedContracts: [ROUTER],
    });
    expect(first.status.state).toBe("confirmed");

    try {
      await pipelineOk.sign({
        actionId: action.actionId,
        account: ACCOUNT,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [{ to: ROUTER, data: "0xdead0003", value: 0n }],
        allowedContracts: [ROUTER],
      });
      expect.unreachable("expected budget_exceeded");
    } catch (err) {
      expect(err).toBeInstanceOf(WalletSignRefused);
      expect((err as WalletSignRefused).code).toBe("budget_exceeded");
    }
  });

  test("M1.4: if engine.prepare throws, reserved budget is released and intent is marked failed", async () => {
    const store = createInMemoryPipelineStore();
    let shouldFail = true;
    const { engine: baseEngine } = makeAnvilBackedEngine();
    const flakyEngine: ProviderSession = {
      ...baseEngine,
      async sign(ct, unsigned) {
        if (shouldFail) {
          shouldFail = false;
          throw new Error("TRANSIENT_PREPARE_ERROR");
        }
        return baseEngine.sign!(ct, unsigned);
      },
    };
    const action: ActionContext = {
      actionId: "act-prepare-fail",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-1",
      trustedReleaseHash: "rel-1",
      inDoorInvocation: true,
      limits: {
        inAsset: TOKEN_IN,
        outAsset: TOKEN_OUT,
        maxIn: 100n,
        minOut: 90n,
      },
    };
    const stubNode = makeStubEvmNode({
      sim: () => ({
        ok: true,
        outflows: { [TOKEN_IN]: 100n },
        inflows: { [TOKEN_OUT]: 95n },
      }),
    });
    const pipeline = createSigningPipeline({
      getAction: () => action,
      getKillLevel: () => "none",
      provider: flakyEngine,
      store,
      node: () => stubNode,
    });

    await expect(
      pipeline.sign({
        actionId: action.actionId,
        account: ACCOUNT,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [{ to: ROUTER, data: "0xdead0004", value: 0n }],
        allowedContracts: [ROUTER],
      }),
    ).rejects.toThrow("TRANSIENT_PREPARE_ERROR");

    const failedIntents = [...store.intents.values()].filter((i) => i.state === "failed");
    expect(failedIntents.length).toBe(1);

    // Retry succeeds because the reserved budget was released!
    const retry = await pipeline.sign({
      actionId: action.actionId,
      account: ACCOUNT,
      accountId: "wa_1",
      chain: CHAIN,
      calls: [{ to: ROUTER, data: "0xdead0004", value: 0n }],
      allowedContracts: [ROUTER],
    });
    expect(retry.status.state).toBe("confirmed");
  });

  test("M1.5: kill switch raised while waiting in nonce queue refuses queued sign inside queue", async () => {
    const store = createInMemoryPipelineStore();
    let killLevel: KillLevel = "none";
    const { engine } = makeAnvilBackedEngine({
      delaySubmitMs: 40,
      onPrepare: () => {
        // Freeze the orb as soon as tx1 starts preparing
        killLevel = "freeze";
      },
    });
    const actions: Record<string, ActionContext> = {
      "act-q1": {
        actionId: "act-q1",
        state: "sent",
        orbId: 1,
        sectorMode: "live",
        releaseHash: "rel-1",
        trustedReleaseHash: "rel-1",
        inDoorInvocation: true,
        limits: { inAsset: TOKEN_IN, outAsset: TOKEN_OUT, maxIn: 100n, minOut: 90n },
      },
      "act-q2": {
        actionId: "act-q2",
        state: "sent",
        orbId: 1,
        sectorMode: "live",
        releaseHash: "rel-1",
        trustedReleaseHash: "rel-1",
        inDoorInvocation: true,
        limits: { inAsset: TOKEN_IN, outAsset: TOKEN_OUT, maxIn: 100n, minOut: 90n },
      },
    };
    const pipeline = createSigningPipeline({
      getAction: (id) => actions[id] ?? null,
      getKillLevel: () => killLevel,
      provider: engine,
      store,
      node: () =>
        makeStubEvmNode({
          sim: () => ({
            ok: true,
            outflows: { [TOKEN_IN]: 100n },
            inflows: { [TOKEN_OUT]: 95n },
          }),
        }),
    });

    const [r1, r2] = await Promise.allSettled([
      pipeline.sign({
        actionId: "act-q1",
        account: ACCOUNT,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [{ to: ROUTER, data: "0xaaaa0010", value: 0n }],
        allowedContracts: [ROUTER],
      }),
      pipeline.sign({
        actionId: "act-q2",
        account: ACCOUNT,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [{ to: ROUTER, data: "0xaaaa0011", value: 0n }],
        allowedContracts: [ROUTER],
      }),
    ]);

    expect(r1.status).toBe("fulfilled");
    expect(r2.status).toBe("rejected");
    if (r2.status === "rejected") {
      expect(r2.reason).toBeInstanceOf(WalletSignRefused);
      expect((r2.reason as WalletSignRefused).code).toBe("kill_recheck_failed");
    }
  });

  test("M1.6: failed user operation fee is journaled", async () => {
    const store = createInMemoryPipelineStore();
    const { engine: baseEngine } = makeAnvilBackedEngine();
    const failedOpEngine: ProviderSession = {
      ...baseEngine,
      descriptor: {
        ...baseEngine.descriptor,
        broadcastByChain: () => "provider",
      },
      async send() {
        const id: Hex = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        return { id, userOpHash: id };
      },
      async status(id) {
        return {
          id,
          state: "failed",
          txHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          blockNumber: 42n,
          gasUsed: 100_000n,
          effectiveGasPrice: 2_000_000_000n,
          l1Fee: 500n,
        };
      },
    };
    const action: ActionContext = {
      actionId: "act-failed-op",
      state: "sent",
      orbId: 1,
      sectorMode: "live",
      releaseHash: "rel-1",
      trustedReleaseHash: "rel-1",
      inDoorInvocation: true,
      limits: { inAsset: TOKEN_IN, outAsset: TOKEN_OUT, maxIn: 100n, minOut: 90n },
    };
    const pipeline = createSigningPipeline({
      getAction: () => action,
      getKillLevel: () => "none",
      provider: failedOpEngine,
      store,
      node: () =>
        makeStubEvmNode({
          sim: () => ({
            ok: true,
            outflows: { [TOKEN_IN]: 100n },
            inflows: { [TOKEN_OUT]: 95n },
          }),
        }),
    });

    const res = await pipeline.sign({
      actionId: action.actionId,
      account: ACCOUNT,
      accountId: "wa_1",
      chain: CHAIN,
      calls: [{ to: ROUTER, data: "0xdead0005", value: 0n }],
      allowedContracts: [ROUTER],
      sponsor: "zerodev",
    });
    expect(res.status.state).toBe("failed");
    expect(store.journal.length).toBe(1);
    expect(store.journal[0]!.status).toBe("failed");
    expect(store.journal[0]!.feeWei).toBe(100_000n * 2_000_000_000n + 500n);
    expect(store.journal[0]!.l1FeeWei).toBe(500n);
    expect(store.journal[0]!.sponsor).toBe("zerodev");
  });
});
