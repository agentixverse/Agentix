import {
  formatPairDisplay,
  resolveAssetDisplay,
  type AssetDisplayOptions,
} from "@/utils/asset-display";

/**
 * Human-friendly asset and pair formatting backed by `asset-display.ts` (Step 12.8g).
 * Resolves symbols from thread `assets` metadata + host `chains`, with clean shortened
 * address fallback for unknown on-chain IDs and uppercase symbol stripping for venue coins.
 */
export function formatAssetName(
  id: string | null | undefined,
  opts?: AssetDisplayOptions,
): string {
  return resolveAssetDisplay(id, opts).symbol;
}

export function formatPair(
  assets: readonly string[] | null | undefined,
  opts?: AssetDisplayOptions & { separator?: string; showNetwork?: boolean },
): string {
  if (!assets || assets.length === 0) return "";
  return formatPairDisplay(assets, { separator: " / ", ...opts });
}
