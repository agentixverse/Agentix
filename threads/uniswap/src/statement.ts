import { evm, Says } from "agentix:thread";
import { decodeFunctionResult, encodeFunctionData, getAddress, type Address, type Hex } from "viem";
import { ERC20_ABI, MULTICALL3_ABI } from "./abi";
import { CHAINS, SUPPORTED_CHAINS, parseAssetId } from "./chains";
import { CORE_ASSETS, type StoreLike } from "./tokens";

function isUnauthorizedChainError(e: unknown): boolean {
  const err = e as { code?: number; cause?: { code?: number }; message?: string } | null;
  return err?.code === 4100 || err?.cause?.code === 4100 || /4100|not approved|unauthorized/i.test(String(err?.message ?? ""));
}

export async function buildStatement(
  env: { wallet?: unknown; store?: StoreLike } | undefined,
  extraAssets: readonly (string | { asset: string; decimals: number })[] = [],
): Promise<{ as_of: number; balances: Array<{ asset: string; amount: string; decimals: number }> }> {
  if (!env?.wallet) {
    throw new Says("Uniswap wallet binding is not available", { kind: "unauthorized" });
  }

  const balances: Array<{ asset: string; amount: string; decimals: number }> = [];

  for (const chain of SUPPORTED_CHAINS) {
    const provider = evm(env.wallet, chain);
    let address: Address | null = null;
    try {
      const accounts = (await provider.request({ method: "eth_accounts", params: [] })) as string[];
      if (Array.isArray(accounts) && accounts[0]) {
        address = getAddress(accounts[0]);
      }
    } catch (e) {
      if (isUnauthorizedChainError(e)) continue;
      throw new Says(`Uniswap ${chain} statement failed: ${e instanceof Error ? e.message : String(e)}`, {
        kind: "venue_down",
      });
    }
    if (!address) continue;

    const cfg = CHAINS[chain];
    const tokenMap = new Map<string, { asset: string; address: Address; decimals: number }>();
    for (const item of CORE_ASSETS) {
      if (item.network !== chain) continue;
      const parsed = parseAssetId(item.asset);
      if (parsed && parsed.kind === "erc20") {
        tokenMap.set(parsed.address.toLowerCase(), {
          asset: item.asset,
          address: getAddress(parsed.address),
          decimals: item.decimals,
        });
      }
    }
    for (const extra of extraAssets) {
      const extraAsset = typeof extra === "string" ? extra : extra.asset;
      const extraDecimals = typeof extra === "string" ? 18 : extra.decimals;
      const parsed = parseAssetId(extraAsset);
      if (parsed && parsed.chain === chain && parsed.kind === "erc20") {
        const key = parsed.address.toLowerCase();
        if (!tokenMap.has(key)) {
          tokenMap.set(key, {
            asset: extraAsset,
            address: getAddress(parsed.address),
            decimals: extraDecimals,
          });
        }
      }
    }

    const tokens = [...tokenMap.values()];
    const calls = [
      {
        target: cfg.multicall3,
        allowFailure: true,
        callData: encodeFunctionData({
          abi: MULTICALL3_ABI,
          functionName: "getEthBalance",
          args: [address],
        }),
      },
      ...tokens.map((t) => ({
        target: t.address,
        allowFailure: true,
        callData: encodeFunctionData({
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [address!],
        }),
      })),
    ];

    const raw = (await provider.request({
      method: "eth_call",
      params: [
        {
          to: cfg.multicall3,
          data: encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3", args: [calls] }),
        },
        "latest",
      ],
    })) as Hex;

    const decoded = decodeFunctionResult({
      abi: MULTICALL3_ABI,
      functionName: "aggregate3",
      data: raw,
    }) as ReadonlyArray<{ success: boolean; returnData: Hex }>;

    // Native ETH balance (always emitted for enabled chains)
    const ethRes = decoded[0];
    let ethAmt = 0n;
    if (ethRes?.success && ethRes.returnData && ethRes.returnData !== "0x") {
      try {
        ethAmt = decodeFunctionResult({
          abi: MULTICALL3_ABI,
          functionName: "getEthBalance",
          data: ethRes.returnData,
        }) as bigint;
      } catch {
        ethAmt = 0n;
      }
    }
    balances.push({
      asset: `native:${chain}`,
      amount: ethAmt.toString(),
      decimals: 18,
    });

    // Non-zero ERC-20 balances
    for (let i = 0; i < tokens.length; i++) {
      const r = decoded[i + 1];
      if (!r?.success || !r.returnData || r.returnData === "0x") continue;
      try {
        const amt = decodeFunctionResult({
          abi: ERC20_ABI,
          functionName: "balanceOf",
          data: r.returnData,
        }) as bigint;
        if (amt > 0n) {
          balances.push({
            asset: tokens[i]!.asset,
            amount: amt.toString(),
            decimals: tokens[i]!.decimals,
          });
        }
      } catch {
        // skip malformed token returnData
      }
    }
  }

  if (balances.length === 0) {
    throw new Says("No approved Uniswap network accounts available", { kind: "unauthorized" });
  }
  return { as_of: Date.now(), balances };
}
