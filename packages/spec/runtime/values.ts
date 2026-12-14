// The small values the bus's shapes share: a decimal string, and a list of assets.
// Spec: docs/reference/threads/tools/quote.mdx, "Fields"; docs/modes/assets.mdx
import { z } from "zod";
import type { AListOfAssets } from "../types/assets";
import { load } from "./load";
import { defOf, mapZod } from "./zod-tree";

/** A price or a size: a decimal string, so nothing is lost to rounding. */
export const DECIMAL = /^\d+(\.\d{1,18})?$/;

/** The asset list is readonly, and so is every list inside it, as the shape always was: a parsed list is frozen. */
const readonlyLists = (node: z.ZodType): z.ZodType =>
  mapZod(node, (n) => (defOf(n).type === "array" ? (n as z.ZodArray<z.ZodType>).readonly() : n));

/** What a position trades: a list of asset ids, possibly nested (docs/modes/assets.mdx). */
export const AssetList: z.ZodType<AListOfAssets> = readonlyLists(load("assets")) as z.ZodType<AListOfAssets>;
