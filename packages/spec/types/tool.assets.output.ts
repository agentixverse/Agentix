/* Made by packages/spec/build.ts from schemas/tool.assets.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolAssetsOutput {
  /**
   * Assets matching the request.
   */
  items: AnAsset[];
  /**
   * Opaque cursor for the next page, or `null` when there are no more items.
   */
  next: string | null;
  /**
   * When the returned catalog snapshot was refreshed, in epoch ms.
   */
  as_of: number;
}
export interface AnAsset {
  /**
   * The asset's canonical ID (e.g. `erc20:eip155:8453:0x...`, `native:eip155:8453`, `binance:SOL`).
   */
  asset: string;
  /**
   * CAIP-2 network identifier for on-chain assets, or `null` for off-chain/venue assets.
   */
  network: string | null;
  /**
   * Short ticker symbol (e.g. `USDC`, `ETH`, `SOL`).
   */
  symbol: string;
  /**
   * Human-readable asset name.
   */
  name: string;
  /**
   * Smallest-unit decimal places.
   */
  decimals: number;
  /**
   * HTTPS URL for the asset logo, or `null`. Never `ipfs://`.
   */
  logo: string | null;
}
