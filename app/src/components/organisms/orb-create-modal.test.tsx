import { describe, expect, test } from "bun:test";
import {
  defaultGasReserveForChains,
  filterWalletsForChains,
  threadNeedsTreasuryWallet,
  threadSignChains,
} from "./orb-create-modal";
import { buildCreateOrbBody } from "@/api/hooks/use-orbs";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";
import type { TreasuryWalletSummary } from "@/api/hooks/use-treasury";

function makeThread(overrides: Partial<ThreadRelease>): ThreadRelease {
  return {
    hash: "sha256:test",
    name: "hsk-chain",
    version: "1.0.0",
    state: "installed",
    trusted_by: "user",
    scan: null,
    kind: "network",
    hosts: ["https://mainnet.hsk.xyz"],
    permissions: ["wallet"],
    account: "Trades on HSK Chain",
    capabilities: {},
    custody: "wallet",
    network: { id: "hsk-chain", custody: "wallet" },
    sign: { chains: ["eip155:177"], contracts: ["eip155:177:0x1111111111111111111111111111111111111111"] },
    ...overrides,
  };
}

function makeWallet(overrides: Partial<TreasuryWalletSummary>): TreasuryWalletSummary {
  return {
    id: "w-1",
    kind: "wallet",
    name: "HSK Treasury",
    engine: "openfort",
    custody: "remote-tee",
    export: "browser-sealed",
    health: { ok: true, detail: "ok" },
    totalUsd: 1000,
    chains: ["eip155:177", "eip155:133"],
    addresses: [{ family: "eip155", address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }],
    orbCount: 0,
    createdAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("12.3d OrbCreateModal Treasury wallet picker & payload", () => {
  test("1. live sector + custody: wallet filters Treasury wallets by sign.chains, defaults HSK gas reserve to 1, and builds wallet payload", () => {
    const hskThread = makeThread({
      name: "hsk-chain",
      network: { id: "hsk-chain", custody: "wallet" },
      custody: "wallet",
      sign: { chains: ["eip155:177"] },
    });

    expect(threadNeedsTreasuryWallet(hskThread, "live")).toBe(true);
    const requiredChains = threadSignChains(hskThread);
    expect(requiredChains).toEqual(["eip155:177"]);
    expect(defaultGasReserveForChains(requiredChains)).toBe("1");
    expect(defaultGasReserveForChains(["eip155:133"])).toBe("1");
    expect(defaultGasReserveForChains(["eip155:1"])).toBe("");

    const wallets: TreasuryWalletSummary[] = [
      makeWallet({ id: "w-hsk", name: "HSK Openfort", chains: ["eip155:177", "eip155:133"] }),
      makeWallet({ id: "w-eth", name: "ETH Only", chains: ["eip155:1"] }),
      makeWallet({ id: "w-card", kind: "card", name: "Corporate Card", chains: ["eip155:177"] }),
    ];

    const matching = filterWalletsForChains(wallets, requiredChains);
    expect(matching.map((w) => w.id)).toEqual(["w-hsk"]);

    const provisioningId = "prov-1234-5678";
    const body = buildCreateOrbBody({
      sector_id: 2,
      name: "HSK Desk",
      network: "hsk-chain",
      wallet: {
        treasury_account_id: matching[0]!.id,
        gas_reserve: "1",
        provisioning_id: provisioningId,
      },
    });

    expect(body.sector_id).toBe(2);
    expect(body.name).toBe("HSK Desk");
    expect(body.network).toBe("hsk-chain");
    expect(body.wallet).toEqual({
      treasury_account_id: "w-hsk",
      gas_reserve: "1",
      provisioning_id: provisioningId,
    });
  });

  test("2. paper sector and custody: thread skip the Treasury wallet picker completely", () => {
    const hskThread = makeThread({
      name: "hsk-chain",
      network: { id: "hsk-chain", custody: "wallet" },
      custody: "wallet",
      sign: { chains: ["eip155:177"] },
    });
    const binanceThread = makeThread({
      name: "binance-testnet",
      network: { id: "binance-testnet", custody: "thread" },
      custody: "thread",
      sign: undefined,
    });
    const paperThread = makeThread({
      name: "paper-net",
      network: { id: "paper-net", custody: "thread" },
      custody: "thread",
      sign: undefined,
    });

    // Paper sector skips wallet picker even for a wallet-custody thread
    expect(threadNeedsTreasuryWallet(hskThread, "paper")).toBe(false);
    // Live sector with custody: "thread" skips wallet picker
    expect(threadNeedsTreasuryWallet(binanceThread, "live")).toBe(false);
    // Paper sector with paper-net skips wallet picker
    expect(threadNeedsTreasuryWallet(paperThread, "paper")).toBe(false);
    // Undefined thread skips wallet picker
    expect(threadNeedsTreasuryWallet(undefined, "live")).toBe(false);

    // Payload without wallet omits the `wallet` key cleanly
    const paperBody = buildCreateOrbBody({
      sector_id: 1,
      name: "Paper Desk",
      network: "paper-net",
    });
    expect("wallet" in paperBody).toBe(false);
  });
});
