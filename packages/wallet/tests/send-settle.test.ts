// A host-broadcast send that fails to go out, and status checks that overlap (12.3 re-check, items 1 and 7).
import { describe, expect, test } from "bun:test";
import {
  type AccountRef,
  type ActionContext,
  type ProviderSession,
  type Hex,
  type SendStatus,
  createInMemoryPipelineStore,
  createSigningPipeline,
  encodeErc20Approve,
  settleSend,
} from "../src/index";

const TOKEN_IN: Hex = "0x1111111111111111111111111111111111111111";
const TOKEN_OUT: Hex = "0x2222222222222222222222222222222222222222";
const ROUTER: Hex = "0x3333333333333333333333333333333333333333";
const CHECK: Hex = "0x5555555555555555555555555555555555555555";
const TX: Hex = `0x${"ab".repeat(32)}`;
const ACCOUNT: AccountRef = { providerRef: "e-1", address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", family: "eip155", accountType: "eoa" };

const action: ActionContext = {
  actionId: "act-1",
  state: "sent",
  orbId: 1,
  sectorMode: "live",
  releaseHash: "rel",
  trustedReleaseHash: "rel",
  inDoorInvocation: true,
  limits: { inAsset: TOKEN_IN, outAsset: TOKEN_OUT, maxIn: 1000n, minOut: 500n, expiry: Date.now() + 60_000 },
};

// An engine whose transactions the host broadcasts: it only signs.
const engine: ProviderSession = {
  descriptor: {
    id: "host-broadcast",
    name: "Host broadcast",
    kinds: ["wallet"],
    chainTypes: { eip155: { accounts: ["eoa"] } },
    custody: "local",
    export: "none",
    config: [],
    broadcastByChain: () => "host",
    capabilities: { atomicBatch: true, gasSponsorship: false, sessionKeys: false, signMessage: false, signTypedData: false },
  },
  async health() {
    return { ok: true, detail: "", latencyMs: 0 };
  },
  async covers() {
    return { ok: true as const };
  },
  async createAddress() {
    return ACCOUNT;
  },
  async sign() {
    return { id: TX, signedBytes: "0xf00d" as const };
  },
  async status(id) {
    return { id, state: "unknown" };
  },
};

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const OTHER = "0x0000000000000000000000009999999999999999999999999999999999999999";
function padAddr(addr: string): string {
  return `0x${addr.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
}
function padAmount(n: bigint): string {
  return `0x${n.toString(16).padStart(64, "0")}`;
}

function pipelineWith(
  onSend: (callIndex: number, rawTx: string) => Response | Promise<Response>,
) {
  const store = createInMemoryPipelineStore();
  const asked: { signedBytes?: string }[] = [];
  let sendCalls = 0;
  const stubFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { id: number; method: string; params?: unknown[] };
    const reply = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        headers: { "content-type": "application/json" },
      });
    switch (body.method) {
      case "eth_simulateV1":
        return reply([
          {
            calls: [
              {
                status: "0x1",
                logs: [
                  { address: TOKEN_IN, topics: [TRANSFER_TOPIC, padAddr(ACCOUNT.address), OTHER], data: padAmount(1000n) },
                  { address: TOKEN_OUT, topics: [TRANSFER_TOPIC, OTHER, padAddr(ACCOUNT.address)], data: padAmount(600n) },
                ],
              },
            ],
          },
        ]);
      case "eth_getTransactionCount":
        return reply("0x0");
      case "eth_getBlockByNumber":
        return reply({ baseFeePerGas: "0x3b9aca00" });
      case "eth_maxPriorityFeePerGas":
        return reply("0x3b9aca00");
      case "eth_getTransactionReceipt":
        return reply(null);
      case "eth_sendRawTransaction": {
        sendCalls += 1;
        const rawTx = String(body.params?.[0] ?? "");
        if (sendCalls >= 2) asked.push({ signedBytes: rawTx });
        return onSend(sendCalls, rawTx);
      }
      default:
        return reply(null);
    }
  }) as typeof fetch;
  const pipeline = createSigningPipeline({
    getAction: () => action,
    getKillLevel: () => "none",
    provider: engine,
    store,
    node: () => ({ url: "http://stub.local", fetch: stubFetch }),
  });
  const sign = () =>
    pipeline.sign({
      actionId: "act-1",
      account: ACCOUNT,
      accountId: "wa_1",
      chain: "eip155:31337",
      calls: [
        { to: TOKEN_IN, data: encodeErc20Approve(ROUTER, 1000n), value: 0n },
        { to: ROUTER, data: "0x12345678", value: 0n },
      ],
      allowedContracts: [TOKEN_IN, ROUTER],
      checkContract: CHECK,
    });
  return { store, sign, asked };
}

describe("a send that fails to go out", () => {
  test("refused for good: the send is failed, so its budget frees and a retry signs again", async () => {
    const { store, sign, asked } = pipelineWith(() =>
      new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "insufficient funds" } }),
        { headers: { "content-type": "application/json" } },
      ),
    );
    await expect(sign()).rejects.toThrow("insufficient funds");
    expect(asked[0]?.signedBytes).toBe("0xf00d");
    expect([...store.intents.values()].map((i) => i.state)).toEqual(["failed"]);
    expect(store.getPendingIntents()).toEqual([]);
  });

  test("the node has it anyway (a timeout on the send): it is in flight, under its own hash", async () => {
    const { store, sign } = pipelineWith((callIndex) => {
      if (callIndex === 1) throw new Error("fetch failed");
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "already known" } }),
        { headers: { "content-type": "application/json" } },
      );
    });
    const out = await sign();
    expect(out.handleId).toBe(TX);
    expect(out.status.state).toBe("pending");
    expect([...store.intents.values()].map((i) => i.state)).toEqual(["submitted"]);
  });
});

describe("settling a send", () => {
  test("two status checks that overlap journal its fee once", () => {
    const store = createInMemoryPipelineStore();
    const { intent } = store.reserveAndPersistIntent({ actionId: "a", accountId: "wa", chain: "eip155:1", intentHash: "h" });
    store.updateIntent(intent.id, { state: "submitted", txHash: TX });
    const seen = { ...intent, state: "submitted" as const, txHash: TX };
    const confirmed: SendStatus = { id: TX, state: "confirmed", txHash: TX, gasUsed: 21_000n, effectiveGasPrice: 2n, l1Fee: 5n };
    // Both read "submitted" before either wrote.
    expect(settleSend(store, seen, confirmed)).toBe("confirmed");
    expect(settleSend(store, seen, confirmed)).toBe("confirmed");
    expect(store.journal.length).toBe(1);
    expect(store.journal[0]!.feeWei).toBe(42_005n);
  });

  test("a status still in flight never moves a settled send back", () => {
    const store = createInMemoryPipelineStore();
    const { intent } = store.reserveAndPersistIntent({ actionId: "a", accountId: "wa", chain: "eip155:1", intentHash: "h" });
    store.updateIntent(intent.id, { state: "confirmed", txHash: TX });
    expect(settleSend(store, { ...intent, state: "confirmed" }, { id: TX, state: "pending" })).toBe("confirmed");
    expect([...store.intents.values()][0]!.state).toBe("confirmed");
  });

  test("a late in-flight status, read while the send was signing, never reopens it once another check settled it", () => {
    const store = createInMemoryPipelineStore();
    const { intent } = store.reserveAndPersistIntent({ actionId: "a", accountId: "wa", chain: "eip155:1", intentHash: "h" });
    store.updateIntent(intent.id, { state: "signing", txHash: TX });
    // Both checks read the send while it was `signing`; one is answered "confirmed", the other, later, "pending".
    const seen = { ...intent, state: "signing" as const, txHash: TX };
    const confirmed: SendStatus = { id: TX, state: "confirmed", txHash: TX, gasUsed: 21_000n, effectiveGasPrice: 2n };
    expect(settleSend(store, seen, confirmed)).toBe("confirmed");
    settleSend(store, seen, { id: TX, state: "pending" });
    expect([...store.intents.values()][0]!.state).toBe("confirmed");
    // A third check that confirms again journals nothing more.
    settleSend(store, { ...seen, state: "submitted" }, confirmed);
    expect(store.journal.length).toBe(1);
  });
});
