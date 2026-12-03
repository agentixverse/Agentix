import { describe, expect, test } from "bun:test";
import { evm, solana } from "../src/kit/thread.js";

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

  test("12.3l M3: solana(env.wallet, network) returns TransactionSendingSigner and refuses non-solana network", async () => {
    const seen: Array<{ args: unknown; invocationId: unknown }> = [];
    const wallet = {
      async request(args: unknown, invocationId?: string) {
        seen.push({ args, invocationId });
        return { signature: "5sigBase58" };
      },
    };

    expect(() => (solana as any)(wallet)).toThrow(TypeError);
    expect(() => solana(wallet, "eip155:177")).toThrow(TypeError);

    const signer = solana(wallet, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    expect(signer.address).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    const sigs = await signer.signAndSendTransactions([{ messageBytes: new Uint8Array([1, 2, 3]) }]);
    expect(sigs).toEqual(["5sigBase58"]);
    expect(seen[0]!.args).toEqual({
      scope: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      request: {
        method: "solana:signAndSendTransaction",
        params: [{ transaction: "AQID" }],
      },
    });
  });
});
