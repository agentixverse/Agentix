import { describe, expect, spyOn, test } from "bun:test";
import { client } from "@/api/client";
import {
  buildThreadAssetsUrl,
  fetchThreadAssets,
  threadAssetsKeys,
} from "@/api/hooks/use-thread-assets";
import {
  defaultPairForNetwork,
  formatAssetShortLabel,
  formatNetworkLabel,
} from "./types";

describe("12.8 Wave 2: useThreadAssets, formatting, and Uniswap defaults", () => {
  test("defaultPairForNetwork('uniswap') returns Base WETH/USDC", () => {
    expect(defaultPairForNetwork("uniswap")).toEqual([
      "erc20:eip155:8453:0x4200000000000000000000000000000000000006",
      "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    ]);
  });

  test("formatNetworkLabel maps known CAIP-2 chains to friendly badges", () => {
    expect(formatNetworkLabel("eip155:8453")).toBe("Base");
    expect(formatNetworkLabel("eip155:42161")).toBe("Arbitrum");
    expect(formatNetworkLabel("eip155:177")).toBe("HSK");
    expect(formatNetworkLabel("eip155:1")).toBe("Ethereum");
    expect(formatNetworkLabel("eip155:10")).toBe("Optimism");
    expect(formatNetworkLabel("eip155:130")).toBe("Unichain");
    expect(formatNetworkLabel(null)).toBe("");
  });

  test("formatAssetShortLabel formats canonical ERC-20, native, and exchange IDs cleanly", () => {
    expect(
      formatAssetShortLabel(
        "erc20:eip155:8453:0x4200000000000000000000000000000000000006",
        "WETH",
        "eip155:8453",
      ),
    ).toBe("WETH (Base)");
    expect(formatAssetShortLabel("native:eip155:8453")).toBe("ETH (Base)");
    expect(
      formatAssetShortLabel("erc20:eip155:42161:0xaf88d065e77c8cC2239327C5EDb3A432268e5831"),
    ).toBe("0xaf88…5831 (Arbitrum)");
    expect(formatAssetShortLabel("binance:SOL")).toBe("SOL");
  });

  test("buildThreadAssetsUrl & fetchThreadAssets pass orb_id, query, network, assets, after, limit", async () => {
    const url = buildThreadAssetsUrl("uniswap", {
      orb_id: 7,
      network: "eip155:8453",
      query: "usdc",
      limit: 25,
    });
    expect(url).toBe("/threads/uniswap/assets?network=eip155%3A8453&query=usdc&limit=25&orb_id=7");
    expect(threadAssetsKeys.list("uniswap", { orb_id: 7, query: "usdc" })).toEqual([
      "thread-assets",
      "uniswap",
      "",
      "",
      "usdc",
      "",
      50,
      7,
    ]);

    const spy = spyOn(client, "request").mockResolvedValueOnce({
      items: [
        {
          asset: "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          network: "eip155:8453",
          symbol: "USDC",
          name: "USD Coin",
          decimals: 6,
          logo: null,
        },
      ],
      next: null,
      as_of: 1700000000000,
    });
    try {
      const res = await fetchThreadAssets("uniswap", { orb_id: 7, query: "usdc", limit: 25 });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]?.[0]).toBe("/threads/uniswap/assets?query=usdc&limit=25&orb_id=7");
      expect(res.items).toHaveLength(1);
      expect(res.items[0]?.symbol).toBe("USDC");
      expect(res.next).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});
