// A host-broadcast send that fails to go out, and status checks that overlap (12.3 re-check, items 1 and 7).
import { describe, expect, test } from "bun:test";
import {
  type AccountRef,
  type ActionContext,
  type EngineSession,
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
const ACCOUNT: AccountRef = { engineRef: "e-1", address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", family: "eip155", accountType: "eoa" };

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
const engine: EngineSession = {
  descriptor: {
    id: "host-broadcast",
    name: "Host broadcast",
    kinds: ["wallet"],
    families: ["eip155"],
    chains: "any",
    custody: "local",
    account: "eoa",
    export: "none",
    config: [],
    broadcastByChain: () => "host",
    capabilities: { atomicBatch: true, gasSponsorship: false, sessionKeys: false, signMessage: false, signTypedData: false },
  },
  async health() {
    return { ok: true, detail: "", latencyMs: 0 };
  },
  async createAccount() {
    return ACCOUNT;
  },
  async prepare() {
    return { id: TX, broadcast: "host", payload: {}, signedBytes: "0xf00d", txHash: TX };
  },
  async submit(p) {
    return { id: p.id };
  },
  async status(id) {
    return { id, state: "unknown" };
  },
};

function pipelineWith(broadcast: () => Promise<Hex>, status: SendStatus) {
  const store = createInMemoryPipelineStore();
  const asked: { signedBytes?: Hex }[] = [];
  const pipeline = createSigningPipeline({
    getAction: () => action,
    getKillLevel: () => "none",
    engine,
    store,
    simulate: async () => ({ ok: true, outflows: { [TOKEN_IN]: 1000n }, inflows: { [TOKEN_OUT]: 600n } }),
    getNextNonce: async () => 0,
    broadcastRawTransaction: broadcast,
    getTxStatus: async (_hash, _chain, resend) => {
      asked.push({ signedBytes: resend?.signedBytes });
      return status;
    },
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
    const { store, sign, asked } = pipelineWith(
      async () => {
        throw new Error("RPC eth_sendRawTransaction error: insufficient funds");
      },
      { id: TX, state: "failed", txHash: TX, detail: "the node refused it" },
    );
    await expect(sign()).rejects.toThrow("insufficient funds");
    expect(asked[0]?.signedBytes).toBe("0xf00d");
    expect([...store.intents.values()].map((i) => i.state)).toEqual(["failed"]);
    expect(store.getPendingIntents()).toEqual([]);
  });

  test("the node has it anyway (a timeout on the send): it is in flight, under its own hash", async () => {
    const { store, sign } = pipelineWith(
      async () => {
        throw new Error("fetch failed");
      },
      { id: TX, state: "pending", txHash: TX },
    );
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
