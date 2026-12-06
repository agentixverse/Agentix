import type { Address } from "viem";

export type SupportedChain = "eip155:8453" | "eip155:42161";

export interface UniswapChainConfig {
  caip2: SupportedChain;
  chainId: number;
  chainHex: `0x${string}`;
  name: string;
  geckoNetwork: "base" | "arbitrum";
  rpcUrls: readonly string[];
  explorerUrl: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  factory: Address;
  swapRouter02: Address;
  quoterV2: Address;
  multicall3: Address;
  weth9: Address;
  usdc: Address;
}

export const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
export const ROUTER_ADDRESS_THIS: Address = "0x0000000000000000000000000000000000000002";
export const POOL_INIT_CODE_HASH =
  "0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54" as const;

export const FEE_TIERS = [100, 500, 3000, 10000] as const;
export const POOL_PROBE_ORDER = [500, 3000, 100, 10000] as const;

export const CHAINS: Record<SupportedChain, UniswapChainConfig> = {
  "eip155:8453": {
    caip2: "eip155:8453",
    chainId: 8453,
    chainHex: "0x2105",
    name: "Base",
    geckoNetwork: "base",
    rpcUrls: ["https://mainnet.base.org"],
    explorerUrl: "https://basescan.org",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    factory: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD",
    swapRouter02: "0x2626664c2603336E57B271c5C0b26F421741e481",
    quoterV2: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
    multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
    weth9: "0x4200000000000000000000000000000000000006",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  },
  "eip155:42161": {
    caip2: "eip155:42161",
    chainId: 42161,
    chainHex: "0xa4b1",
    name: "Arbitrum One",
    geckoNetwork: "arbitrum",
    rpcUrls: ["https://arb1.arbitrum.io/rpc"],
    explorerUrl: "https://arbiscan.io",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
    swapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
    quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
    multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
    weth9: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
    usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
  },
};

export function eip3085ParamsOf(chain: SupportedChain) {
  const cfg = CHAINS[chain];
  return {
    chainId: cfg.chainHex,
    chainName: cfg.name,
    rpcUrls: [...cfg.rpcUrls],
    nativeCurrency: { ...cfg.nativeCurrency },
    blockExplorerUrls: [cfg.explorerUrl],
  };
}

export const SUPPORTED_CHAINS: readonly SupportedChain[] = ["eip155:8453", "eip155:42161"];

export function isSupportedChain(caip2: string): caip2 is SupportedChain {
  return caip2 === "eip155:8453" || caip2 === "eip155:42161";
}

export function chainByChainId(chainId: number): UniswapChainConfig | null {
  if (chainId === 8453) return CHAINS["eip155:8453"];
  if (chainId === 42161) return CHAINS["eip155:42161"];
  return null;
}

export interface ParsedAsset {
  chain: SupportedChain;
  kind: "native" | "erc20";
  address: Address; // ZERO_ADDRESS for native
  wrappedAddress: Address; // WETH9 for native, else address
}

export function parseAssetId(asset: string): ParsedAsset | null {
  const s = String(asset ?? "").trim();
  const nativeMatch = s.match(/^native:(eip155:\d+)$/i);
  if (nativeMatch) {
    const chain = nativeMatch[1]!.toLowerCase();
    if (!isSupportedChain(chain)) return null;
    const cfg = CHAINS[chain];
    return { chain, kind: "native", address: ZERO_ADDRESS, wrappedAddress: cfg.weth9 };
  }
  const erc20Match = s.match(/^erc20:(eip155:\d+):(0x[0-9a-fA-F]{40})$/i);
  if (erc20Match) {
    const chain = erc20Match[1]!.toLowerCase();
    if (!isSupportedChain(chain)) return null;
    const addr = erc20Match[2]! as Address;
    if (addr.toLowerCase() === ZERO_ADDRESS) {
      return { chain, kind: "native", address: ZERO_ADDRESS, wrappedAddress: CHAINS[chain].weth9 };
    }
    return { chain, kind: "erc20", address: addr, wrappedAddress: addr };
  }
  return null;
}
