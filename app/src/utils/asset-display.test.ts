import { describe, expect, test } from "bun:test";
import {
  defaultGasReserveForNetwork,
  formatBaseUnits,
  formatNetworkLabel,
  formatPairDisplay,
  isUsdLikeAssetDisplay,
  normalizeAssetId,
  resolveAssetDisplay,
} from "./asset-display";

const WETH_BASE = "erc20:eip155:8453:0x4200000000000000000000000000000000000006";
const USDC_BASE = "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

describe("12.8g: asset-display (zero hardcoded token table)", () => {
  test("resolves ERC-20 symbols and USD-like detection solely from thread metadata + host chains", () => {
    const chains = [
      { caip2: "eip155:8453", name: "Base", native: "ETH" },
      { caip2: "eip155:42161", name: "Arbitrum One", native: "ETH" },
    ];
    const meta = {
      [WETH_BASE]: { symbol: "WETH", name: "Wrapped Ether", decimals: 18 },
      [USDC_BASE]: { symbol: "USDC", name: "USD Coin", decimals: 6 },
    };

    const weth = resolveAssetDisplay(WETH_BASE, { meta, chains });
    expect(weth.symbol).toBe("WETH");
    expect(weth.shortLabel).toBe("WETH (Base)");
    expect(weth.isUsdLike).toBe(false);

    const usdc = resolveAssetDisplay(USDC_BASE, { meta, chains });
    expect(usdc.symbol).toBe("USDC");
    expect(usdc.isUsdLike).toBe(true);
    expect(isUsdLikeAssetDisplay(USDC_BASE, { meta, chains })).toBe(true);

    // Without metadata, never fabricates a symbol from a hardcoded table — shortens cleanly instead
    const uncached = resolveAssetDisplay(USDC_BASE, { chains });
    expect(uncached.symbol).toBe("0x8335…2913");
    expect(uncached.shortLabel).toBe("0x8335…2913 (Base)");
    expect(uncached.isUsdLike).toBe(false);

    // Host chain name takes precedence over fallback
    expect(formatNetworkLabel("eip155:42161", chains)).toBe("Arbitrum One");
  });

  test("normalizes legacy uppercased host-stripped CAIP strings and formats pairs with network", () => {
    expect(normalizeAssetId("EIP155:8453:0X4200000000000000000000000000000000000006")).toBe(
      "erc20:eip155:8453:0X4200000000000000000000000000000000000006",
    );
    expect(normalizeAssetId("EIP155:8453")).toBe("native:eip155:8453");

    const meta = {
      [WETH_BASE]: { symbol: "WETH", decimals: 18 },
      [USDC_BASE]: { symbol: "USDC", decimals: 6 },
    };
    const chains = [{ caip2: "eip155:8453", name: "Base", native: "ETH" }];

    expect(
      formatPairDisplay(
        "EIP155:8453:0X4200000000000000000000000000000000000006/EIP155:8453:0X833589FCD6EDB6E08F4C7C32D4F71B54BDA02913",
        { meta, chains, showNetwork: true },
      ),
    ).toBe("WETH/USDC · Base");
  });

  test("formats smallest-unit gas reserves into human units and chooses sensible defaults", () => {
    expect(formatBaseUnits("10000000000000000", 18, "ETH")).toBe("0.01 ETH");
    expect(formatBaseUnits("50000000", 9, "SOL")).toBe("0.05 SOL");
    expect(defaultGasReserveForNetwork("eip155:8453", "ETH")).toBe("0.01");
    expect(defaultGasReserveForNetwork("eip155:177", "HSK")).toBe("0.1");
    expect(defaultGasReserveForNetwork("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "SOL")).toBe("0.05");
  });
});
