/**
 * Which threads a sector has installed (host-issues-threads M4; context/workers/tasks/host-issues-threads-m4.md).
 * The tradespace keeps every release (thread_registry); a sector installs a thread by NAME and always runs the
 * tradespace's current `installed` release of it, so an upgrade flows into every sector that has it.
 * Nothing is installed into a new sector on its own: the user installs what the sector uses.
 */
import type { Database } from "bun:sqlite";
import { rows } from "@agentix/kernel";
import { z } from "zod";
import { isHostHandle } from "../composer/runtime";
import { kindOf } from "../threads/manifest";
import { installedRelease, installedReleases, type Release } from "../threads/releases";
import { Refusal } from "./errors";
import { getSector } from "./sectors";

/** Every thread name a strategy file `uses`: an `orb` handle names its network thread, a `thread` handle a data thread. */
export function threadsOfFile(file: string | null): string[] {
  if (!file) return [];
  try {
    const parsed = z.looseObject({ uses: z.record(z.string(), z.looseObject({ orb: z.string().optional(), thread: z.string().optional() })).optional() }).safeParse(JSON.parse(file));
    if (!parsed.success || !parsed.data.uses) return [];
    const names = new Set<string>();
    for (const u of Object.values(parsed.data.uses)) {
      if (u.orb) names.add(u.orb);
      if (u.thread) names.add(u.thread);
    }
    return [...names].sort();
  } catch {
    return [];
  }
}

export const isInstalledIn = (db: Database, sectorId: number, name: string): boolean =>
  !!db.query("SELECT 1 FROM sector_threads WHERE sector_id = ? AND name = ? AND state = 'installed'").get(sectorId, name);

export const installedNamesIn = (db: Database, sectorId: number): Set<string> =>
  new Set(rows(z.object({ name: z.string() }), db.query("SELECT name FROM sector_threads WHERE sector_id = ? AND state = 'installed'").all(sectorId)).map((r) => r.name));

/** What in this sector uses a thread: its live orbs that attach it, and its deployments not stopped whose file uses it. */
export function usedBy(db: Database, sectorId: number, name: string): { orbs: number[]; deployments: number[] } {
  const orbs = rows(z.object({ id: z.number() }), db.query("SELECT DISTINCT o.id FROM orbs o JOIN threads t ON t.orb_id = o.id WHERE o.sector_id = ? AND o.state != 'archived' AND t.state = 'attached' AND t.name = ? ORDER BY o.id").all(sectorId, name)).map((r) => r.id);
  const deployments = rows(z.object({ id: z.number(), file: z.string().nullable() }), db.query("SELECT id, file FROM deployments WHERE sector_id = ? AND state != 'stopped' ORDER BY id").all(sectorId))
    .filter((d) => threadsOfFile(d.file).includes(name))
    .map((d) => d.id);
  return { orbs, deployments };
}

/** The refusal when a sector hasn't installed what something needs. One sentence, naming each missing thread. */
// Every name but the host's own handles must be installed: a typo is refused here, named, like any thread missing.
export function requireInstalledIn(db: Database, sectorId: number, names: readonly string[], what: string) {
  const missing = [...new Set(names)].filter((n) => !isHostHandle(n) && !isInstalledIn(db, sectorId, n)).sort();
  if (!missing.length) return;
  const list = missing.join(" and ");
  throw new Refusal(409, `${what} uses ${list}, which ${missing.length > 1 ? "aren't" : "isn't"} installed in sector ${sectorId}: install ${missing.length > 1 ? "them" : "it"} first`);
}

export type SectorThread = {
  name: string;
  kind: ReturnType<typeof kindOf>;
  installed: boolean;
  installed_at: number | null;
  release: Release;
  used_by: { orbs: number[]; deployments: number[] };
};

function rowOf(db: Database, sectorId: number, release: Release): SectorThread {
  const r = db.query("SELECT installed_at FROM sector_threads WHERE sector_id = ? AND name = ? AND state = 'installed'").get(sectorId, release.name) as { installed_at: number } | null;
  return { name: release.name, kind: kindOf(release.manifest), installed: !!r, installed_at: r?.installed_at ?? null, release, used_by: usedBy(db, sectorId, release.name) };
}

/** One row per thread name the tradespace has installed, whether or not this sector has installed it. */
export function listSectorThreads(db: Database, sectorId: number): SectorThread[] {
  getSector(db, sectorId);
  return installedReleases(db)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((r) => rowOf(db, sectorId, r));
}

function releaseNamed(db: Database, name: string): Release {
  const r = installedRelease(db, name);
  if (!r) throw new Refusal(404, `no installed thread called ${name}`);
  return r;
}

/** Install a thread into a sector. Installing again changes nothing and answers the same row. */
export function installSectorThread(db: Database, sectorId: number, name: string, now = Date.now()): SectorThread {
  return db.transaction(() => {
    getSector(db, sectorId);
    const release = releaseNamed(db, name);
    db.query(
      "INSERT INTO sector_threads (sector_id, name, installed_at, state) VALUES (?, ?, ?, 'installed') ON CONFLICT (sector_id, name) DO UPDATE SET state = 'installed', installed_at = CASE WHEN state = 'installed' THEN installed_at ELSE excluded.installed_at END"
    ).run(sectorId, name, now);
    return rowOf(db, sectorId, release);
  }).immediate();
}

/** Uninstall a thread from a sector, refused while anything in the sector still uses it. */
export function uninstallSectorThread(db: Database, sectorId: number, name: string): SectorThread {
  return db.transaction(() => {
    getSector(db, sectorId);
    const release = releaseNamed(db, name);
    const users = usedBy(db, sectorId, name);
    if (users.orbs.length || users.deployments.length) {
      const named = [...users.orbs.map((id) => `orb #${id}`), ...users.deployments.map((id) => `deployment #${id}`)];
      const list = named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : named[0];
      throw new Refusal(409, `${name} is used by ${list}`);
    }
    db.query("UPDATE sector_threads SET state = 'uninstalled' WHERE sector_id = ? AND name = ?").run(sectorId, name);
    return rowOf(db, sectorId, release);
  }).immediate();
}
