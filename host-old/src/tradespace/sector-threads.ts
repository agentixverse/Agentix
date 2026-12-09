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
import { isSimulated, kindOf, supportsFork, type Manifest } from "../threads/manifest";
import { installedRelease, installedReleases, type Release } from "../threads/releases";
import { Refusal } from "./errors";
import { getSector, type Mode as SectorMode } from "./sectors";

/**
 * Why this thread release can't be installed in a sector of `mode`, or null if allowed.
 * - `live` refuses any `simulated: true` thread (network or data).
 * - `paper` accepts any non-simulated data thread, any `simulated: true` thread, or a real network thread declaring `fork: true`.
 */
export function sectorThreadModeProblem(manifest: Manifest, mode: SectorMode): string | null {
  if (mode === "live" && isSimulated(manifest)) {
    return `a live sector can't install simulated thread ${manifest.name}`;
  }
  if (kindOf(manifest) !== "network") return null;
  if (mode === "paper" && !isSimulated(manifest) && !supportsFork(manifest)) {
    return `${manifest.name} does not support fork mode; it can only run in a live sector`;
  }
  return null;
}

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

/** What in this sector uses a thread: its live orbs that attach it, and its deployments not stopped whose file or bindings use it. */
export function usedBy(db: Database, sectorId: number, name: string): { orbs: number[]; deployments: number[] } {
  const orbs = rows(
    z.object({ id: z.number() }),
    db
      .query(
        "SELECT DISTINCT o.id FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.sector_id = ? AND o.state != 'archived' AND i.state = 'attached' AND i.thread = ? ORDER BY o.id",
      )
      .all(sectorId, name),
  ).map((r) => r.id);
  const byFile = rows(z.object({ id: z.number(), file: z.string().nullable() }), db.query("SELECT id, file FROM deployments WHERE sector_id = ? AND state != 'stopped' ORDER BY id").all(sectorId))
    .filter((d) => threadsOfFile(d.file).includes(name))
    .map((d) => d.id);
  const byBinding = rows(
    z.object({ id: z.number() }),
    db
      .query(
        `SELECT DISTINCT d.id FROM deployments d
         JOIN deployment_bindings dbind ON dbind.deployment_id = d.id
         JOIN instances i ON i.id = dbind.instance_id
         WHERE d.sector_id = ? AND d.state != 'stopped' AND dbind.stopped_at IS NULL AND i.thread = ?
         ORDER BY d.id`,
      )
      .all(sectorId, name),
  ).map((r) => r.id);
  const deployments = [...new Set([...byFile, ...byBinding])].sort((a, b) => a - b);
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
  instance_id: number | null;
  release: Release;
  /** Why this sector can't install it, or null: an installed row is never refused. */
  incompatible_reason: string | null;
  used_by: { orbs: number[]; deployments: number[] };
};

/** Active data-thread instance id for a sector, or null if not installed or if it's a network thread. */
export function sectorDataInstanceId(db: Database, sectorId: number, name: string): number | null {
  const row = db
    .query<{ id: number }, [number, string]>(
      `SELECT i.id FROM instances i
       LEFT JOIN orbs o ON o.instance_id = i.id
       WHERE i.sector_id = ? AND i.thread = ? AND i.state = 'attached' AND o.id IS NULL
       ORDER BY i.id DESC LIMIT 1`,
    )
    .get(sectorId, name);
  return row?.id ?? null;
}

function rowOf(db: Database, sectorId: number, release: Release): SectorThread {
  const mode = getSector(db, sectorId).mode;
  const r = db.query("SELECT installed_at FROM sector_threads WHERE sector_id = ? AND name = ? AND state = 'installed'").get(sectorId, release.name) as { installed_at: number } | null;
  const kind = kindOf(release.manifest);
  const instance_id = r && kind !== "network" ? sectorDataInstanceId(db, sectorId, release.name) : null;
  return {
    name: release.name,
    kind,
    installed: !!r,
    installed_at: r?.installed_at ?? null,
    instance_id,
    release,
    incompatible_reason: r ? null : sectorThreadModeProblem(release.manifest, mode),
    used_by: usedBy(db, sectorId, release.name),
  };
}

/** One row per installed thread name, each saying why this sector can't install it (`incompatible_reason`), or null. */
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
    const sector = getSector(db, sectorId);
    const release = releaseNamed(db, name);
    const problem = sectorThreadModeProblem(release.manifest, sector.mode);
    if (problem) throw new Refusal(400, problem);
    db.query(
      "INSERT INTO sector_threads (sector_id, name, installed_at, state) VALUES (?, ?, ?, 'installed') ON CONFLICT (sector_id, name) DO UPDATE SET state = 'installed', installed_at = CASE WHEN state = 'installed' THEN installed_at ELSE excluded.installed_at END"
    ).run(sectorId, name, now);
    if (kindOf(release.manifest) !== "network") {
      const existing = db
        .query<{ id: number; state: string }, [number, string]>(
          `SELECT i.id, i.state FROM instances i
           LEFT JOIN orbs o ON o.instance_id = i.id
           WHERE i.sector_id = ? AND i.thread = ? AND o.id IS NULL
           ORDER BY i.id DESC LIMIT 1`,
        )
        .get(sectorId, name);
      if (existing) {
        db.query("UPDATE instances SET state = 'attached', release_hash = ? WHERE id = ?").run(release.hash, existing.id);
      } else {
        db.query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, ?, ?, 'attached', ?)").run(
          sectorId,
          name,
          release.hash,
          now,
        );
      }
    }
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
    if (kindOf(release.manifest) !== "network") {
      db.query(
        `UPDATE instances SET state = 'detached'
         WHERE sector_id = ? AND thread = ? AND id NOT IN (SELECT instance_id FROM orbs WHERE instance_id IS NOT NULL)`,
      ).run(sectorId, name);
    }
    return rowOf(db, sectorId, release);
  }).immediate();
}
