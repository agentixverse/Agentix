import type { Database } from "bun:sqlite";
import { StaleMove, move } from "../lifecycle/machine";
import { orbMachine } from "../lifecycle/machines";
import type { HostQueue, JobHandler } from "../infrastructure/queue";

/** What a network thread does for an orb. A venue connection has no address of its own. */
export type ThreadCaller = {
  connect(orb: { id: number; sector_id: number; network: string; release_hash: string }): Promise<{ address: string | null }>;
};

export const CONNECT_JOB = "orb.connect";

// created → connected. The call reaches outside the database, so it runs as a job and can run
// twice. That's safe: the thread must answer the same for the same orb, and the guarded move
// lets only one run win. Until it works the orb stays `created`, saying why.
export function connectHandler(db: () => Database | null, threads: ThreadCaller): JobHandler {
  return async (data) => {
    const { orb_id } = data as { orb_id: number };
    const d = db();
    if (!d) throw new Error("the database isn't open");
    const orb = d
      .query(
        `SELECT o.id, o.sector_id, o.network, o.state, t.release_hash FROM orbs o
         JOIN threads t ON t.orb_id = o.id AND t.role = 'network' WHERE o.id = ?`
      )
      .get(orb_id) as { id: number; sector_id: number; network: string; state: string; release_hash: string } | null;
    if (!orb || orb.state !== "created") return;
    try {
      const { address } = await threads.connect(orb);
      move(d, orbMachine, "orbs", orb.id, "created", "connected", { address, last_error: null });
    } catch (error) {
      if (error instanceof StaleMove) return; // another run already connected it
      d.query("UPDATE orbs SET last_error = ? WHERE id = ? AND state = 'created'").run((error as Error).message, orb.id);
      throw error;
    }
  };
}

/** After a crash the job may be gone or never added. Any orb still `created` gets another. */
export async function requeueUnconnected(db: Database, queue: HostQueue, backoffMs?: number) {
  const rows = db.query("SELECT id FROM orbs WHERE state = 'created'").all() as { id: number }[];
  for (const { id } of rows) await queue.addRetrying(CONNECT_JOB, { orb_id: id }, 8, backoffMs);
}
