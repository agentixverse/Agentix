import { describe, expect, test } from "bun:test";
import { evm } from "../src/kit/thread.js";

describe("12.3k M2: kit evm(env.wallet, network)", () => {
  test("wraps request({ method, params }) in CAIP-27 { scope, request }", async () => {
    const seen: Array<{ args: unknown; invocationId: unknown }> = [];
    const wallet = {
      async request(args: unknown, invocationId?: string) {
        seen.push({ args, invocationId });
        return "0xb1";
      },
    };

    const provider = evm(wallet, "eip155:177");
    const res = await provider.request({ method: "eth_chainId", params: [] });

    expect(res).toBe("0xb1");
    expect(seen).toEqual([
      {
        args: { scope: "eip155:177", request: { method: "eth_chainId", params: [] } },
        invocationId: undefined,
      },
    ]);
  });

  test("throws TypeError naming evm(env.wallet, network) when network is missing or not EVM", () => {
    const wallet = { async request() { return null; } };

    expect(() => (evm as any)(wallet)).toThrow(TypeError);
    expect(() => (evm as any)(wallet)).toThrow("evm(env.wallet, network)");
    expect(() => evm(wallet, "")).toThrow(TypeError);
    expect(() => evm(wallet, "solana:mainnet-beta")).toThrow(TypeError);
    expect(() => evm(wallet, "eip155:abc")).toThrow(TypeError);
  });

  test("invocationId rides along when wallet is bound by bindCallEnv", async () => {
    const seen: Array<{ args: unknown; invocationId: unknown }> = [];
    const baseWallet = {
      async request(args: unknown, invocationId?: string) {
        seen.push({ args, invocationId });
        return { id: "0xbatch" };
      },
    };
    // Simulate bindCallEnv's boundWallet wrapper
    const boundWallet = {
      request(args: unknown, explicitId?: string) {
        return baseWallet.request(args, explicitId ?? "inv-123");
      },
    };

    const provider = evm(boundWallet, "eip155:8453");
    await provider.request({ method: "wallet_sendCalls", params: [{ calls: [] }] });

    expect(seen).toEqual([
      {
        args: { scope: "eip155:8453", request: { method: "wallet_sendCalls", params: [{ calls: [] }] } },
        invocationId: "inv-123",
      },
    ]);
  });
});
