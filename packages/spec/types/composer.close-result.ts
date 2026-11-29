/* Made by packages/spec/build.ts from schemas/composer.close-result.schema.json. Don't edit: run `bun run build` there. */

/**
 * Standardized output of `<orb>.close`.
 */
export interface ComposerCloseResult {
  trade_id: string;
  state: "filled";
  price: number;
  qty: number;
  pnl_usd: number | null;
  slippage: number | null;
  at: number;
}
