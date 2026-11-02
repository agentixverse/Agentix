import type { ThreadCaller } from "../tradespace/connect";
import type { Sandboxes } from "./sandboxes";

// created → connected: the first balance read answers.
export function realThreads(sandboxes: Sandboxes): ThreadCaller {
  return {
    async connect(orb) {
      const { address } = await sandboxes.balancesOf(orb.id);
      return { address: address ?? null };
    },
  };
}
