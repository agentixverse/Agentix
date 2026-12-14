import { DECIMAL_RE as DECIMAL, places, scaled, times } from "@agentix/kernel";
import { Depth, Funding, Instrument as SpecInstrument, Items as DataItems, Mark, Quote } from "@agentix/spec";
import { z } from "zod";

export { DECIMAL, places, scaled, times };
export { Depth, Funding, SpecInstrument as Instrument, Mark, Quote, DataItems };

/**
 * One list's instrument, from what a thread's `instruments` tool answers: everything it trades.
 * Null when it trades no such list. An answer that isn't a list of instruments is refused.
 */
export function instrumentIn(listed: unknown, assets: readonly unknown[]): z.infer<typeof SpecInstrument> | null {
  const all = z.array(z.unknown()).parse(listed);
  const key = JSON.stringify(assets);
  for (const x of all) {
    const i = SpecInstrument.safeParse(x);
    if (i.success && JSON.stringify(i.data.assets) === key) return i.data;
  }
  return null;
}
