// Buy the coin and hold it (docs/modes/outright.mdx#spot). Nothing is borrowed, so it only opens with
// a buy, and a close can't flip. Its money is `settle` in threads/kit/fill.js, shared by a test and paper.
import { Money } from "@agentix/kernel";
import { z } from "zod";
import { times, type Instrument } from "../threads/market";
import type { Mode } from "./index";

export const spot: Mode = {
  name: "spot",
  kind: "spot",
  assets: ["base", "quote"],
  settings: z.strictObject({ order_types: z.array(z.enum(["market", "limit", "stop"])).min(1), brackets: z.boolean().optional() }),
  opens: ["buy"],
  simulates: ["market", "stop"],
  atRisk(i: Instrument, qty) {
    const size = times(BigInt(qty.amount), qty.decimals, i.contract_size);
    return Money.of(size.amount, i.base, size.decimals);
  },
};
