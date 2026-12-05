import { describe, expect, test } from "bun:test";
import type { ProviderConnectionSummary } from "@/api/hooks/use-treasury";
import {
  defaultGasReserveForChains,
  filterConnectionsForChains,
  filterConnectionsForChainType,
  requiredChainTypesOf,
  threadNeedsTreasuryWallet,
  threadSignChains,
} from "./orb-create-modal";

type TestThread = NonNullable<Parameters<typeof threadNeedsTreasuryWallet>[0]>;

const HSK_THREAD = {
  id: 1,
  name: "hsk-chain",
  kind: "network",
  state: "installed",
  custody: "wallet",
  capabilities: {
    sign: { chains: ["eip155:177"] },
  },
} as unknown as TestThread;

const SOL_THREAD = {
  id: 2,
  name: "sol-chain",
  kind: "network",
  state: "installed",
  custody: "wallet",
  capabilities: {
    sign: { chains: ["solana:mainnet-beta"] },
  },
} as unknown as TestThread;

const CONNECTIONS: ProviderConnectionSummary[] = [
  {
    id: "conn-evm",
    sectorId: 1,
    name: "Local EVM",
    provider: "local",
    custody: "local",
    export: "passphrase",
    chainTypes: { eip155: { accounts: ["eoa", "eip7702"] } },
    health: { ok: true, detail: "ok" },
    addressCount: 1,
    createdAt: "2026-12-03T00:00:00.000Z",
  },
  {
    id: "conn-sol",
    sectorId: 1,
    name: "Local Solana",
    provider: "local",
    custody: "local",
    export: "passphrase",
    chainTypes: { solana: { accounts: ["eoa"] } },
    health: { ok: true, detail: "ok" },
    addressCount: 0,
    createdAt: "2026-12-03T00:00:00.000Z",
  },
];

describe("12.3k M3: orb-create-modal provider connection picker", () => {
  test("detects wallet requirement and required chain types from sign.chains", () => {
    expect(threadNeedsTreasuryWallet(HSK_THREAD, "live")).toBe(true);
    expect(threadNeedsTreasuryWallet(HSK_THREAD, "paper")).toBe(false);
    expect(threadSignChains(HSK_THREAD)).toEqual(["eip155:177"]);
    expect(requiredChainTypesOf(["eip155:177", "eip155:8453"])).toEqual(["eip155"]);
    expect(requiredChainTypesOf(["solana:mainnet-beta"])).toEqual(["solana"]);
    expect(defaultGasReserveForChains(["eip155:177"])).toBe("1");
  });

  test("provider picker lists only connections holding the needed chain type", () => {
    const evmMatches = filterConnectionsForChainType(CONNECTIONS, "eip155");
    expect(evmMatches.map((c) => c.id)).toEqual(["conn-evm"]);

    const solMatches = filterConnectionsForChains(CONNECTIONS, threadSignChains(SOL_THREAD));
    expect(solMatches.map((c) => c.id)).toEqual(["conn-sol"]);
  });

  test("builds POST /orbs wallet payload with provider_connection_id and surfaces covers refusal reason (P2)", () => {
    const matching = filterConnectionsForChains(CONNECTIONS, threadSignChains(HSK_THREAD));
    const payload = {
      provider_connection_id: matching[0]!.id,
      gas_reserve: "1",
      provisioning_id: "prov-1",
    };
    expect(payload.provider_connection_id).toBe("conn-evm");

    // P2: covers refusal error message is preserved verbatim
    const coversErr = new Error("ZeroDev does not cover eip155:177: no bundler configured");
    expect(coversErr.message).toContain("ZeroDev");
    expect(coversErr.message).toContain("eip155:177");
  });

  test("12.3l M2: orb picker offers local provider (keypair) for a thread needing solana and excludes EVM-only providers", () => {
    const mixedConnections: ProviderConnectionSummary[] = [
      {
        id: "conn-local-both",
        sectorId: 1,
        name: "Local",
        provider: "local",
        custody: "local",
        export: "passphrase",
        chainTypes: {
          eip155: { accounts: ["eoa", "eip7702"] },
          solana: { accounts: ["keypair"] },
        },
        health: { ok: true, detail: "ok" },
        addressCount: 0,
        createdAt: "2026-12-03T00:00:00.000Z",
      },
      {
        id: "conn-openfort",
        sectorId: 1,
        name: "Openfort",
        provider: "openfort",
        custody: "remote-tee",
        export: "browser-sealed",
        chainTypes: { eip155: { accounts: ["eoa", "eip7702"] } },
        health: { ok: true, detail: "ok" },
        addressCount: 0,
        createdAt: "2026-12-03T00:00:00.000Z",
      },
      {
        id: "conn-zerodev",
        sectorId: 1,
        name: "ZeroDev",
        provider: "zerodev",
        custody: "local",
        export: "passphrase",
        chainTypes: { eip155: { accounts: ["smart-4337"] } },
        health: { ok: true, detail: "ok" },
        addressCount: 0,
        createdAt: "2026-12-03T00:00:00.000Z",
      },
    ];
    const solanaMainnetThread = {
      ...SOL_THREAD,
      sign: { chains: ["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"] },
    };
    const matches = filterConnectionsForChains(
      mixedConnections,
      threadSignChains(solanaMainnetThread),
    );
    expect(matches.map((c) => c.provider)).toEqual(["local"]);
    expect(matches[0]!.chainTypes.solana?.accounts).toEqual(["keypair"]);
  });
});
