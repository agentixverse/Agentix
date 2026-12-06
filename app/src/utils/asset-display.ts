/**
 * Single source of truth for human-readable asset, pair, and network display (Steps 12.8f–12.8g).
 *
 * Agentix never hardcodes a token list (docs/reference/threads/tools/assets.mdx):
 * - Token symbols, names, and decimals come from the thread's `assets` tool (`GET /threads/:id/assets?assets=...`).
 * - Network names and native coins come from the host's `chains` table (`GET /treasury/chains`).
 * - Unknown / unloaded on-chain assets render cleanly as shortened addresses + network label (never raw 54-char IDs).
 */

export interface ChainDisplayInfo {
  caip2: string;
  name: string;
  native: string;
  decimals?: number;
  native_decimals?: number;
}

export interface AssetMetaHint {
  asset?: string;
  symbol: string;
  name?: string;
  network?: string | null;
  decimals?: number;
  logo?: string | null;
}

export type AssetMetaLookup =
  | ReadonlyMap<string, AssetMetaHint>
  | Readonly<Record<string, AssetMetaHint>>
  | null
  | undefined;

export interface AssetDisplayOptions {
  meta?: AssetMetaLookup;
  chains?: readonly ChainDisplayInfo[] | ReadonlyMap<string, ChainDisplayInfo> | null;
}

export interface ResolvedAssetDisplay {
  asset: string;
  symbol: string;
  name: string;
  networkCaip2: string | null;
  networkLabel: string | null;
  shortLabel: string;
  isUsdLike: boolean;
  decimals: number | null;
  logo: string | null;
}

const USD_LIKE_SYMBOLS = new Set([
  "USD",
  "USDC",
  "USDBC",
  "USDC.E",
  "USDT",
  "USDS",
  "DAI",
  "BUSD",
  "FDUSD",
  "USDE",
  "PYUSD",
]);

function lookupMeta(asset: string, meta: AssetMetaLookup): AssetMetaHint | null {
  if (!meta) return null;
  if (meta instanceof Map) {
    const exact = meta.get(asset);
    if (exact) return exact;
    const lower = asset.toLowerCase();
    for (const [k, v] of meta.entries()) {
      if (k.toLowerCase() === lower) return v;
    }
    return null;
  }
  const rec = meta as Readonly<Record<string, AssetMetaHint>>;
  if (asset in rec && rec[asset]) return rec[asset]!;
  const lower = asset.toLowerCase();
  for (const [k, v] of Object.entries(rec)) {
    if (k.toLowerCase() === lower) return v;
  }
  return null;
}

function lookupChain(
  caip2: string | null | undefined,
  chains: AssetDisplayOptions["chains"],
): ChainDisplayInfo | null {
  if (!caip2 || !chains) return null;
  const norm = caip2.trim();
  if (!Array.isArray(chains)) {
    const map = chains as ReadonlyMap<string, ChainDisplayInfo>;
    return map.get(norm) ?? map.get(norm.toLowerCase()) ?? null;
  }
  const lower = norm.toLowerCase();
  return chains.find((c) => c.caip2 === norm || c.caip2.toLowerCase() === lower) ?? null;
}

/** Shorten an EVM hex address or Solana base58 mint cleanly (`0x4200…0006` / `EPjF…TDt1`). */
export function shortenOnchainAddress(addr: string): string {
  const s = addr.trim();
  if (s.length <= 12) return s;
  if (/^0x[0-9a-fA-F]{10,}$/.test(s)) {
    return `${s.slice(0, 6)}…${s.slice(-4)}`;
  }
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

/** Whether an asset ID is a canonical on-chain ID (`native:`, `erc20:`, `spl:`) or a legacy uppercased host-stripped CAIP string. */
export function isChainAssetId(asset: string | null | undefined): boolean {
  if (!asset) return false;
  const s = asset.trim();
  return /^(native|erc20|spl):/i.test(s) || /^(eip155:\d+|solana:[1-9A-HJ-NP-Za-km-z]+)(:|$)/i.test(s);
}

/** Normalize legacy host-stripped strings like `EIP155:8453:0X4200...` or `EIP155:8453` back to canonical form. */
export function normalizeAssetId(raw: string): string {
  const s = raw.trim();
  if (!s) return s;
  const legacyErc20 = s.match(/^eip155:(\d+):(0x[0-9a-fA-F]{40})$/i);
  if (legacyErc20) {
    return `erc20:eip155:${legacyErc20[1]}:${legacyErc20[2]}`;
  }
  const legacyNative = s.match(/^eip155:(\d+)$/i);
  if (legacyNative) {
    return `native:eip155:${legacyNative[1]}`;
  }
  const legacySolSpl = s.match(/^solana:([1-9A-HJ-NP-Za-km-z]{16,44}):([1-9A-HJ-NP-Za-km-z]{32,44})$/i);
  if (legacySolSpl) {
    return `spl:solana:${legacySolSpl[1]}:${legacySolSpl[2]}`;
  }
  const legacySolNative = s.match(/^solana:([1-9A-HJ-NP-Za-km-z]{16,44})$/i);
  if (legacySolNative) {
    return `native:solana:${legacySolNative[1]}`;
  }
  return s;
}

const FALLBACK_CHAIN_LABELS: Record<string, string> = {
  "eip155:1": "Ethereum",
  "eip155:10": "Optimism",
  "eip155:130": "Unichain",
  "eip155:133": "HSK Testnet",
  "eip155:177": "HSK",
  "eip155:8453": "Base",
  "eip155:42161": "Arbitrum",
};

/** Human-readable chain name from the host's `chains` list (with clean CAIP fallback before chains load). */
export function formatNetworkLabel(
  network: string | null | undefined,
  chains?: AssetDisplayOptions["chains"],
): string | null {
  if (!network) return null;
  const trimmed = network.trim();
  if (!trimmed) return null;
  const known = lookupChain(trimmed, chains);
  if (known?.name) return known.name;
  const fallback = FALLBACK_CHAIN_LABELS[trimmed.toLowerCase()];
  if (fallback) return fallback;
  const evmMatch = trimmed.match(/^eip155:(\d+)$/i);
  if (evmMatch) {
    return `Chain ${evmMatch[1]}`;
  }
  if (/^solana:/i.test(trimmed)) {
    return "Solana";
  }
  return trimmed;
}

/** Sensible whole-unit gas reserve default for a network (never hardcoded "1" ETH). */
export function defaultGasReserveForNetwork(
  network: string | null | undefined,
  nativeSymbol?: string | null,
): string {
  const net = (network ?? "").toLowerCase();
  const sym = (nativeSymbol ?? "").toUpperCase();
  if (net.startsWith("solana:") || sym === "SOL") return "0.05";
  if (sym === "HSK" || net === "eip155:177" || net === "eip155:133") return "0.1";
  return "0.01";
}

/** Format smallest-unit integer string (`"10000000000000000"`) into human units (`"0.01 ETH"`). */
export function formatBaseUnits(
  baseUnits: string | null | undefined,
  decimals: number,
  symbol?: string | null,
  maxFractionDigits = 6,
): string {
  if (!baseUnits) return "";
  const trimmed = baseUnits.trim();
  const neg = trimmed.startsWith("-");
  const digits = neg ? trimmed.slice(1) : trimmed;
  if (!/^\d+$/.test(digits)) return symbol ? `${trimmed} ${symbol}` : trimmed;
  const d = Math.max(0, Math.min(36, Math.trunc(decimals)));
  let human: string;
  if (d === 0) {
    human = `${neg ? "-" : ""}${digits}`;
  } else {
    const padded = digits.padStart(d + 1, "0");
    const whole = padded.slice(0, -d) || "0";
    const frac = padded.slice(-d).slice(0, maxFractionDigits).replace(/0+$/, "");
    human = `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
  }
  return symbol ? `${human} ${symbol}` : human;
}

/** Resolve any canonical or off-chain asset ID to human-readable display fields. */
export function resolveAssetDisplay(
  rawAsset: string | null | undefined,
  opts: AssetDisplayOptions = {},
): ResolvedAssetDisplay {
  const original = (rawAsset ?? "").trim();
  if (!original) {
    return {
      asset: "",
      symbol: "",
      name: "",
      networkCaip2: null,
      networkLabel: null,
      shortLabel: "",
      isUsdLike: false,
      decimals: null,
      logo: null,
    };
  }

  const asset = normalizeAssetId(original);
  const meta = lookupMeta(asset, opts.meta) ?? lookupMeta(original, opts.meta);

  // Extract CAIP-2 network if on-chain
  let networkCaip2: string | null = meta?.network ?? null;
  let onchainKind: "native" | "erc20" | "spl" | null = null;
  let onchainAddr: string | null = null;

  const nativeMatch = asset.match(/^native:((?:eip155|solana):[^:]+)$/i);
  const erc20Match = asset.match(/^erc20:(eip155:\d+):(0x[0-9a-fA-F]{40})$/i);
  const splMatch = asset.match(/^spl:(solana:[^:]+):([^:]+)$/i);

  if (nativeMatch) {
    onchainKind = "native";
    networkCaip2 = nativeMatch[1]!.toLowerCase().startsWith("eip155:")
      ? nativeMatch[1]!.toLowerCase()
      : nativeMatch[1]!;
  } else if (erc20Match) {
    onchainKind = "erc20";
    networkCaip2 = erc20Match[1]!.toLowerCase();
    onchainAddr = erc20Match[2]!;
  } else if (splMatch) {
    onchainKind = "spl";
    networkCaip2 = splMatch[1]!;
    onchainAddr = splMatch[2]!;
  }

  const chainInfo = lookupChain(networkCaip2, opts.chains);
  const networkLabel = formatNetworkLabel(networkCaip2, opts.chains);

  if (meta && meta.symbol) {
    const sym = meta.symbol.trim();
    const isUsdLike = USD_LIKE_SYMBOLS.has(sym.toUpperCase());
    return {
      asset,
      symbol: sym,
      name: meta.name?.trim() || sym,
      networkCaip2,
      networkLabel,
      shortLabel: networkLabel ? `${sym} (${networkLabel})` : sym,
      isUsdLike,
      decimals: meta.decimals ?? null,
      logo: meta.logo ?? null,
    };
  }

  if (onchainKind === "native") {
    const sym =
      chainInfo?.native ||
      (networkCaip2?.startsWith("solana:") ? "SOL" : "ETH");
    const name = sym === "SOL" ? "Solana" : sym === "ETH" ? "Ether" : sym;
    const decimals = chainInfo?.native_decimals ?? chainInfo?.decimals ?? (networkCaip2?.startsWith("solana:") ? 9 : 18);
    return {
      asset,
      symbol: sym,
      name,
      networkCaip2,
      networkLabel,
      shortLabel: networkLabel ? `${sym} (${networkLabel})` : sym,
      isUsdLike: USD_LIKE_SYMBOLS.has(sym.toUpperCase()),
      decimals,
      logo: null,
    };
  }

  if ((onchainKind === "erc20" || onchainKind === "spl") && onchainAddr) {
    const shortAddr = shortenOnchainAddress(onchainAddr);
    return {
      asset,
      symbol: shortAddr,
      name: networkLabel ? `Token on ${networkLabel}` : "Token",
      networkCaip2,
      networkLabel,
      shortLabel: networkLabel ? `${shortAddr} (${networkLabel})` : shortAddr,
      isUsdLike: false,
      decimals: null,
      logo: null,
    };
  }

  // Off-chain / fiat (`fiat:usd`, `paper:sol`, `binance:USDT`, `truemarkets:ETH`)
  const colonIdx = asset.indexOf(":");
  const sym = (colonIdx >= 0 ? asset.slice(colonIdx + 1) : asset).toUpperCase();
  return {
    asset,
    symbol: sym,
    name: sym,
    networkCaip2: null,
    networkLabel: null,
    shortLabel: sym,
    isUsdLike: USD_LIKE_SYMBOLS.has(sym),
    decimals: null,
    logo: null,
  };
}

/** Whether an asset represents a USD / USD-pegged stablecoin (works on ERC-20/SPL once resolved via thread metadata). */
export function isUsdLikeAssetDisplay(
  asset: string | null | undefined,
  opts: AssetDisplayOptions = {},
): boolean {
  if (!asset) return true;
  return resolveAssetDisplay(asset, opts).isUsdLike;
}

/** Format a trading pair from either `[base, quote]` asset IDs or an already-joined pair string. */
export function formatPairDisplay(
  assetsOrPair: readonly string[] | string | null | undefined,
  opts: AssetDisplayOptions & { separator?: string; showNetwork?: boolean } = {},
): string {
  const sep = opts.separator ?? "/";
  let parts: string[] = [];
  if (Array.isArray(assetsOrPair)) {
    parts = assetsOrPair.slice(0, 2).map((a) => String(a ?? "").trim()).filter(Boolean);
  } else if (typeof assetsOrPair === "string" && assetsOrPair.trim()) {
    const trimmed = assetsOrPair.trim();
    if (trimmed.includes("/")) {
      parts = trimmed.split("/").map((p) => p.trim()).filter(Boolean);
    } else {
      return resolveAssetDisplay(trimmed, opts).symbol;
    }
  }
  if (parts.length === 0) return "";
  const resolved = parts.map((p) => resolveAssetDisplay(p, opts));
  const basePair = resolved.map((r) => r.symbol).filter(Boolean).join(sep);
  if (!opts.showNetwork) return basePair;
  const sharedNet =
    resolved[0]?.networkLabel &&
    resolved.every((r) => !r.networkLabel || r.networkLabel === resolved[0]!.networkLabel)
      ? resolved[0]!.networkLabel
      : null;
  return sharedNet ? `${basePair} · ${sharedNet}` : basePair;
}
