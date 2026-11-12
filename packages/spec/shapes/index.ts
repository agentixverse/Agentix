/**
 * Every shape the docs name, by its schema id. A new shape is one file in this folder and one line here.
 */
import type { z } from "zod";
import { SpotOrder } from "./spot.order";

export const SHAPES: Record<string, z.ZodType> = {
  "spot.order": SpotOrder,
};
