import { describe, expect, test } from "bun:test";
import type { Caip2 } from "../src/provider";
import { chainTypeOf, listChainTypes, type ChainAsset } from "../src/chain-types";

const SAMPLE_ASSETS: Record<string, ChainAsset[]> = {
  eip155: [
    { network: "eip155:177", kind: "native" },
    { network: "eip155:177", kind: "token", address: "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029" },
  ],
  solana: [
    { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", kind: "native" },
    {
      network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      kind: "token",
      address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    },
  ],
};

describe("ChainType conformance", () => {
  test("every registered chain type implements the full spec and round-trips asset names", () => {
    const types = listChainTypes();
    expect(types.length).toBeGreaterThan(0);

    for (const ct of types) {
      expect(typeof ct.namespace).toBe("string");
      expect(typeof ct.parseAddress).toBe("function");
      expect(typeof ct.formatAddress).toBe("function");
      expect(typeof ct.assetOf).toBe("function");
      expect(typeof ct.assetName).toBe("function");
      expect(typeof ct.check).toBe("function");
      expect(typeof ct.guard).toBe("function");
      expect(typeof ct.verify).toBe("function");
      expect(typeof ct.build).toBe("function");
      expect(typeof ct.buildTransfer).toBe("function");
      expect(typeof ct.simulate).toBe("function");
      expect(typeof ct.submit).toBe("function");
      expect(typeof ct.status).toBe("function");
      expect(typeof ct.resend).toBe("function");
      expect(typeof ct.balanceOf).toBe("function");
      expect(typeof ct.decimalsOf).toBe("function");
      expect(typeof ct.checkNetwork).toBe("function");

      const samples = SAMPLE_ASSETS[ct.namespace] ?? [];
      expect(samples.length).toBeGreaterThan(0);
      for (const asset of samples) {
        const name = ct.assetName(asset);
        expect(ct.assetOf(name)).toEqual(asset);
      }
    }
  });

  test("chainTypeOf throws a clear error for an unregistered namespace", () => {
    expect(() => chainTypeOf("cosmos:cosmoshub-4" as Caip2)).toThrow(/Unsupported chain type namespace "cosmos"/);
  });
});
