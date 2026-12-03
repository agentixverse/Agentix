// proves: threads/bindings/wallet.1
// proves: threads/bindings/wallet.2
// proves: threads/bindings/wallet.3
// proves: threads/bindings/wallet.4
// proves: threads/bindings/wallet.5

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import {
  type AccountRef,
  type ActionContext,
  type Caip2,
  type Call,
  type EngineSession,
  type Hex,
  type KillLevel,
  type PreparedSend,
  type SendStatus,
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
  engineRef: "anvil-0",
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
}): { engine: EngineSession; submitCount: () => number; noncesSeen: number[] } {
  let submits = 0;
  const noncesSeen: number[] = [];
  const txs = new Map<string, SendStatus>();

  const engine: EngineSession = {
    descriptor: {
      id: "anvil-test",
      name: "Anvil Test",
      kinds: ["wallet"],
      families: ["eip155"],
      chains: "any",
      custody: "local",
      account: "eip7702",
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
    async createAccount() {
      return ACCOUNT;
    },
    async prepare(req): Promise<PreparedSend> {
      if (req.nonce !== undefined) noncesSeen.push(req.nonce);
      opts?.onPrepare?.(req.nonce);
      const id = `0x${(submits + 1).toString(16).padStart(64, "0")}` as Hex;
      return {
        id,
        broadcast: "host",
        payload: req,
        signedBytes: "0xdeadbeef",
        txHash: id,
      };
    },
    async submit(prepared) {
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
      txs.set(prepared.id, {
        id: prepared.id,
        state: receipt.status === "0x1" ? "confirmed" : "reverted",
        txHash: liveHash,
        blockNumber: BigInt(receipt.blockNumber),
        gasUsed,
        effectiveGasPrice,
        l1Fee: 0n,
      });
      return { id: prepared.id };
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
  test("wallet.json covers all rules threads/bindings/wallet.1 to .5", () => {
    const covered = new Set<string>();
    for (const c of CASES) {
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.proves.length).toBeGreaterThan(0);
      for (const r of c.proves) covered.add(r);
    }
    for (let i = 1; i <= 5; i++) {
      expect(covered.has(`threads/bindings/wallet.${i}`)).toBe(true);
    }
  });

  for (const c of CASES) {
    test(`[spec] ${c.name}`, async () => {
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

      const pipeline = createSigningPipeline({
        getAction: () => action,
        getKillLevel: () => killLevel,
        engine,
        store,
        simulate: async () => simResult,
        getNextNonce: async () => nextNonce++,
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
            checkContract: CHECK_CONTRACT,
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
          checkContract: CHECK_CONTRACT,
        });
        expect(res.status.state).toBe("confirmed");
        expect(res.txHash).toMatch(/^0x[0-9a-fA-F]{64}$/);
        // Verify AgentixCheck wrapping: snapshot + thread calls + approve(0) + assertAllowanceZero + assertMinDelta
        expect(res.wrappedCalls.length).toBe(calls.length + 4);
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
            checkContract: CHECK_CONTRACT,
          }),
          pipeline.sign({
            actionId: "act-2",
            account: ACCOUNT,
            accountId: "wa_1",
            chain: CHAIN,
            calls: [{ to: ROUTER, data: "0xaaaa0002", value: 0n }],
            allowedContracts: [TOKEN_IN, ROUTER],
            checkContract: CHECK_CONTRACT,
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
            checkContract: CHECK_CONTRACT,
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

  test("M1.1: refuses chain orb trade with no limits (no_limits)", async () => {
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
    const pipeline = createSigningPipeline({
      getAction: () => action,
      getKillLevel: () => "none",
      engine,
      store,
      simulate: async () => ({ ok: true, outflows: {}, inflows: {} }),
    });

    try {
      await pipeline.sign({
        actionId: action.actionId,
        account: ACCOUNT,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [{ to: ROUTER, data: "0xdeadbeef", value: 0n }],
        allowedContracts: [ROUTER],
        checkContract: CHECK_CONTRACT,
      });
      expect.unreachable("expected no_limits refusal");
    } catch (err) {
      expect(err).toBeInstanceOf(WalletSignRefused);
      expect((err as WalletSignRefused).code).toBe("no_limits");
    }
  });

  test("M1.2: refuses swap with limits but no checkContract (no_check_contract)", async () => {
    const store = createInMemoryPipelineStore();
    const { engine } = makeAnvilBackedEngine();
    const action: ActionContext = {
      actionId: "act-no-check",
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
    const pipeline = createSigningPipeline({
      getAction: () => action,
      getKillLevel: () => "none",
      engine,
      store,
      simulate: async () => ({
        ok: true,
        outflows: { [TOKEN_IN]: 100n },
        inflows: { [TOKEN_OUT]: 95n },
      }),
    });

    try {
      await pipeline.sign({
        actionId: action.actionId,
        account: ACCOUNT,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [{ to: ROUTER, data: "0xdeadbeef", value: 0n }],
        allowedContracts: [ROUTER],
        // checkContract intentionally omitted
      });
      expect.unreachable("expected no_check_contract refusal");
    } catch (err) {
      expect(err).toBeInstanceOf(WalletSignRefused);
      expect((err as WalletSignRefused).code).toBe("no_check_contract");
    }
  });

  test("M1.3: risk-reducing close still enforces max_in outflow and action budget", async () => {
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

    // Outflow exceeding max_in is refused even for risk-reducing close
    const pipelineOver = createSigningPipeline({
      getAction: () => action,
      getKillLevel: () => "reduce",
      engine,
      store,
      simulate: async () => ({
        ok: true,
        outflows: { [TOKEN_IN]: 150n },
        inflows: { [TOKEN_OUT]: 95n },
      }),
    });
    try {
      await pipelineOver.sign({
        actionId: action.actionId,
        account: ACCOUNT,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [{ to: ROUTER, data: "0xdead0001", value: 0n }],
        allowedContracts: [ROUTER],
        checkContract: CHECK_CONTRACT,
      });
      expect.unreachable("expected outflow_exceeds_max_in");
    } catch (err) {
      expect(err).toBeInstanceOf(WalletSignRefused);
      expect((err as WalletSignRefused).code).toBe("outflow_exceeds_max_in");
    }

    // Second distinct call on the same risk-reducing action exceeds action budget
    const pipelineOk = createSigningPipeline({
      getAction: () => action,
      getKillLevel: () => "reduce",
      engine,
      store,
      simulate: async () => ({
        ok: true,
        outflows: { [TOKEN_IN]: 100n },
        inflows: { [TOKEN_OUT]: 95n },
      }),
    });
    const first = await pipelineOk.sign({
      actionId: action.actionId,
      account: ACCOUNT,
      accountId: "wa_1",
      chain: CHAIN,
      calls: [{ to: ROUTER, data: "0xdead0002", value: 0n }],
      allowedContracts: [ROUTER],
      checkContract: CHECK_CONTRACT,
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
        checkContract: CHECK_CONTRACT,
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
    const flakyEngine: EngineSession = {
      ...baseEngine,
      async prepare(req) {
        if (shouldFail) {
          shouldFail = false;
          throw new Error("TRANSIENT_PREPARE_ERROR");
        }
        return baseEngine.prepare(req);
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
    const pipeline = createSigningPipeline({
      getAction: () => action,
      getKillLevel: () => "none",
      engine: flakyEngine,
      store,
      simulate: async () => ({
        ok: true,
        outflows: { [TOKEN_IN]: 100n },
        inflows: { [TOKEN_OUT]: 95n },
      }),
    });

    await expect(
      pipeline.sign({
        actionId: action.actionId,
        account: ACCOUNT,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [{ to: ROUTER, data: "0xdead0004", value: 0n }],
        allowedContracts: [ROUTER],
        checkContract: CHECK_CONTRACT,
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
      checkContract: CHECK_CONTRACT,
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
      engine,
      store,
      simulate: async () => ({
        ok: true,
        outflows: { [TOKEN_IN]: 100n },
        inflows: { [TOKEN_OUT]: 95n },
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
        checkContract: CHECK_CONTRACT,
      }),
      pipeline.sign({
        actionId: "act-q2",
        account: ACCOUNT,
        accountId: "wa_1",
        chain: CHAIN,
        calls: [{ to: ROUTER, data: "0xaaaa0011", value: 0n }],
        allowedContracts: [ROUTER],
        checkContract: CHECK_CONTRACT,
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
    const failedOpEngine: EngineSession = {
      ...baseEngine,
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
      engine: failedOpEngine,
      store,
      simulate: async () => ({
        ok: true,
        outflows: { [TOKEN_IN]: 100n },
        inflows: { [TOKEN_OUT]: 95n },
      }),
    });

    const res = await pipeline.sign({
      actionId: action.actionId,
      account: ACCOUNT,
      accountId: "wa_1",
      chain: CHAIN,
      calls: [{ to: ROUTER, data: "0xdead0005", value: 0n }],
      allowedContracts: [ROUTER],
      checkContract: CHECK_CONTRACT,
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
