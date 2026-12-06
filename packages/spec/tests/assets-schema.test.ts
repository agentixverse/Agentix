import { describe, expect, test } from "bun:test";
import { Assets, AssetsInput, Instruments, InstrumentsInput, Manifest } from "../index";

describe("12.8 assets, instruments, and manifest.sign.contracts schemas", () => {
  test("AssetsInput validates empty, filtered, paginated, and rejects invalid inputs", () => {
    expect(AssetsInput.safeParse({}).success).toBe(true);
    expect(
      AssetsInput.safeParse({
        network: "eip155:8453",
        query: "USDC",
        after: "cursor-1",
        limit: 50,
      }).success,
    ).toBe(true);
    expect(
      AssetsInput.safeParse({
        assets: ["erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"],
      }).success,
    ).toBe(true);
    expect(AssetsInput.safeParse({ network: "not-caip2" }).success).toBe(false);
    expect(AssetsInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(AssetsInput.safeParse({ limit: 201 }).success).toBe(false);
    expect(AssetsInput.safeParse({ assets: [] }).success).toBe(false);
  });

  test("Assets output validates items, requires https or null logo, rejects ipfs://", () => {
    expect(
      Assets.safeParse({
        items: [
          {
            asset: "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
            network: "eip155:8453",
            symbol: "USDC",
            name: "USD Coin",
            decimals: 6,
            logo: "https://assets.coingecko.com/coins/images/6319/large/usdc.png",
          },
          {
            asset: "binance:SOL",
            network: null,
            symbol: "SOL",
            name: "Solana",
            decimals: 8,
            logo: null,
          },
        ],
        next: null,
        as_of: 1733481600000,
      }).success,
    ).toBe(true);

    expect(
      Assets.safeParse({
        items: [
          {
            asset: "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
            network: "eip155:8453",
            symbol: "USDC",
            name: "USD Coin",
            decimals: 6,
            logo: "ipfs://QmBadLogo",
          },
        ],
        next: null,
        as_of: 1733481600000,
      }).success,
    ).toBe(false);
  });

  test("InstrumentsInput accepts {} and { assets }; Instruments output accepts array, single instrument, or null", () => {
    expect(InstrumentsInput.safeParse({}).success).toBe(true);
    expect(InstrumentsInput.safeParse({ assets: ["binance:SOL", "binance:USDT"] }).success).toBe(true);

    const one = {
      assets: ["binance:SOL", "binance:USDT"],
      display: "SOL/USDT",
      kind: "spot",
      base: "binance:SOL",
      quote: "binance:USDT",
      quote_decimals: 8,
      settle: "binance:USDT",
      price_asset: "binance:USDT",
      qty_asset: "binance:SOL",
      qty_decimals: 8,
      contract_size: "1",
      contract_asset: "binance:SOL",
      lot_step: "0.01",
      min_qty: "0.01",
      tick_size: "0.01",
    };
    expect(Instruments.safeParse([one]).success).toBe(true);
    expect(Instruments.safeParse(one).success).toBe(true);
    expect(Instruments.safeParse(null).success).toBe(true);
  });

  test("Manifest accepts optional capabilities.sign.contracts", () => {
    const parsed = Manifest.safeParse({
      name: "uniswap",
      version: "0.1.0",
      author: "agentix",
      display_name: "Uniswap",
      description: "Uniswap spot swaps",
      icon: "icon.svg",
      categories: ["chain"],
      license: "MIT",
      offline: false,
      hosts: ["https://mainnet.base.org"],
      permissions: ["wallet"],
      account: "Signs swaps on Base.",
      capabilities: {
        sign: {
          chains: ["eip155:8453"],
          standards: ["eip1559"],
          contracts: ["eip155:8453:0x1111111111111111111111111111111111111111"],
        },
      },
    });
    expect(parsed.success).toBe(true);
  });
});
