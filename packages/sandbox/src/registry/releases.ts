import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  canonicalHash,
  move,
  Refusal,
  RELEASE_REVOKED,
  releaseMachine,
  rows,
  sha256,
  sqlList,
  type ReleaseState,
} from "@agentix/kernel";
import { z } from "zod";
import { Manifest, asksForNothingNew, parseStored, releasedRooms } from "../threads/manifest";
import { scan, type ScanReport } from "./scan";

export type Log = (event: string, detail?: Record<string, unknown>) => void;

export type Release = {
  id: number;
  hash: string;
  name: string;
  version: string;
  manifest: Manifest;
  scan: ScanReport | null;
  trusted_by: "bundled" | "user" | null;
  state: ReleaseState;
};

type MetaRow = Omit<Release, "manifest" | "scan"> & { scan: string | null };
const META_COLUMNS = "id, hash, name, version, scan, trusted_by, state";
const manifestCache = new Map<string, { raw: string; manifest: Manifest }>();

function decodeMeta(db: Database, r: MetaRow): Release {
  const raw = (db.query("SELECT manifest FROM thread_registry WHERE id = ?").get(r.id) as { manifest: string }).manifest;
  let manifest = manifestCache.get(r.hash)?.raw === raw ? manifestCache.get(r.hash)!.manifest : undefined;
  if (!manifest) {
    manifest = parseStored(JSON.parse(raw));
    manifestCache.set(r.hash, { raw, manifest });
  }
  return {
    ...r,
    manifest,
    scan: r.scan ? (JSON.parse(r.scan) as ScanReport) : null,
  };
}

export const listReleases = (db: Database): Release[] =>
  (db.query(`SELECT ${META_COLUMNS} FROM thread_registry ORDER BY name, id`).all() as MetaRow[]).map((r) => decodeMeta(db, r));

export function byHash(db: Database, hash: string): Release | null {
  const r = db.query<MetaRow, [string]>(`SELECT ${META_COLUMNS} FROM thread_registry WHERE hash = ?`).get(hash);
  return r && decodeMeta(db, r);
}

export function installedRelease(db: Database, name: string): Release | null {
  const r = db.query(`SELECT ${META_COLUMNS} FROM thread_registry WHERE name = ? AND state = 'installed'`).get(name) as MetaRow | null;
  return r && decodeMeta(db, r);
}

export const installedReleases = (db: Database): Release[] =>
  (db.query(`SELECT ${META_COLUMNS} FROM thread_registry WHERE state = 'installed'`).all() as MetaRow[]).map((r) => decodeMeta(db, r));

export type Files = Record<string, Uint8Array>;
export const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/**
 * Reads ONLY official release files from a thread folder:
 * `agx.json`, optional `README.md` / `CHANGELOG.md`, optional `manifest.icon`,
 * `logic/**`, and optional `ui/**`. Ignores dev/build files.
 */
export function readReleaseFolder(dir: string, manifest: Manifest): Files {
  const out: Files = {};
  const addFile = (rel: string) => {
    const p = join(dir, rel);
    if (existsSync(p) && statSync(p).isFile()) out[rel] = readFileSync(p);
  };
  const walkSubdir = (sub: string) => {
    const root = join(dir, sub);
    if (!existsSync(root) || !statSync(root).isDirectory()) return;
    const walk = (d: string) => {
      for (const f of readdirSync(d).sort()) {
        if (f.startsWith(".")) continue;
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else out[relative(dir, p)] = readFileSync(p);
      }
    };
    walk(root);
  };

  addFile("agx.json");
  for (const entry of readdirSync(dir).sort()) {
    const lower = entry.toLowerCase();
    if (lower === "readme.md" || lower === "changelog.md") addFile(entry);
  }
  if (manifest.icon) addFile(manifest.icon);
  walkSubdir("logic");
  walkSubdir("ui");
  return out;
}

function readFolder(dir: string): Files {
  const out: Files = {};
  const walk = (d: string) => {
    for (const f of readdirSync(d).sort()) {
      if (f.startsWith(".")) continue;
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = readFileSync(p);
    }
  };
  walk(dir);
  return out;
}

/** The release's content hash: manifest plus every file's byte hash. */
function hashRelease(manifest: unknown, files: Files): string {
  const code = Object.fromEntries(Object.entries(files).map(([p, bytes]) => [p, sha256(bytes)]));
  return canonicalHash({ manifest, code });
}

function requireScanned(db: Database, hash: string): Release {
  const r = byHash(db, hash);
  if (!r) throw new Refusal(404, `no release ${hash}`);
  if (r.state !== "scanned") throw new Refusal(409, `release ${hash.slice(0, 12)} is ${r.state}, so it isn't waiting for you`);
  return r;
}

function retireStaleScanned(db: Database, name: string, keepHash: string, version: string) {
  const stale = db
    .query("SELECT id, version FROM thread_registry WHERE name = ? AND state = 'scanned' AND hash != ?")
    .all(name, keepHash) as { id: number; version: string }[];
  for (const row of stale) {
    if (Bun.semver.order(row.version, version) <= 0) {
      move(db, releaseMachine, "thread_registry", row.id, "scanned", "declined");
    }
  }
}

/** User trusts a scanned release and installs it. */
export function trustRelease(db: Database, hash: string): Release {
  return db.transaction(() => {
    const r = requireScanned(db, hash);
    const current = installedRelease(db, r.name);
    if (current && Bun.semver.order(r.version, current.version) < 0) {
      throw new Refusal(409, `${r.name} ${current.version} is installed, and a pin only moves forward`);
    }
    move(db, releaseMachine, "thread_registry", r.id, "scanned", "trusted", { trusted_by: "user" });
    if (current) move(db, releaseMachine, "thread_registry", current.id, "installed", "superseded");
    move(db, releaseMachine, "thread_registry", r.id, "trusted", "installed");
    retireStaleScanned(db, r.name, r.hash, r.version);
    const installed = byHash(db, hash)!;
    followInstalled(db, installed);
    return installed;
  }).immediate();
}

/** Final: you are never asked twice about the same hash. */
export function declineRelease(db: Database, hash: string): Release {
  return db.transaction(() => {
    const r = requireScanned(db, hash);
    move(db, releaseMachine, "thread_registry", r.id, "scanned", "declined");
    return byHash(db, hash)!;
  }).immediate();
}

/** Trust withdrawn: it is no longer installed, so nothing new can use it, and what's open can still close. */
export function beginRevoking(db: Database, r: Release) {
  move(db, releaseMachine, "thread_registry", r.id, r.state, "revoking");
}

/** Final: nothing is left on it, and it never runs again. */
export function endRevoking(db: Database, r: Release) {
  move(db, releaseMachine, "thread_registry", r.id, "revoking", "revoked");
}

export const stillRevoking = (db: Database) => listReleases(db).filter((r) => r.state === "revoking");

const everRevoked = (db: Database, name: string) =>
  !!db.query(`SELECT 1 FROM thread_registry WHERE name = ? AND state IN ${sqlList(RELEASE_REVOKED)} LIMIT 1`).get(name);

const storedAt = (dataDir: string, hash: string) => join(dataDir, "releases", hash);

function storeRelease(dataDir: string, files: Files, hash: string) {
  const to = storedAt(dataDir, hash);
  if (existsSync(to)) return;
  const temp = `${to}.partial`;
  rmSync(temp, { recursive: true, force: true });
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(temp, path)), { recursive: true });
    writeFileSync(join(temp, path), bytes);
  }
  renameSync(temp, to);
}

/** Stores files under their hash, with no registry row. */
export function storeFiles(dataDir: string, manifest: Manifest, files: Files): string {
  const hash = hashRelease(manifest, files);
  storeRelease(dataDir, files, hash);
  return hash;
}

/** The files of a release, proved to be the bytes it was named for. */
export function loadRelease(dataDir: string, hash: string): { manifest: Manifest; files: Files } {
  const dir = storedAt(dataDir, hash);
  if (!existsSync(dir)) throw new Error(`release ${hash.slice(0, 12)} has no stored files`);
  const files = readFolder(dir);
  const stored: unknown = JSON.parse(text(files["agx.json"] ?? new Uint8Array()));
  const manifest = parseStored(stored);
  if (hashRelease(stored, files) !== hash) {
    throw new Error(`release ${hash.slice(0, 12)} doesn't match its hash; its files were changed`);
  }
  return { manifest, files };
}

/**
 * Discovers releases in `threadsDir`, stores their content-addressed files in `dataDir/releases`,
 * scans them, and admits clean bundled releases into `thread_registry`.
 */
export function discoverReleases(
  db: Database,
  threadsDir: string,
  dataDir: string,
  log: Log,
  opts?: { checkCompatibility?: (db: Database, manifest: Manifest) => string | null },
) {
  const stored = join(dataDir, "releases");
  if (existsSync(stored)) {
    for (const f of readdirSync(stored)) {
      if (f.endsWith(".partial")) rmSync(join(stored, f), { recursive: true, force: true });
    }
  }
  if (!existsSync(threadsDir)) return;
  for (const folder of readdirSync(threadsDir).sort()) {
    const dir = join(threadsDir, folder);
    if (folder.startsWith(".") || !statSync(dir).isDirectory()) continue;
    if (!existsSync(join(dir, "agx.json"))) continue;
    try {
      const written: unknown = JSON.parse(readFileSync(join(dir, "agx.json"), "utf8"));
      const manifest = Manifest.parse(written);
      const files = readReleaseFolder(dir, manifest);
      if (manifest.icon && !files[manifest.icon]) throw new Error(`icon names "${manifest.icon}", which isn't in the release`);
      const hash = hashRelease(written, files);
      storeRelease(dataDir, files, hash);
      if (byHash(db, hash)) continue;
      db.transaction(() => admit(db, manifest, files, hash, log, opts))();
    } catch (error) {
      log("thread-refused", { folder, reason: (error as Error).message });
    }
  }
}

/**
 * Discovers, scans, trusts (`trusted_by = 'bundled'`), marks `installed` in `thread_registry`,
 * and installs every bundled thread into `sector_threads` for the given sector.
 */
export function autoInstallBundledThreads(
  db: Database,
  sectorId: number,
  threadsDir: string,
  dataDir: string,
  log: Log,
  opts?: { checkCompatibility?: (db: Database, manifest: Manifest) => string | null },
): Release[] {
  discoverReleases(db, threadsDir, dataDir, log, opts);
  const installed = installedReleases(db);
  const now = Date.now();
  const upsert = db.query(
    `INSERT INTO sector_threads (sector_id, name, installed_at, state) VALUES (?, ?, ?, 'installed')
     ON CONFLICT (sector_id, name) DO UPDATE SET state = 'installed', installed_at = excluded.installed_at`,
  );
  db.transaction(() => {
    for (const r of installed) {
      upsert.run(sectorId, r.name, now);
    }
  })();
  return installed;
}

/** A room pattern by its shape: each hole, whatever its name, is `{}`. */
export const shapeOf = (pattern: string) => pattern.replace(/\{[a-z_]+\}/g, "{}");

/** Two patterns name a room in common when, word for word, the words are equal or either is a hole. */
export function overlap(a: string, b: string): boolean {
  const [x, y] = [shapeOf(a).split("."), shapeOf(b).split(".")];
  return x.length === y.length && x.every((w, i) => w === y[i] || w === "{}" || y[i] === "{}");
}

/**
 * A room released once keeps its body's schema (rooms rule 12): a new shape is a new room name.
 */
export function changedRooms(db: Database, manifest: Manifest): string[] {
  const next = releasedRooms(manifest);
  const changed = new Set<string>();
  const differ = (a: unknown, b: unknown) => canonicalHash(a) !== canonicalHash(b);
  next.forEach(([room, body], i) => {
    for (const [other, theirs] of next.slice(i + 1)) {
      if (overlap(room, other) && differ(body, theirs)) changed.add(`${room} and ${other}`);
    }
  });
  for (const r of listReleases(db).filter((x) => x.name === manifest.name)) {
    for (const [old, body] of releasedRooms(r.manifest)) {
      const untyped = typeof body === "object" && body !== null && Object.keys(body).length === 0;
      if (untyped) continue;
      for (const [room, mine] of next) {
        if (overlap(room, old) && differ(mine, body)) {
          changed.add(room === old ? room : `${room} and ${old} (released ${r.version})`);
        }
      }
    }
  }
  return [...changed].sort();
}

/** Installs one release: holds it when it waits, installs it when it passes. */
export function admit(
  db: Database,
  manifest: Manifest,
  files: Files,
  hash: string,
  log: Log,
  opts?: { checkCompatibility?: (db: Database, manifest: Manifest) => string | null },
) {
  const changed = changedRooms(db, manifest);
  if (changed.length) {
    throw new Error(
      `a released room's shape never changes, so this release changes ${changed.join(", ")}: give the new shape a new room name, such as ${changed[0]!.split(" ")[0]}.v2 (rooms rule 12)`,
    );
  }
  const { id } = db
    .query(
      "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'found', ?) RETURNING id",
    )
    .get(hash, manifest.name, manifest.version, JSON.stringify(manifest), Date.now()) as { id: number };

  const report = scan(manifest, Object.fromEntries(Object.entries(files).map(([p, b]) => [p, text(b)])));
  move(db, releaseMachine, "thread_registry", id, "found", "scanned", { scan: JSON.stringify(report) });

  const current = installedRelease(db, manifest.name);
  const older = current !== null && Bun.semver.order(manifest.version, current.version) < 0;
  if (
    report.flags.length ||
    older ||
    everRevoked(db, manifest.name) ||
    (current && !asksForNothingNew(manifest, current.manifest))
  ) {
    if (!older) retireStaleScanned(db, manifest.name, hash, manifest.version);
    log("thread-waiting", { name: manifest.name, version: manifest.version, flags: report.flags });
    return;
  }

  const incompat = opts?.checkCompatibility?.(db, manifest);
  if (incompat) {
    retireStaleScanned(db, manifest.name, hash, manifest.version);
    log("thread-waiting", { name: manifest.name, version: manifest.version, reason: incompat });
    return;
  }

  move(db, releaseMachine, "thread_registry", id, "scanned", "trusted", { trusted_by: "bundled" });
  if (current) move(db, releaseMachine, "thread_registry", current.id, "installed", "superseded");
  move(db, releaseMachine, "thread_registry", id, "trusted", "installed");
  retireStaleScanned(db, manifest.name, hash, manifest.version);
  const moved = followInstalled(db, byHash(db, hash)!);
  log("thread-installed", { name: manifest.name, version: manifest.version, hash, ...(moved.length ? { orbs: moved } : {}) });
}

/**
 * An orb's thread follows its name's installed release (only moving to a newer release of the same network).
 */
export function followInstalled(db: Database, r: Release): number[] {
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'instances'").get()) return [];
  const network = r.manifest.network?.id;
  if (network) {
    const pinned = rows(
      z.object({ id: z.number(), orb_id: z.number() }),
      db
        .query(
          `SELECT i.id, o.id AS orb_id FROM instances i JOIN orbs o ON o.instance_id = i.id
           WHERE i.thread = ? AND i.state = 'attached' AND i.release_hash != ? AND o.state != 'archived' AND o.network = ?`,
        )
        .all(r.name, r.hash, network),
    );
    for (const i of pinned) db.query("UPDATE instances SET release_hash = ? WHERE id = ?").run(r.hash, i.id);
    return [...new Set(pinned.map((i) => i.orb_id))];
  }
  const dataPinned = rows(
    z.object({ id: z.number() }),
    db
      .query(
        `SELECT i.id FROM instances i JOIN sectors s ON s.id = i.sector_id
         LEFT JOIN orbs o ON o.instance_id = i.id
         WHERE i.thread = ? AND i.state = 'attached' AND i.release_hash != ? AND s.state = 'active' AND o.id IS NULL`,
      )
      .all(r.name, r.hash),
  );
  for (const i of dataPinned) db.query("UPDATE instances SET release_hash = ? WHERE id = ?").run(r.hash, i.id);
  return [];
}

/** What a release shows about itself and never runs: its README, CHANGELOG and icon. */
export type ReleaseDocs = { readme: string | null; changelog: string | null; icon: string | null };

const docsCache = new Map<string, ReleaseDocs>();
const ICON_MAX = 256 * 1024;

/** A release's README, CHANGELOG and icon (as a data URL), read from its stored, hash-checked files. */
export function releaseDocs(dataDir: string, hash: string): ReleaseDocs {
  const cached = docsCache.get(hash);
  if (cached) return cached;
  const { manifest, files } = loadRelease(dataDir, hash);
  const at = (name: string) => Object.keys(files).find((p) => p.toLowerCase() === name.toLowerCase());
  const md = (name: string) => {
    const p = at(name);
    return p ? text(files[p]!) : null;
  };
  const iconPath = manifest.icon && files[manifest.icon] ? manifest.icon : null;
  const iconBytes = iconPath ? files[iconPath]! : null;
  const icon =
    iconPath && iconBytes && iconBytes.byteLength <= ICON_MAX
      ? `data:${iconPath.endsWith(".svg") ? "image/svg+xml" : "image/png"};base64,${Buffer.from(iconBytes).toString("base64")}`
      : null;
  const docs = { readme: md("README.md"), changelog: md("CHANGELOG.md"), icon };
  docsCache.set(hash, docs);
  return docs;
}
