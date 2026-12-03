import { describe, expect, test } from "bun:test";
import {
  addNetwork,
  balances,
  createOrbAddress,
  depositAddress,
  localEnginePlugin,
  openfortEnginePlugin,
  zerodevEnginePlugin,
  WalletCallRefused,
  type AddressNetworkRecord,
  type AllowlistRecord,
  type Caip2,
  type EngineSession,
  type Family,
  type NetworkInfo,
  type OrbAddressRecord,
  type OrbInfo,
  type SecretStore,
  type WalletSendRecord,
  type WalletStore,
} from "../src";

function makeMemorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(k) { return map.get(k); },
    async set(k, v) { map.set(k, v); },
    async delete(k) { map.delete(k); },
  };
}

function makeInMemoryWalletStore(networks: NetworkInfo[] = []): WalletStore {
  const orbs = new Map<number, OrbInfo>();
  const addresses = new Map<string, OrbAddressRecord>();
  const addressNetworks = new Map<string, AddressNetworkRecord>();
  const networkMap = new Map<Caip2, NetworkInfo>(networks.map((n) => [n.network, n]));
  const allowlist = new Map<string, AllowlistRecord>();
  const sends = new Map<string, WalletSendRecord>();
  const sendsByIntent = new Map<string, WalletSendRecord>();

  return {
    findOrb: (orbId) => orbs.get(orbId) ?? null,
    findAddress: (id) => addresses.get(id) ?? null,
    findLiveOrbAddress: (orbId, chainType) => {
      for (const a of addresses.values()) {
        if (a.orbId === orbId && a.chainType === chainType && a.releasedAt === null) {
          return a;
        }
      }
      return null;
    },
    insertAddress(input) {
      const rec: OrbAddressRecord = { ...input, releasedAt: null };
      addresses.set(rec.id, rec);
      return rec;
    },
    findAddressNetwork: (addressId, network) =>
      addressNetworks.get(`${addressId}:${network}`) ?? null,
    listAddressNetworks: (addressId) =>
      [...addressNetworks.values()].filter((r) => r.addressId === addressId),
    upsertAddressNetwork(input) {
      addressNetworks.set(`${input.addressId}:${input.network}`, input);
      return input;
    },
    findNetwork: (network) => networkMap.get(network) ?? null,
    findAllowlist: (sectorId, network, normalizedAddress) =>
      allowlist.get(`${sectorId}:${network}:${normalizedAddress.toLowerCase()}`) ?? null,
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
      if (cur.state === "confirmed" || cur.state === "reverted" || cur.state === "failed") {
        return false;
      }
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

describe("12.3k M1: wallet address calls", () => {
  test("createOrbAddress succeeds with local engine, stores address and default gas reserves", async () => {
    const hsk: NetworkInfo = {
      network: "eip155:177",
      chainType: "eip155",
      node: { url: "http://hsk.local" },
      nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 },
      defaultGasReserve: 500_000_000_000_000_000n,
    };
    const store = makeInMemoryWalletStore([hsk]);
    const local = localEnginePlugin.connect({
      config: { passphrase: "test-passphrase-123" },
      secrets: makeMemorySecrets(),
    });

    const res = await createOrbAddress(
      { store, now: () => 1_700_000_000_000 },
      {
        sectorId: 1,
        orbId: 10,
        chainType: "eip155",
        connection: { id: "conn-local", engine: local },
        networks: ["eip155:177"],
        provisioningId: "prov-1",
      },
    );

    expect(res.address.sectorId).toBe(1);
    expect(res.address.orbId).toBe(10);
    expect(res.address.chainType).toBe("eip155");
    expect(res.address.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(res.networks).toHaveLength(1);
    expect(res.networks[0]!.network).toBe("eip155:177");
    expect(res.networks[0]!.gasReserve).toBe(500_000_000_000_000_000n);
  });

  test("P2: createOrbAddress refuses a network the engine does not cover and names engine + network", async () => {
    const hsk: NetworkInfo = {
      network: "eip155:177",
      chainType: "eip155",
      node: { url: "http://hsk.local" },
      nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 },
    };
    const store = makeInMemoryWalletStore([hsk]);
    // ZeroDev configured with no bundler for eip155:177
    const zd = zerodevEnginePlugin.connect({
      config: { projectId: "proj-1", bundlerUrl: "" },
      secrets: makeMemorySecrets(),
    });

    let caught: unknown;
    try {
      await createOrbAddress(
        { store },
        {
          sectorId: 1,
          orbId: 11,
          chainType: "eip155",
          connection: { id: "conn-zd", engine: zd },
          networks: ["eip155:177"],
          provisioningId: "prov-p2",
        },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(WalletCallRefused);
    const ref = caught as WalletCallRefused;
    expect(ref.code).toBe("engine_does_not_cover_network");
    expect(ref.message.toLowerCase()).toContain("zerodev");
    expect(ref.message).toContain("eip155:177");
    // No address row was created
    expect(store.findLiveOrbAddress(11, "eip155")).toBeNull();
  });

  test("P17: createOrbAddress refuses a second live address for the same orb and chainType", async () => {
    const hsk: NetworkInfo = {
      network: "eip155:177",
      chainType: "eip155",
      node: { url: "http://hsk.local" },
      nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 },
    };
    const store = makeInMemoryWalletStore([hsk]);
    const local = localEnginePlugin.connect({
      config: { passphrase: "test-passphrase-123" },
      secrets: makeMemorySecrets(),
    });

    await createOrbAddress(
      { store },
      {
        sectorId: 1,
        orbId: 20,
        chainType: "eip155",
        connection: { id: "conn-local", engine: local },
        networks: ["eip155:177"],
        provisioningId: "prov-first",
      },
    );

    let caught: unknown;
    try {
      await createOrbAddress(
        { store },
        {
          sectorId: 1,
          orbId: 20,
          chainType: "eip155",
          connection: { id: "conn-local", engine: local },
          networks: ["eip155:177"],
          provisioningId: "prov-second",
        },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(WalletCallRefused);
    expect((caught as WalletCallRefused).code).toBe("orb_address_exists");
  });

  test("addNetwork checks node chainId, checks engine covers, and refuses wrong chainId", async () => {
    const hsk: NetworkInfo = {
      network: "eip155:177",
      chainType: "eip155",
      node: {
        url: "http://hsk.local",
        fetch: makeRpcFetch({
          eth_chainId: () => "0xb1", // 177
          eth_simulateV1: () => [],
        }),
      },
      nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 },
    };
    const wrongBase: NetworkInfo = {
      network: "eip155:8453",
      chainType: "eip155",
      node: {
        url: "http://wrong-base.local",
        fetch: makeRpcFetch({
          eth_chainId: () => "0x1", // 1 != 8453
          eth_simulateV1: () => [],
        }),
      },
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    };
    const goodBase: NetworkInfo = {
      network: "eip155:8453",
      chainType: "eip155",
      node: {
        url: "http://good-base.local",
        fetch: makeRpcFetch({
          eth_chainId: () => "0x2105", // 8453
          eth_simulateV1: () => [],
        }),
      },
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    };

    const local = localEnginePlugin.connect({
      config: { passphrase: "test-passphrase-123" },
      secrets: makeMemorySecrets(),
    });
    const engines = new Map<string, EngineSession>([["conn-local", local]]);
    const getEngine = async (id: string) => {
      const e = engines.get(id);
      if (!e) throw new Error(`missing engine ${id}`);
      return e;
    };

    // Wrong chain id is refused
    const storeBad = makeInMemoryWalletStore([hsk, wrongBase]);
    const createdBad = await createOrbAddress(
      { store: storeBad },
      {
        sectorId: 1,
        orbId: 30,
        chainType: "eip155",
        connection: { id: "conn-local", engine: local },
        networks: ["eip155:177"],
        provisioningId: "prov-30",
      },
    );

    let caught: unknown;
    try {
      await addNetwork(
        { store: storeBad, getEngine },
        {
          addressId: createdBad.address.id,
          network: "eip155:8453",
          gasReserve: 100_000_000_000_000_000n,
          addedBy: "owner",
        },
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WalletCallRefused);
    expect((caught as WalletCallRefused).code).toBe("network_check_failed");

    // Good chain id succeeds
    const storeGood = makeInMemoryWalletStore([hsk, goodBase]);
    const createdGood = await createOrbAddress(
      { store: storeGood },
      {
        sectorId: 1,
        orbId: 31,
        chainType: "eip155",
        connection: { id: "conn-local", engine: local },
        networks: ["eip155:177"],
        provisioningId: "prov-31",
      },
    );
    const added = await addNetwork(
      { store: storeGood, getEngine, now: () => 1_700_000_000_500 },
      {
        addressId: createdGood.address.id,
        network: "eip155:8453",
        gasReserve: 100_000_000_000_000_000n,
        addedBy: "owner",
      },
    );
    expect(added.network).toBe("eip155:8453");
    expect(added.gasReserve).toBe(100_000_000_000_000_000n);
    expect(added.addedBy).toBe("owner");
  });

  test("balances reads native and known ERC-20 assets per network; depositAddress returns EIP-681 QR payload for HSK", async () => {
    const usdt = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
    const hsk: NetworkInfo = {
      network: "eip155:177",
      chainType: "eip155",
      node: {
        url: "http://hsk.local",
        fetch: makeRpcFetch({
          eth_getBalance: () => "0xde0b6b3a7640000", // 1e18
          eth_call: () => "0x0000000000000000000000000000000000000000000000000000000005f5e100", // 100_000_000 (100 USDT)
        }),
      },
      nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 },
      defaultGasReserve: 50_000_000_000_000_000n,
      knownAssets: [{ network: "eip155:177", kind: "token", address: usdt }],
    };
    const store = makeInMemoryWalletStore([hsk]);
    const local = localEnginePlugin.connect({
      config: { passphrase: "test-passphrase-123" },
      secrets: makeMemorySecrets(),
    });

    const created = await createOrbAddress(
      { store },
      {
        sectorId: 1,
        orbId: 40,
        chainType: "eip155",
        connection: { id: "conn-local", engine: local },
        networks: ["eip155:177"],
        provisioningId: "prov-40",
      },
    );

    const bals = await balances({ store }, { addressId: created.address.id });
    expect(bals).toHaveLength(1);
    expect(bals[0]!.network).toBe("eip155:177");
    expect(bals[0]!.gasReserve).toBe(50_000_000_000_000_000n);
    expect(bals[0]!.assets).toEqual([
      { asset: "native:eip155:177", kind: "native", amount: 1_000_000_000_000_000_000n },
      { asset: `erc20:eip155:177:${usdt}`, kind: "token", amount: 100_000_000n },
    ]);

    const dep = depositAddress({ store }, { addressId: created.address.id, network: "eip155:177" });
    expect(dep.address).toBe(created.address.address);
    expect(dep.network).toBe("eip155:177");
    expect(dep.qrPayload).toBe(`ethereum:${created.address.address}@177`);

    // Refuses a network not on the address
    expect(() =>
      depositAddress({ store }, { addressId: created.address.id, network: "eip155:8453" }),
    ).toThrow(WalletCallRefused);
  });

  test("openfortEnginePlugin covers check is respected in createOrbAddress", async () => {
    const hsk: NetworkInfo = {
      network: "eip155:177",
      chainType: "eip155",
      node: { url: "http://hsk.local" },
      nativeCurrency: { name: "HashKey", symbol: "HSK", decimals: 18 },
    };
    const store = makeInMemoryWalletStore([hsk]);
    const of = openfortEnginePlugin.connect({
      config: { apiSecretKey: "sk_test_123", walletSecret: "ws_123" },
      secrets: makeMemorySecrets(),
    });
    // Openfort does not cover solana
    let caught: unknown;
    try {
      await createOrbAddress(
        { store },
        {
          sectorId: 1,
          orbId: 50,
          chainType: "solana" as Family,
          connection: { id: "conn-of", engine: of },
          networks: ["solana:mainnet-beta" as Caip2],
          provisioningId: "prov-of-sol",
        },
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WalletCallRefused);
    expect((caught as WalletCallRefused).code).toBe("engine_does_not_cover_network");
  });
});
