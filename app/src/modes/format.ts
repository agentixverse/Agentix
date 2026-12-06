/**
 * Pure formatting helpers shared across all trading mode modules.
 * Spec-aware: respects canonical on-chain assets (`native:`, `erc20:`, `spl:`),
 * `<venue>:<symbol>`, and `fiat:<ccy>` via `asset-display.ts` (Step 12.8g).
 */
import {
  formatPairDisplay,
  isUsdLikeAssetDisplay,
  resolveAssetDisplay,
  type AssetDisplayOptions,
} from "@/utils/asset-display";

export function assetSymbol(
  asset: string | null | undefined,
  opts?: AssetDisplayOptions,
): string {
  return resolveAssetDisplay(asset, opts).symbol;
}

export function isUsdLikeAsset(
  asset: string | null | undefined,
  opts?: AssetDisplayOptions,
): boolean {
  return isUsdLikeAssetDisplay(asset, opts);
}

export function formatPairFromAssets(
  assets: unknown,
  fallback: string | null,
  opts?: AssetDisplayOptions,
): string {
  if (Array.isArray(assets) && assets.length >= 2) {
    const out = formatPairDisplay(
      assets.slice(0, 2).map(String),
      { ...opts, separator: "/" },
    );
    if (out) return out;
  }
  if (fallback) {
    const out = formatPairDisplay(fallback, { ...opts, separator: "/" });
    if (out) return out;
  }
  return "—";
}

export function formatQuoteAmount(
  n: number,
  quoteAsset?: string | null,
  opts?: { signed?: boolean; display?: AssetDisplayOptions },
): string {
  if (!Number.isFinite(n)) return "—";
  const sign = opts?.signed ? (n > 0 ? "+" : n < 0 ? "-" : "") : n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (isUsdLikeAsset(quoteAsset, opts?.display)) {
    const formatted =
      abs > 0 && abs < 0.01 ? abs.toFixed(4).replace(/0+$/, "") : abs.toFixed(2);
    return `${sign}$${formatted}`;
  }
  const sym = assetSymbol(quoteAsset, opts?.display);
  const decimals = abs >= 100 ? 2 : abs >= 1 ? 4 : 6;
  return `${sign}${abs.toFixed(decimals)}${sym ? ` ${sym}` : ""}`;
}

export function formatCompactPrice(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 100) return n.toFixed(2);
  if (n >= 1) return n.toFixed(4);
  return n.toFixed(5);
}

export function formatCompactQty(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 100) return n.toFixed(1);
  if (n >= 1) return n.toFixed(2);
  return n.toFixed(4);
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const totalSecs = Math.round(ms / 1000);
  if (totalSecs < 60) return `${totalSecs}s`;
  const mins = Math.floor(totalSecs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
}

export function parseAtomicQty(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  if (raw && typeof raw === "object") {
    const rec = raw as { amount?: string | number; decimals?: number };
    const amt = Number(rec.amount);
    const dec = typeof rec.decimals === "number" ? rec.decimals : 0;
    if (Number.isFinite(amt)) return amt / 10 ** dec;
  }
  return null;
}
