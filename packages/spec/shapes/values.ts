/**
 * The small values the bus's shapes share: a decimal string, a time, money, a list of assets.
 * Moved from host-old/src/threads/market.ts and host-old/src/modes/assets.ts, which now import them.
 *
 * Spec: docs/reference/threads/tools/quote.mdx, "Fields"; docs/modes/assets.mdx
 */
import { z } from "zod";
import { MoneyWire } from "@agentix/kernel";

/** A price or a size: a decimal string, so nothing is lost to rounding. */
export const DECIMAL = /^\d+(\.\d{1,18})?$/;
export const Decimal = z.string().regex(DECIMAL).describe("A decimal string.");

/** A moment, in epoch ms. */
export const Time = z.number().int().positive().describe("Epoch ms.");

/** Money on the wire, the kernel's one shape: `{ amount, asset, decimals }`, with its fields' words. */
export const Money = MoneyWire.extend({
  amount: MoneyWire.shape.amount.describe("A whole number in a string, in the asset's smallest unit. Negative for money that left."),
  asset: MoneyWire.shape.asset.describe("The asset, named `type:address`, such as `binance:SOL`."),
  decimals: MoneyWire.shape.decimals.describe("How many decimal places the asset has."),
}).meta({ title: "An amount" });

/** What a position trades: a list of asset ids, possibly nested (docs/modes/assets.mdx). */
export type AssetList = readonly (string | AssetList)[];
export const AssetList: z.ZodType<AssetList> = z
  .lazy(() => z.array(z.union([z.string(), AssetList])).readonly())
  .meta({ id: "asset_list", title: "A list of assets", description: "Each place an asset's full name, or a list of them, as the mode's shape says." });
