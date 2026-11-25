/**
 * Human-friendly asset and pair formatting.
 * Maps wire asset IDs like `paper:sol`, `paper:usdc`, `fiat:usd`, `binance:SOL`,
 * `truemarkets:ETH`, `x:ETH` to clean uppercase symbols (`SOL`, `USDC`, `USD`, `ETH`).
 */
export function formatAssetName(id: string | null | undefined): string {
  if (!id) return "";
  const trimmed = id.trim();
  if (!trimmed) return "";
  const idx = trimmed.indexOf(":");
  const raw = idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
  return raw.toUpperCase();
}

export function formatPair(assets: readonly string[] | null | undefined): string {
  if (!assets || assets.length === 0) return "";
  return assets.map(formatAssetName).filter(Boolean).join(" / ");
}
