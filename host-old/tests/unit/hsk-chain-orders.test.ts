import { describe, expect, mock, test } from "bun:test";
import { THREAD_KIT_URL } from "../../src/threads/kit/build";

const realKit = await import(THREAD_KIT_URL);

// Wire `agentix:thread` to the real kit module so tests exercise the actual
// `record()`, `recorded()`, `Says`, `evm()`, and `thread()` implementations.
let lastThreadConfig: {
  serves?: Record<string, (input: unknown, env: unknown) => Promise<unknown> | unknown>;
  on?: (room: string, body: unknown, env: unknown) => Promise<unknown> | unknown;
  onRooms?: (rooms: unknown[]) => void;
} | null = null;

mock.module("agentix:thread", () => ({
  ...realKit,
  publish: () => {},
  publishError: () => {},
  thread: (config: NonNullable<typeof lastThreadConfig>) => {
    lastThreadConfig = config;
    return realKit.thread(config);
  },
}));

const ORB_ADDRESS = "0x1111111111111111111111111111111111111111";
const USDT_ADDR = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
const WHSK_ADDR = "0xB210D2120d57b758EE163cFfb43e73728c471Cf1";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

function padTopicAddress(addr: string): string {
  return "0x" + addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

function encodeUint256(n: bigint): string {
  return "0x" + n.toString(16).padStart(64, "0");
}

function makeFilledReceipt(outAmount: bigint, inAmount = 1_000_000n) {
  return {
    status: "0x1",
    transactionHash: "0x" + "aa".repeat(32),
    blockNumber: "0x10",
    logs: [
      {
        address: USDT_ADDR,
        topics: [TRANSFER_TOPIC, padTopicAddress(ORB_ADDRESS), padTopicAddress("0x2222222222222222222222222222222222222222")],
        data: encodeUint256(inAmount),
      },
      {
        address: WHSK_ADDR,
        topics: [TRANSFER_TOPIC, padTopicAddress("0x2222222222222222222222222222222222222222"), padTopicAddress(ORB_ADDRESS)],
        data: encodeUint256(outAmount),
      },
    ],
  };
}

/**
 * In-memory versioned CAS `env.storage` matching `host-old/src/sandbox/bindings.ts`
 * and `sandboxes.ts` HTTP 412 semantics.
 */
function createCasStorage() {
  let data: unknown = undefined;
  let version = 0;
  return {
    async read() {
      return {
        data: data === undefined ? undefined : structuredClone(data),
        version: String(version),
      };
    },
    async write(next: unknown, expectedVersion: string) {
      if (String(version) !== String(expectedVersion)) return false;
      data = structuredClone(next);
      version += 1;
      return true;
    },
    snapshot() {
      return { data: data === undefined ? undefined : structuredClone(data), version };
    },
  };
}

/**
 * Controllable stub EIP-5792 wallet supporting:
 * - caller-supplied `id` deduplication
 * - pause barrier inside `wallet_sendCalls` (before/after accepting)
 * - `5730` unknown batch id vs non-5730 RPC outage errors
 * - persisted sends across simulated worker restarts
 */
function createStubWallet(opts: {
  address?: string;
  outAmount?: bigint;
  onBeforeSend?: (req: Record<string, unknown>) => Promise<void>;
  onAfterAcceptBeforeReply?: (req: Record<string, unknown>) => Promise<void>;
  onEthCall?: () => Promise<void>;
} = {}) {
  const address = opts.address ?? ORB_ADDRESS;
  const outAmount = opts.outAmount ?? 2_000_000_000_000_000_000n;
  const sends = new Map<string, { status: number; receipts: unknown[] }>();
  let totalSubmissions = 0;
  let rpcDownError: Error | null = null;

  const wallet = {
    async request(arg: { scope?: string; request?: { method: string; params?: unknown[] }; method?: string; params?: unknown[] } | string, maybeParams?: unknown[]) {
      const inner = typeof arg === "string" ? { method: arg, params: maybeParams } : (arg.request ?? arg);
      const method = inner.method;
      const params = inner.params ?? [];
      if (method === "eth_accounts") return [address];
      if (method === "eth_chainId") return "0xb1";
      if (method === "eth_getBalance") return "0xde0b6b3a7640000";
      if (method === "eth_call") {
        if (opts.onEthCall) await opts.onEthCall();
        return encodeUint256(1_000_000n);
      }
      if (method === "wallet_sendCalls") {
        const req = (params?.[0] ?? {}) as Record<string, unknown>;
        if (opts.onBeforeSend) await opts.onBeforeSend(req);
        const batchId = typeof req.id === "string" && req.id ? req.id : `0xbatch_${totalSubmissions + 1}`;
        if (!sends.has(batchId)) {
          totalSubmissions += 1;
          sends.set(batchId, {
            status: 200,
            receipts: [makeFilledReceipt(outAmount)],
          });
        }
        if (opts.onAfterAcceptBeforeReply) await opts.onAfterAcceptBeforeReply(req);
        return { id: batchId };
      }
      if (method === "wallet_getCallsStatus") {
        if (rpcDownError) throw rpcDownError;
        const batchId = String(params?.[0] ?? "");
        const entry = sends.get(batchId);
        if (!entry) {
          const err = new Error("Unknown batch id") as Error & { code?: number };
          err.code = 5730;
          throw err;
        }
        return {
          version: "2.0.0",
          id: batchId,
          chainId: "0xb1",
          atomic: true,
          status: entry.status,
          receipts: entry.receipts,
        };
      }
      throw new Error(`stub wallet unsupported method: ${method}`);
    },
  };

  return {
    wallet,
    sends,
    getTotalSubmissions: () => totalSubmissions,
    setRpcDownError: (err: Error | null) => {
      rpcDownError = err;
    },
  };
}

function makeTradeCall(actionId: string) {
  return {
    action_id: actionId,
    spot: {
      side: "buy",
      assets: ["erc20:eip155:177:0xB210D2120d57b758EE163cFfb43e73728c471Cf1", "erc20:eip155:177:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029"],
    },
    limits: {
      max_in: "1000000",
      min_out: "1000000000000000000",
      expiry: Math.floor(Date.now() / 1000) + 600,
      in_asset: USDT_ADDR,
      out_asset: WHSK_ADDR,
    },
  };
}

let workerImportSeq = 0;
async function loadFreshWorker() {
  workerImportSeq += 1;
  lastThreadConfig = null;
  const mod = await import(`../../../threads/hsk-chain/logic/worker.js?instance=${workerImportSeq}`);
  return {
    trade: mod.trade as (called: unknown, env: unknown) => Promise<Record<string, unknown>>,
    cancel: mod.cancel as (called: unknown, env: unknown) => Promise<Record<string, unknown>>,
    status: mod.status as (called: unknown, env: unknown) => Promise<Record<string, unknown>>,
    on: lastThreadConfig!.on!,
  };
}

describe("12.6a hsk-chain CAS order book, EIP-5792 id, and non-blocking clock", () => {
  test("1. Two concurrent trade calls on one orb -> both found by status (zero lost orders)", async () => {
    const worker = await loadFreshWorker();
    const storage = createCasStorage();
    const stub = createStubWallet();
    const env = { storage, wallet: stub.wallet };

    const [r1, r2] = await Promise.all([
      worker.trade(makeTradeCall("act_conc_1"), env),
      worker.trade(makeTradeCall("act_conc_2"), env),
    ]);

    expect(r1.state).toBe("filled");
    expect(r2.state).toBe("filled");
    expect(stub.getTotalSubmissions()).toBe(2);

    const s1 = await worker.status({ action_id: "act_conc_1" }, env);
    const s2 = await worker.status({ action_id: "act_conc_2" }, env);
    expect(s1.state).toBe("filled");
    expect(s2.state).toBe("filled");
  });

  test("2. Astra's deciding test: wallet accepts under request_id, worker dies before saving reply, fresh worker recovers via status with 1 total submission", async () => {
    const worker1 = await loadFreshWorker();
    const storage = createCasStorage();
    const stub = createStubWallet({
      onAfterAcceptBeforeReply: async () => {
        // Simulate worker dying right after wallet accepted the swap under request_id,
        // before the worker could persist batch_id or report.
        throw new Error("worker process terminated before reply");
      },
    });
    const env = { storage, wallet: stub.wallet };

    await expect(worker1.trade(makeTradeCall("act_astra"), env)).rejects.toThrow(/worker process terminated/i);
    expect(stub.getTotalSubmissions()).toBe(1);

    // Fresh worker starts against the same env.storage and persisted wallet sends.
    const worker2 = await loadFreshWorker();
    const recovered = await worker2.status({ action_id: "act_astra" }, env);
    expect(recovered.state).toBe("filled");
    expect(stub.getTotalSubmissions()).toBe(1);
  });

  test("3. cancel wins before send -> wallet receives 0 sends and trade refuses", async () => {
    const worker = await loadFreshWorker();
    const storage = createCasStorage();
    const stub = createStubWallet();
    const env = { storage, wallet: stub.wallet };

    const cancelled = await worker.cancel({ action_id: "cancel_1", target: "act_cancel_win" }, env);
    expect(cancelled.state).toBe("cancelled");

    await expect(worker.trade(makeTradeCall("act_cancel_win"), env)).rejects.toThrow(/cancelled before sending/i);
    expect(stub.getTotalSubmissions()).toBe(0);
  });

  test("4. trade wins claim (paused inside wallet_sendCalls) -> concurrent cancel never reports cancelled, concurrent status while inFlight returns resting (never burns / never not_found)", async () => {
    const worker = await loadFreshWorker();
    const storage = createCasStorage();

    let enteredSend!: () => void;
    const sendEntered = new Promise<void>((r) => {
      enteredSend = r;
    });
    let releaseSend!: () => void;
    const sendGate = new Promise<void>((r) => {
      releaseSend = r;
    });

    const stub = createStubWallet({
      onBeforeSend: async () => {
        enteredSend();
        await sendGate;
      },
    });
    const env = { storage, wallet: stub.wallet };

    const tradePromise = worker.trade(makeTradeCall("act_inflight"), env);
    await sendEntered;

    const cancelRes = await worker.cancel({ action_id: "cancel_2", target: "act_inflight" }, env);
    expect(cancelRes.state).not.toBe("cancelled");
    expect(cancelRes.state).toBe("resting");

    const statusDuringSend = await worker.status({ action_id: "act_inflight" }, env);
    expect(statusDuringSend.state).toBe("resting");
    const snap = storage.snapshot().data as { burned?: Record<string, boolean> };
    expect(snap?.burned?.act_inflight).toBeUndefined();

    releaseSend();
    const tradeRes = await tradePromise;
    expect(tradeRes.state).toBe("filled");
  });

  test("5. Worker crashed before wallet received request_id -> fresh worker status gets 5730, burns action_id, returns not_found; non-5730 RPC outage throws venue_down and does NOT burn", async () => {
    const worker1 = await loadFreshWorker();
    const storage = createCasStorage();
    const stub = createStubWallet({
      onBeforeSend: async () => {
        // Worker crashes after claiming in storage, BEFORE wallet receives the send.
        throw new Error("worker crashed before wallet send");
      },
    });
    const env = { storage, wallet: stub.wallet };

    await expect(worker1.trade(makeTradeCall("act_crash_before"), env)).rejects.toThrow(/worker crashed/i);
    expect(stub.getTotalSubmissions()).toBe(0);

    // Fresh worker: first hit a non-5730 RPC outage -> throws venue_down and does NOT burn.
    const worker2 = await loadFreshWorker();
    stub.setRpcDownError(new Error("RPC connection refused"));
    let rpcErr: (Error & { kind?: string }) | null = null;
    try {
      await worker2.status({ action_id: "act_crash_before" }, env);
    } catch (e) {
      rpcErr = e as Error & { kind?: string };
    }
    expect(rpcErr?.kind).toBe("venue_down");
    const snapAfterOutage = storage.snapshot().data as {
      orders?: Record<string, unknown>;
      burned?: Record<string, boolean>;
    };
    expect(snapAfterOutage?.burned?.act_crash_before).toBeUndefined();
    expect(snapAfterOutage?.orders?.act_crash_before).toBeDefined();

    // RPC recovers -> wallet returns 5730 Unknown batch id -> status burns action_id and returns not_found.
    stub.setRpcDownError(null);
    const st = await worker2.status({ action_id: "act_crash_before" }, env);
    expect(st.state).toBe("not_found");
    const snapAfter5730 = storage.snapshot().data as {
      orders?: Record<string, unknown>;
      burned?: Record<string, boolean>;
    };
    expect(snapAfter5730?.burned?.act_crash_before).toBe(true);
    expect(snapAfter5730?.orders?.act_crash_before).toBeUndefined();
  });

  test("6. Orb B's status for Orb A's action (separate env.storage per orb) returns not_found", async () => {
    const worker = await loadFreshWorker();
    const storageA = createCasStorage();
    const storageB = createCasStorage();
    const stubA = createStubWallet({ address: ORB_ADDRESS });
    const stubB = createStubWallet({ address: "0x3333333333333333333333333333333333333333" });

    const rA = await worker.trade(makeTradeCall("act_orb_a"), { storage: storageA, wallet: stubA.wallet });
    expect(rA.state).toBe("filled");

    const sB = await worker.status({ action_id: "act_orb_a" }, { storage: storageB, wallet: stubB.wallet });
    expect(sB.state).toBe("not_found");
  });

  test("7. Slow clock.5s poll (paused RPC) does NOT delay concurrent trade or cancel", async () => {
    const worker = await loadFreshWorker();
    const storage = createCasStorage();

    let releaseClockRpc!: () => void;
    const clockRpcGate = new Promise<void>((r) => {
      releaseClockRpc = r;
    });

    const stub = createStubWallet({
      onEthCall: async () => {
        await clockRpcGate;
      },
    });
    const env = { storage, wallet: stub.wallet };

    const t0 = Date.now();
    // Fire clock.5s — it must return immediately without awaiting the paused eth_call.
    await worker.on("clock.5s", {}, env);
    const tradeRes = await worker.trade(makeTradeCall("act_during_clock"), env);
    const cancelRes = await worker.cancel({ action_id: "cancel_during_clock", target: "act_other" }, env);
    const elapsed = Date.now() - t0;

    expect(tradeRes.state).toBe("filled");
    expect(cancelRes.state).toBe("cancelled");
    expect(elapsed).toBeLessThan(1000);

    releaseClockRpc();
  });
});
