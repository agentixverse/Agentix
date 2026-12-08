// Tests that aren't about installing: their sector installs every thread the tradespace has, as a user
// who installed all of them would (host-issues-threads M4). The install rules have their own test,
// tests/unit/m4-sector-threads.test.ts.
import type { Database } from "bun:sqlite";
import { installedReleases } from "../../src/threads/releases";
import { installSectorThread, sectorThreadModeProblem } from "../../src/tradespace/sector-threads";
import { getSector } from "../../src/tradespace/sectors";

export function installEverything(db: Database, sectorId: number) {
  const sector = getSector(db, sectorId);
  for (const r of installedReleases(db)) {
    if (sectorThreadModeProblem(r.manifest, sector.mode) === null) {
      installSectorThread(db, sectorId, r.name);
    }
  }
}

type Call = (method: string, path: string, body?: unknown) => Promise<{ status?: number; body: any }>;

/** The same, over the API: what the sector's Threads screen does when you install each thread. */
export async function installEverythingOver(call: Call, sectorId: number) {
  const listed = await call("GET", `/sectors/${sectorId}/threads`);
  for (const t of listed.body as { name: string; installed: boolean }[]) {
    if (!t.installed) await call("POST", `/sectors/${sectorId}/threads/${t.name}/install`, {});
  }
}
