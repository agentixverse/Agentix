import { cn } from "@/utils";

type AssetMeta = { name: string; color: string };

const ASSET_META: Record<string, AssetMeta> = {
  USD: { name: "US Dollar", color: "#16a34a" },
  USDC: { name: "USD Coin", color: "#2775ca" },
  USDT: { name: "Tether", color: "#26a17b" },
  DAI: { name: "Dai", color: "#f5ac37" },
  SOL: { name: "Solana", color: "#9945ff" },
  BTC: { name: "Bitcoin", color: "#f7931a" },
  WBTC: { name: "Wrapped Bitcoin", color: "#f7931a" },
  ETH: { name: "Ethereum", color: "#627eea" },
  WETH: { name: "Wrapped Ether", color: "#627eea" },
  BNB: { name: "BNB", color: "#f0b90b" },
  JUP: { name: "Jupiter", color: "#14b8a6" },
  BONK: { name: "Bonk", color: "#f97316" },
};

const FALLBACK_COLORS = ["#6366f1", "#0ea5e9", "#ec4899", "#14b8a6", "#f59e0b", "#8b5cf6"];

export function assetMeta(ticker: string): AssetMeta {
  const known = ASSET_META[ticker.toUpperCase()];
  if (known) return known;
  let hash = 0;
  for (const ch of ticker) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return { name: ticker, color: FALLBACK_COLORS[hash % FALLBACK_COLORS.length]! };
}

const STABLES = new Set(["USD", "USDC", "USDT", "DAI", "BUSD", "FDUSD"]);

export function isStableTicker(ticker: string): boolean {
  return STABLES.has(ticker.toUpperCase());
}

/** Round token glyph: a tinted disc carrying a single crisp initial. */
export function AssetGlyph({ ticker, className }: { ticker: string; className?: string }) {
  const { color } = assetMeta(ticker);
  const upper = ticker.toUpperCase();
  const label = upper === "USD" ? "$" : upper.slice(0, 1);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-full font-outfit text-xs font-semibold",
        className,
      )}
      style={{
        color,
        backgroundColor: `color-mix(in oklab, ${color} 14%, transparent)`,
        boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${color} 24%, transparent)`,
      }}
    >
      {label}
    </span>
  );
}
