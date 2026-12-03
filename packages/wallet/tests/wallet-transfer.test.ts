import { describe, expect, test } from "bun:test";
import { parseTransaction } from "viem";
import {
  ALLOWLIST_WAIT_MS,
  localEnginePlugin,
  recover,
  transfer,
  WalletCallRefused,
  type AddressNetworkRecord,
  type AllowlistRecord,
  type Caip2,
  type EngineSession,
  type Hex,
  type NetworkInfo,
  type OrbAddressRecord,
  type OrbInfo,
  type SecretStore,
  type SendStatus,
  type WalletBooks,
  type WalletSendRecord,
  type WalletStore,
} from "../src";

const HSK: Caip2 = "eip155:177";
const EXTERNAL_ADDR = "0x1111111111111111111111111111111111111111";
const ORB_A_ADDR = "0x2222222222222222222222222222222222222222";
const ORB_B_ADDR = "0x3333333333333333333333333333333333333333";

function makeMemorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(k) { return map.get(k); },
    async set(k, v) { map.set(k, v); },
    async delete(k) { map.delete(k); },
  };
}

interface PostedTransfer {
  seq: number;
  sectorId: number;
  orbId: number;
  transferId: string;
  kind: "withdrawal" | "transfer";
  asset: string;
  amount: bigint;
  decimals: number;
  counterAccount: "external" | "transfer";
  fee?: { asset: string; amount: bigint; decimals: number };
  at: number;
}

interface PostedGasBurned {
  seq: number;
  sectorId: number;
  orbId: number;
  entry: string;
  asset: string;
  decimals: number;
  fee: bigint;
  at: number;
}

function makeInMemoryBooks() {
  let nextSeq = 1;
  const transfers: PostedTransfer[] = [];
  const gasBurned: PostedGasBurned[] = [];
  const seenEntries = new Map<string, number>();

  const books: WalletBooks = {
    postTransfer(input) {
      const key = `transfer:${input.transferId}:${input.orbId}`;
      const existing = seenEntries.get(key);
      if (existing !== undefined) return existing;
      const seq = nextSeq++;
      seenEntries.set(key, seq);
      transfers.push({ seq, ...input });
      return seq;
    },
    postGasBurned(input) {
      if (input.fee <= 0n) return null;
      const key = `${input.entry}:${input.orbId}`;
      const existing = seenEntries.get(key);
      if (existing !== undefined) return existing;
      const seq = nextSeq++;
      seenEntries.set(key, seq);
      gasBurned.push({ seq, ...input });
      return seq;
    },
  };

  return { books, transfers, gasBurned };
}

function makeTestStore(init?: {
  orbs?: OrbInfo[];
  addresses?: OrbAddressRecord[];
  networks?: NetworkInfo[];
  allowlist?: AllowlistRecord[];
  sends?: WalletSendRecord[];
}) {
  const orbs = new Map<number, OrbInfo>((init?.orbs ?? []).map((o) => [o.id, o]));
  const addresses = new Map<string, OrbAddressRecord>((init?.addresses ?? []).map((a) => [a.id, a]));
  const addressNetworks = new Map<string, AddressNetworkRecord>();
  const networks = new Map<Caip2, NetworkInfo>((init?.networks ?? []).map((n) => [n.network, n]));
  const allowlist = new Map<string, AllowlistRecord>(
    (init?.allowlist ?? []).map((a) => [`${a.sectorId}:${a.network}:${a.address.toLowerCase()}`, a]),
  );
  const sends = new Map<string, WalletSendRecord>((init?.sends ?? []).map((s) => [s.id, s]));
  const sendsByIntent = new Map<string, WalletSendRecord>((init?.sends ?? []).map((s) => [s.intentHash, s]));

  const store: WalletStore = {
    findOrb: (id) => orbs.get(id) ?? null,
    findAddress: (id) => addresses.get(id) ?? null,
    findLiveOrbAddress: (orbId, chainType) => {
      for (const a of addresses.values()) {
        if (a.orbId === orbId && a.chainType === chainType && a.releasedAt === null) return a;
      }
      return null;
    },
    insertAddress(input) {
      const rec: OrbAddressRecord = { ...input, releasedAt: null };
      addresses.set(rec.id, rec);
      return rec;
    },
    findAddressNetwork: (addressId, network) => addressNetworks.get(`${addressId}:${network}`) ?? null,
    listAddressNetworks: (addressId) => [...addressNetworks.values()].filter((r) => r.addressId === addressId),
    upsertAddressNetwork(input) {
      addressNetworks.set(`${input.addressId}:${input.network}`, input);
      return input;
    },
    findNetwork: (n) => networks.get(n) ?? null,
    findAllowlist: (sectorId, network, addr) =>
      allowlist.get(`${sectorId}:${network}:${addr.toLowerCase()}`) ?? null,
    reserveTransfer(input) {
      const existing = sendsByIntent.get(input.intentHash);
      if (existing) return { send: existing, created: false };
      const rec: WalletSendRecord = {
        id: `send-${sends.size + 1}`,
        actionId: input.actionId,
        addressId: input.addressId,
        network: input.network,
        intentHash: input.intentHash,
        state: "reserved",
      };
      sends.set(rec.id, rec);
      sendsByIntent.set(input.intentHash, rec);
      return { send: rec, created: true };
    },
    updateSend(id, patch) {
      const cur = sends.get(id);
      if (!cur) return;
      const updated = { ...cur, ...patch };
      sends.set(id, updated);
      sendsByIntent.set(updated.intentHash, updated);
    },
    settleSend(id, patch) {
      const cur = sends.get(id);
      if (!cur) return false;
      if (cur.state === "confirmed" || cur.state === "reverted" || cur.state === "failed") return false;
      const updated = { ...cur, ...patch };
      sends.set(id, updated);
      sendsByIntent.set(updated.intentHash, updated);
      return true;
    },
    listUnsettledSends: () =>
      [...sends.values()].filter(
        (s) => s.state !== "confirmed" && s.state !== "reverted" && s.state !== "failed",
      ),
  };

  return { store, sends, allowlist };
}

function makeRpcFetch(handlers: Record<string, (params: unknown[]) => unknown>): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      id?: number;
      method: string;
      params?: unknown[];
    };
    const fn = handlers[body.method];
    if (!fn) {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, error: { message: `unexpected ${body.method}` } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    const result = fn(body.params ?? []);
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

function makeFakeEngineBroadcast(opts: {
  statusSequence: SendStatus[];
}): { engine: EngineSession; sendCount: () => number } {
  let sends = 0;
  let statusIdx = 0;
  const engine: EngineSession = {
    descriptor: {
      id: "fake-4337",
      name: "Fake 4337",
      kinds: ["wallet"],
      chainTypes: { eip155: { accounts: ["smart-4337"] } },
      custody: "remote-mpc",
      export: "none",
      config: [],
      broadcastByChain: () => "engine",
      capabilities: {
        atomicBatch: true,
        gasSponsorship: true,
        sessionKeys: false,
        signMessage: false,
        signTypedData: false,
      },
    },
    async health() { return { ok: true, detail: "ok", latencyMs: 1 }; },
    async covers() { return { ok: true }; },
    async createAddress() {
      return { engineRef: "ref", address: ORB_A_ADDR as Hex, family: "eip155", accountType: "smart-4337" };
    },
    async send(req) {
      sends += 1;
      const id = `0x${String(sends).padStart(64, "a")}` as Hex;
      req.onPrepared?.({ id, userOpHash: id });
      return { id, userOpHash: id };
    },
    async status() {
      const s = opts.statusSequence[Math.min(statusIdx, opts.statusSequence.length - 1)]!;
      statusIdx += 1;
      return s;
    },
  };
  return { engine, sendCount: () => sends };
}

describe("12.3k M2: wallet transfer and recover", () => {
  test("1) 24h allowlist waiting period, 2) orb-to-orb posts transfer on both without external, 3) archived orb withdraws (P16), 4) paper orb refuses", async () => {
    const local = localEnginePlugin.connect({
      config: { passphrase: "test-passphrase-123" },
      secrets: makeMemorySecrets(),
    });
    const accA = await local.createAddress({ chainType: "eip155", idempotencyKey: "a", label: "a" });
    const accB = await local.createAddress({ chainType: "eip155", idempotencyKey: "b", label: "b" });
    const accArchived = await local.createAddress({ chainType: "eip155", idempotencyKey: "c", label: "c" });
    const accPaper = await local.createAddress({ chainType: "eip155", idempotencyKey: "p", label: "p" });

    let txSeq = 0;
    const nodeFetch = makeRpcFetch({
      eth_getTransactionCount: () => "0x0",
      eth_gasPrice: () => "0x3b9aca00", // 1 gwei
      eth_sendRawTransaction: () => `0x${String(++txSeq).padStart(64, "1")}`,
      eth_getTransactionReceipt: (params) => ({
        transactionHash: params[0],
        status: "0x1",
        blockHash: "0x" + "0".repeat(64),
        blockNumber: "0x10",
        gasUsed: "0x5208", // 21000
        effectiveGasPrice: "0x3b9aca00", // 1 gwei -> fee = 21000 * 1e9 = 21_000_000_000_000
        logs: [],
      }),
    });

    const t0 = 1_700_000_000_000;
    const { store } = makeTestStore({
      orbs: [
        { id: 1, sectorId: 1, name: "orb-a", state: "active", sectorMode: "live" },
        { id: 2, sectorId: 1, name: "orb-b", state: "active", sectorMode: "live" },
        { id: 3, sectorId: 1, name: "orb-archived", state: "archived", sectorMode: "live" },
        { id: 4, sectorId: 2, name: "orb-paper", state: "active", sectorMode: "paper" },
      ],
      addresses: [
        { id: "addr-a", sectorId: 1, orbId: 1, chainType: "eip155", engineConnectionId: "local", engineRef: accA.engineRef, address: accA.address, accountType: accA.accountType, provisioningId: "a", createdAt: t0, releasedAt: null },
        { id: "addr-b", sectorId: 1, orbId: 2, chainType: "eip155", engineConnectionId: "local", engineRef: accB.engineRef, address: accB.address, accountType: accB.accountType, provisioningId: "b", createdAt: t0, releasedAt: null },
        { id: "addr-arch", sectorId: 1, orbId: 3, chainType: "eip155", engineConnectionId: "local", engineRef: accArchived.engineRef, address: accArchived.address, accountType: accArchived.accountType, provisioningId: "c", createdAt: t0, releasedAt: null },
        { id: "addr-paper", sectorId: 2, orbId: 4, chainType: "eip155", engineConnectionId: "local", engineRef: accPaper.engineRef, address: accPaper.address, accountType: accPaper.accountType, provisioningId: "p", createdAt: t0, releasedAt: null },
      ],
      networks: [
        { network: HSK, chainType: "eip155", node: { url: "http://hsk.local", fetch: nodeFetch }, nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 } },
      ],
      allowlist: [
        { sectorId: 1, network: HSK, address: EXTERNAL_ADDR, label: "cold", addedAt: t0 },
      ],
    });
    const { books, transfers } = makeInMemoryBooks();
    const deps = { store, books, getEngine: async () => local };

    // 1a) Not allowlisted -> refused
    await expect(
      transfer(deps, {
        sectorId: 1,
        from: { addressId: "addr-a" },
        to: { external: "0x9999999999999999999999999999999999999999" },
        network: HSK,
        asset: { network: HSK, kind: "native" },
        amount: 1000n,
        now: t0 + ALLOWLIST_WAIT_MS + 1,
      }),
    ).rejects.toThrow("not in the allowlist");

    // 1b) Allowlisted < 24h -> refused
    await expect(
      transfer(deps, {
        sectorId: 1,
        from: { addressId: "addr-a" },
        to: { external: EXTERNAL_ADDR },
        network: HSK,
        asset: { network: HSK, kind: "native" },
        amount: 1000n,
        now: t0 + 1000,
      }),
    ).rejects.toThrow("24-hour waiting period");

    // 2) Orb-to-orb posts `transfer` on both without changing `external`, with fee leg on sender
    const o2o = await transfer(deps, {
      transferId: "tx-o2o",
      sectorId: 1,
      from: { addressId: "addr-a" },
      to: { addressId: "addr-b" },
      network: HSK,
      asset: { network: HSK, kind: "native" },
      amount: 500_000n,
      now: t0 + 1000,
    });
    expect(o2o.feeWei).toBe(21_000_000_000_000n);
    expect(transfers).toHaveLength(2);
    expect(transfers[0]).toMatchObject({
      orbId: 1,
      kind: "transfer",
      counterAccount: "transfer",
      amount: -500_000n,
      asset: "native:eip155:177",
      fee: { asset: "native:eip155:177", amount: 21_000_000_000_000n, decimals: 18 },
    });
    expect(transfers[1]).toMatchObject({
      orbId: 2,
      kind: "transfer",
      counterAccount: "transfer",
      amount: 500_000n,
      asset: "native:eip155:177",
    });
    expect(transfers[1]!.fee).toBeUndefined();

    // 3) Archived orb can still withdraw after 24h (P16)
    const archW = await transfer(deps, {
      transferId: "tx-arch",
      sectorId: 1,
      from: { addressId: "addr-arch" },
      to: { external: EXTERNAL_ADDR },
      network: HSK,
      asset: { network: HSK, kind: "native" },
      amount: 250_000n,
      now: t0 + ALLOWLIST_WAIT_MS + 1,
    });
    expect(archW.amount).toBe(250_000n);
    expect(transfers[2]).toMatchObject({
      orbId: 3,
      kind: "withdrawal",
      counterAccount: "external",
      amount: -250_000n,
    });

    // 4) Paper orb refuses transfer
    await expect(
      transfer(deps, {
        sectorId: 2,
        from: { addressId: "addr-paper" },
        to: { external: EXTERNAL_ADDR },
        network: HSK,
        asset: { network: HSK, kind: "native" },
        amount: 1000n,
        now: t0 + ALLOWLIST_WAIT_MS + 1,
      }),
    ).rejects.toThrow('paper orb "orb-paper" refuses transfer (tools/transfer.mdx rule 2)');
  });

  test("5) broadcast=engine polls until confirmed and NEVER posts to books on pending/unknown timeout", async () => {
    const t0 = 1_700_000_000_000;
    const { store } = makeTestStore({
      orbs: [{ id: 1, sectorId: 1, name: "orb-a", state: "active", sectorMode: "live" }],
      addresses: [
        { id: "addr-a", sectorId: 1, orbId: 1, chainType: "eip155", engineConnectionId: "eng", engineRef: "ref", address: ORB_A_ADDR, accountType: "smart-4337", provisioningId: "a", createdAt: t0, releasedAt: null },
      ],
      networks: [
        { network: HSK, chainType: "eip155", node: { url: "http://hsk.local" }, nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 } },
      ],
      allowlist: [{ sectorId: 1, network: HSK, address: EXTERNAL_ADDR, label: "cold", addedAt: t0 - ALLOWLIST_WAIT_MS }],
    });
    const { books, transfers } = makeInMemoryBooks();

    // Pending timeout: must throw 503 and NOT post to books
    const pendingEng = makeFakeEngineBroadcast({
      statusSequence: [{ id: "0xaa", state: "pending" }],
    });
    await expect(
      transfer(
        { store, books, getEngine: async () => pendingEng.engine },
        {
          transferId: "tx-timeout",
          sectorId: 1,
          from: { addressId: "addr-a" },
          to: { external: EXTERNAL_ADDR },
          network: HSK,
          asset: { network: HSK, kind: "native" },
          amount: 1000n,
          receiptTimeoutMs: 40,
          pollIntervalMs: 10,
          now: t0,
        },
      ),
    ).rejects.toThrow("timed out waiting for engine transfer confirmation");
    expect(transfers).toHaveLength(0);

    // Retry with same transferId once engine confirms: does NOT call engine.send a second time, posts once
    const confirmedEng = makeFakeEngineBroadcast({
      statusSequence: [
        { id: "0xaa", state: "pending" },
        { id: "0xaa", state: "confirmed", txHash: ("0x" + "b".repeat(64)) as Hex, gasUsed: 50_000n, effectiveGasPrice: 2_000_000_000n },
      ],
    });
    const res = await transfer(
      { store, books, getEngine: async () => confirmedEng.engine },
      {
        transferId: "tx-timeout",
        sectorId: 1,
        from: { addressId: "addr-a" },
        to: { external: EXTERNAL_ADDR },
        network: HSK,
        asset: { network: HSK, kind: "native" },
        amount: 1000n,
        receiptTimeoutMs: 500,
        pollIntervalMs: 10,
        now: t0,
      },
    );
    expect(confirmedEng.sendCount()).toBe(0);
    expect(res.feeWei).toBe(100_000_000_000_000n);
    expect(transfers).toHaveLength(1);
  });

  test("M1 (Bug 1): orb-paid transfer posts gas as a fee leg in the same entry; retry posts once", async () => {
    const local = localEnginePlugin.connect({
      config: { passphrase: "test-passphrase-123" },
      secrets: makeMemorySecrets(),
    });
    const accA = await local.createAddress({ chainType: "eip155", idempotencyKey: "m1", label: "m1" });
    let broadcastCount = 0;
    const nodeFetch = makeRpcFetch({
      eth_getTransactionCount: () => "0x0",
      eth_gasPrice: () => "0x3b9aca00",
      eth_sendRawTransaction: () => {
        broadcastCount += 1;
        return "0x" + "c".repeat(64);
      },
      eth_getTransactionReceipt: (params) => ({
        transactionHash: params[0],
        status: "0x1",
        blockHash: "0x" + "0".repeat(64),
        blockNumber: "0x10",
        gasUsed: "0x5208",
        effectiveGasPrice: "0x3b9aca00",
        l1Fee: "0x64", // 100 wei
        logs: [],
      }),
    });

    const t0 = 1_700_000_000_000;
    const { store } = makeTestStore({
      orbs: [{ id: 1, sectorId: 1, name: "orb-a", state: "active", sectorMode: "live" }],
      addresses: [
        { id: "addr-a", sectorId: 1, orbId: 1, chainType: "eip155", engineConnectionId: "local", engineRef: accA.engineRef, address: accA.address, accountType: accA.accountType, provisioningId: "m1", createdAt: t0, releasedAt: null },
      ],
      networks: [
        { network: HSK, chainType: "eip155", node: { url: "http://hsk.local", fetch: nodeFetch }, nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 } },
      ],
      allowlist: [{ sectorId: 1, network: HSK, address: EXTERNAL_ADDR, label: "cold", addedAt: t0 - ALLOWLIST_WAIT_MS }],
    });
    const { books, transfers } = makeInMemoryBooks();
    const deps = { store, books, getEngine: async () => local };

    const r1 = await transfer(deps, {
      transferId: "tx-idemp",
      sectorId: 1,
      from: { addressId: "addr-a" },
      to: { external: EXTERNAL_ADDR },
      network: HSK,
      asset: { network: HSK, kind: "native" },
      amount: 100_000n,
      now: t0,
    });
    const r2 = await transfer(deps, {
      transferId: "tx-idemp",
      sectorId: 1,
      from: { addressId: "addr-a" },
      to: { external: EXTERNAL_ADDR },
      network: HSK,
      asset: { network: HSK, kind: "native" },
      amount: 100_000n,
      now: t0,
    });

    expect(broadcastCount).toBe(1);
    expect(r1.feeWei).toBe(21_000_000_000_100n);
    expect(r2.feeWei).toBe(21_000_000_000_100n);
    expect(transfers).toHaveLength(1);
    expect(transfers[0]!.fee).toEqual({
      asset: "native:eip155:177",
      amount: 21_000_000_000_100n,
      decimals: 18,
    });
  });

  test("M2 (Bug 4 / P7): orb-to-orb across two live sectors is refused before any engine/chain call", async () => {
    let engineCalled = false;
    const t0 = 1_700_000_000_000;
    const { store } = makeTestStore({
      orbs: [
        { id: 1, sectorId: 1, name: "orb-s1", state: "active", sectorMode: "live" },
        { id: 2, sectorId: 2, name: "orb-s2", state: "active", sectorMode: "live" },
      ],
      addresses: [
        { id: "addr-s1", sectorId: 1, orbId: 1, chainType: "eip155", engineConnectionId: "local", engineRef: "r1", address: ORB_A_ADDR, accountType: "eoa", provisioningId: "1", createdAt: t0, releasedAt: null },
        { id: "addr-s2", sectorId: 2, orbId: 2, chainType: "eip155", engineConnectionId: "local", engineRef: "r2", address: ORB_B_ADDR, accountType: "eoa", provisioningId: "2", createdAt: t0, releasedAt: null },
      ],
      networks: [
        { network: HSK, chainType: "eip155", node: { url: "http://hsk.local" }, nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 } },
      ],
    });
    const { books } = makeInMemoryBooks();

    await expect(
      transfer(
        {
          store,
          books,
          getEngine: async () => {
            engineCalled = true;
            throw new Error("should not be called");
          },
        },
        {
          sectorId: 1,
          from: { addressId: "addr-s1" },
          to: { addressId: "addr-s2" },
          network: HSK,
          asset: { network: HSK, kind: "native" },
          amount: 1000n,
          now: t0,
        },
      ),
    ).rejects.toThrow("orb-to-orb transfer must stay within one sector");
    expect(engineCalled).toBe(false);
  });

  test("M4: reverted orb withdraw posts fee-only entry once; retry posts no second fee; failed send posts no fee", async () => {
    const t0 = 1_700_000_000_000;
    const { store } = makeTestStore({
      orbs: [{ id: 1, sectorId: 1, name: "orb-a", state: "active", sectorMode: "live" }],
      addresses: [
        { id: "addr-a", sectorId: 1, orbId: 1, chainType: "eip155", engineConnectionId: "eng", engineRef: "ref", address: ORB_A_ADDR, accountType: "smart-4337", provisioningId: "a", createdAt: t0, releasedAt: null },
      ],
      networks: [
        { network: HSK, chainType: "eip155", node: { url: "http://hsk.local" }, nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 } },
      ],
      allowlist: [{ sectorId: 1, network: HSK, address: EXTERNAL_ADDR, label: "cold", addedAt: t0 - ALLOWLIST_WAIT_MS }],
    });
    const { books, transfers, gasBurned } = makeInMemoryBooks();

    const revertedEng = makeFakeEngineBroadcast({
      statusSequence: [
        { id: "0xrev", state: "reverted", txHash: ("0x" + "e".repeat(64)) as Hex, gasUsed: 30_000n, effectiveGasPrice: 1_000_000_000n },
      ],
    });

    let err1: unknown;
    try {
      await transfer(
        { store, books, getEngine: async () => revertedEng.engine },
        {
          transferId: "tx-rev",
          sectorId: 1,
          from: { addressId: "addr-a" },
          to: { external: EXTERNAL_ADDR },
          network: HSK,
          asset: { network: HSK, kind: "native" },
          amount: 1000n,
          now: t0,
        },
      );
    } catch (e) {
      err1 = e;
    }
    expect(err1).toBeInstanceOf(WalletCallRefused);
    expect((err1 as WalletCallRefused).settled).toBe("reverted");
    expect(transfers).toHaveLength(0);
    expect(gasBurned).toHaveLength(1);
    expect(gasBurned[0]!.fee).toBe(30_000_000_000_000n);

    // Retry with same transferId: still reverted, NO second gasBurned entry
    await expect(
      transfer(
        { store, books, getEngine: async () => revertedEng.engine },
        {
          transferId: "tx-rev",
          sectorId: 1,
          from: { addressId: "addr-a" },
          to: { external: EXTERNAL_ADDR },
          network: HSK,
          asset: { network: HSK, kind: "native" },
          amount: 1000n,
          now: t0,
        },
      ),
    ).rejects.toThrow("reverted");
    expect(gasBurned).toHaveLength(1);

    // Failed send: posts NO fee
    const failedEng = makeFakeEngineBroadcast({
      statusSequence: [{ id: "0xfail", state: "failed" }],
    });
    await expect(
      transfer(
        { store, books, getEngine: async () => failedEng.engine },
        {
          transferId: "tx-fail",
          sectorId: 1,
          from: { addressId: "addr-a" },
          to: { external: EXTERNAL_ADDR },
          network: HSK,
          asset: { network: HSK, kind: "native" },
          amount: 1000n,
          now: t0,
        },
      ),
    ).rejects.toThrow("failed");
    expect(gasBurned).toHaveLength(1);
  });

  test("M5: host-broadcast transfer that times out then reverts on retry computes and posts its gas fee", async () => {
    const local = localEnginePlugin.connect({
      config: { passphrase: "test-passphrase-123" },
      secrets: makeMemorySecrets(),
    });
    const accA = await local.createAddress({ chainType: "eip155", idempotencyKey: "m5", label: "m5" });

    let receiptReady = false;
    const nodeFetch = makeRpcFetch({
      eth_getTransactionCount: () => "0x0",
      eth_gasPrice: () => "0x3b9aca00",
      eth_sendRawTransaction: () => "0x" + "d".repeat(64),
      eth_getTransactionReceipt: (params) => {
        if (!receiptReady) return null;
        return {
          transactionHash: params[0],
          status: "0x0",
          blockHash: "0x" + "0".repeat(64),
          blockNumber: "0x20",
          gasUsed: "0x5208",
          effectiveGasPrice: "0x3b9aca00",
          logs: [],
        };
      },
      eth_getTransactionByHash: () => ({ hash: "0x" + "d".repeat(64) }),
    });

    const t0 = 1_700_000_000_000;
    const { store } = makeTestStore({
      orbs: [{ id: 1, sectorId: 1, name: "orb-a", state: "active", sectorMode: "live" }],
      addresses: [
        { id: "addr-a", sectorId: 1, orbId: 1, chainType: "eip155", engineConnectionId: "local", engineRef: accA.engineRef, address: accA.address, accountType: accA.accountType, provisioningId: "m5", createdAt: t0, releasedAt: null },
      ],
      networks: [
        { network: HSK, chainType: "eip155", node: { url: "http://hsk.local", fetch: nodeFetch }, nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 } },
      ],
      allowlist: [{ sectorId: 1, network: HSK, address: EXTERNAL_ADDR, label: "cold", addedAt: t0 - ALLOWLIST_WAIT_MS }],
    });
    const { books, gasBurned } = makeInMemoryBooks();
    const deps = { store, books, getEngine: async () => local };

    // First attempt times out waiting for receipt
    await expect(
      transfer(deps, {
        transferId: "tx-m5",
        sectorId: 1,
        from: { addressId: "addr-a" },
        to: { external: EXTERNAL_ADDR },
        network: HSK,
        asset: { network: HSK, kind: "native" },
        amount: 1000n,
        receiptTimeoutMs: 30,
        pollIntervalMs: 10,
        now: t0,
      }),
    ).rejects.toThrow("timed out waiting for transaction receipt");
    expect(gasBurned).toHaveLength(0);

    // Receipt arrives as reverted; retry computes & posts gas fee once
    receiptReady = true;
    await expect(
      transfer(deps, {
        transferId: "tx-m5",
        sectorId: 1,
        from: { addressId: "addr-a" },
        to: { external: EXTERNAL_ADDR },
        network: HSK,
        asset: { network: HSK, kind: "native" },
        amount: 1000n,
        receiptTimeoutMs: 200,
        pollIntervalMs: 10,
        now: t0,
      }),
    ).rejects.toThrow("reverted");
    expect(gasBurned).toHaveLength(1);
    expect(gasBurned[0]!.fee).toBe(21_000_000_000_000n);
  });

  test("recover(): host-broadcast send left submitted is re-sent from stored bytes; confirmed send is settled once", async () => {
    const local = localEnginePlugin.connect({
      config: { passphrase: "test-passphrase-123" },
      secrets: makeMemorySecrets(),
    });
    const accA = await local.createAddress({ chainType: "eip155", idempotencyKey: "rec", label: "rec" });

    const droppedHash = "0x" + "1".repeat(64);
    const confirmedHash = "0x" + "2".repeat(64);
    const resentPayloads: string[] = [];

    const nodeFetch = makeRpcFetch({
      eth_getTransactionReceipt: (params) => {
        if (params[0] === confirmedHash) {
          return {
            transactionHash: confirmedHash,
            status: "0x1",
            blockHash: "0x" + "0".repeat(64),
            blockNumber: "0x30",
            gasUsed: "0x5208",
            effectiveGasPrice: "0x3b9aca00",
            logs: [],
          };
        }
        return null;
      },
      eth_getTransactionByHash: () => null, // droppedHash is unknown to node
      eth_sendRawTransaction: (params) => {
        resentPayloads.push(String(params[0]));
        return droppedHash;
      },
    });

    const t0 = 1_700_000_000_000;
    const { store, sends } = makeTestStore({
      addresses: [
        { id: "addr-a", sectorId: 1, orbId: 1, chainType: "eip155", engineConnectionId: "local", engineRef: accA.engineRef, address: accA.address, accountType: accA.accountType, provisioningId: "rec", createdAt: t0, releasedAt: null },
      ],
      networks: [
        { network: HSK, chainType: "eip155", node: { url: "http://hsk.local", fetch: nodeFetch }, nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 } },
      ],
      sends: [
        {
          id: "send-dropped",
          actionId: "transfer:dropped",
          addressId: "addr-a",
          network: HSK,
          intentHash: "hash-1",
          handleKind: "tx",
          handleId: droppedHash,
          txHash: droppedHash,
          signedBytes: "0x02deadbeef",
          state: "submitted",
        },
        {
          id: "send-confirmed",
          actionId: "transfer:confirmed",
          addressId: "addr-a",
          network: HSK,
          intentHash: "hash-2",
          handleKind: "tx",
          handleId: confirmedHash,
          txHash: confirmedHash,
          signedBytes: "0x02cafebabe",
          state: "submitted",
        },
      ],
    });

    const r1 = await recover({ store, getEngine: async () => local });
    expect(r1.checked).toBe(2);
    expect(r1.settled).toBe(1);
    expect(r1.resent).toBe(1);
    expect(r1.stillPending).toBe(1);
    expect(resentPayloads).toEqual(["0x02deadbeef"]);
    expect(sends.get("send-confirmed")!.state).toBe("confirmed");
    expect(sends.get("send-dropped")!.state).toBe("submitted");

    // Second recover: confirmed send is already settled (not checked again)
    const r2 = await recover({ store, getEngine: async () => local });
    expect(r2.checked).toBe(1);
    expect(r2.settled).toBe(0);
  });

  test("host-broadcast transfer fetches pending nonce (7 -> 8) and eth_gasPrice (3 gwei -> 6/3 gwei)", async () => {
    const local = localEnginePlugin.connect({
      config: { passphrase: "test-passphrase-123" },
      secrets: makeMemorySecrets(),
    });
    const accA = await local.createAddress({ chainType: "eip155", idempotencyKey: "nonce-fee", label: "nonce-fee" });

    let nextPendingNonce = 7;
    const rawTxs: Hex[] = [];
    const nodeFetch = makeRpcFetch({
      eth_getTransactionCount: () => `0x${nextPendingNonce.toString(16)}`,
      eth_gasPrice: () => "0xb2d05e00", // 3_000_000_000 (3 gwei)
      eth_sendRawTransaction: (params) => {
        rawTxs.push(params[0] as Hex);
        nextPendingNonce += 1;
        return `0x${String(rawTxs.length).padStart(64, "9")}`;
      },
      eth_getTransactionReceipt: (params) => ({
        transactionHash: params[0],
        status: "0x1",
        blockHash: "0x" + "0".repeat(64),
        blockNumber: "0x10",
        gasUsed: "0x5208",
        effectiveGasPrice: "0xb2d05e00",
        logs: [],
      }),
    });

    const t0 = 1_700_000_000_000;
    const { store } = makeTestStore({
      orbs: [{ id: 1, sectorId: 1, name: "orb-a", state: "active", sectorMode: "live" }],
      addresses: [
        { id: "addr-a", sectorId: 1, orbId: 1, chainType: "eip155", engineConnectionId: "local", engineRef: accA.engineRef, address: accA.address, accountType: accA.accountType, provisioningId: "nonce-fee", createdAt: t0, releasedAt: null },
      ],
      networks: [
        { network: HSK, chainType: "eip155", node: { url: "http://hsk.local", fetch: nodeFetch }, nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 } },
      ],
      allowlist: [{ sectorId: 1, network: HSK, address: EXTERNAL_ADDR, label: "cold", addedAt: t0 - ALLOWLIST_WAIT_MS }],
    });
    const { books } = makeInMemoryBooks();
    const deps = { store, books, getEngine: async () => local };

    await transfer(deps, {
      transferId: "tx-n7",
      sectorId: 1,
      from: { addressId: "addr-a" },
      to: { external: EXTERNAL_ADDR },
      network: HSK,
      asset: { network: HSK, kind: "native" },
      amount: 1000n,
      now: t0,
    });
    await transfer(deps, {
      transferId: "tx-n8",
      sectorId: 1,
      from: { addressId: "addr-a" },
      to: { external: EXTERNAL_ADDR },
      network: HSK,
      asset: { network: HSK, kind: "native" },
      amount: 2000n,
      now: t0,
    });

    expect(rawTxs).toHaveLength(2);
    const tx1 = parseTransaction(rawTxs[0]!);
    const tx2 = parseTransaction(rawTxs[1]!);
    expect(tx1.nonce).toBe(7);
    expect(tx2.nonce).toBe(8);
    expect(tx1.maxFeePerGas).toBe(6_000_000_000n);
    expect(tx1.maxPriorityFeePerGas).toBe(3_000_000_000n);
    expect(tx2.maxFeePerGas).toBe(6_000_000_000n);
    expect(tx2.maxPriorityFeePerGas).toBe(3_000_000_000n);
  });
});
