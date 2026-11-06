import type { ThreadCaller } from "../tradespace/connect";
import type { Sandboxes } from "./sandboxes";

// created → connected: its first statement answers.
export function realThreads(sandboxes: Sandboxes): ThreadCaller {
  return {
    async connect(orb) {
      await sandboxes.openPaperAccount(orb.id);
      const { address } = await sandboxes.statementOf(orb.id, null);
      return { address: address ?? null };
    },
  };
}
