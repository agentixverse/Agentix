import type { Database } from "bun:sqlite";
import { cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { canonicalHash, sha256 } from "../infrastructure/canonical";
import { move } from "../lifecycle/machine";
import { releaseMachine, type ReleaseState } from "../lifecycle/machines";
import { Manifest, asksForNothingNew } from "./manifest";
import { scan, type ScanReport } from "./scan";

type Log = (event: string, detail?: Record<string, unknown>) => void;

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

type Row = Omit<Release, "manifest" | "scan"> & { manifest: string; scan: string | null };
const COLUMNS = "id, hash, name, version, manifest, scan, trusted_by, state";
const decode = (r: Row): Release => ({
  ...r,
  manifest: Manifest.parse(JSON.parse(r.manifest)),
  scan: r.scan ? (JSON.parse(r.scan) as ScanReport) : null,
});

export const listReleases = (db: Database) =>
  (db.query(`SELECT ${COLUMNS} FROM thread_registry ORDER BY name, id`).all() as Row[]).map(decode);

export function byHash(db: Database, hash: string): Release | null {
  const r = db.query(`SELECT ${COLUMNS} FROM thread_registry WHERE hash = ?`).get(hash) as Row | null;
  return r && decode(r);
}

export function installedRelease(db: Database, name: string): Release | null {
  const r = db.query(`SELECT ${COLUMNS} FROM thread_registry WHERE name = ? AND state = 'installed'`).get(name) as Row | null;
  return r && decode(r);
}

function readFolder(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const f of readdirSync(d).sort()) {
      if (f.startsWith(".")) continue;
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

/** The release's name: the manifest plus every byte of its code (RC6). */
function hashRelease(manifest: Manifest, files: Record<string, string>): string {
  const code = Object.fromEntries(Object.entries(files).map(([p, text]) => [p, sha256(text)]));
  return canonicalHash({ manifest, code });
}

const storedAt = (dataDir: string, hash: string) => join(dataDir, "releases", hash);

// A release's bytes live under its hash, so an orb pinned to an old release can still run it
// after the threads folder moves on. The rename means a crash can't leave half a release.
function storeRelease(dataDir: string, from: string, hash: string) {
  const to = storedAt(dataDir, hash);
  if (existsSync(to)) return;
  const temp = `${to}.partial`;
  rmSync(temp, { recursive: true, force: true });
  cpSync(from, temp, { recursive: true });
  renameSync(temp, to);
}

/** The files of a release, proved to be the bytes it was named for (16 F04). */
export function loadRelease(dataDir: string, hash: string): { manifest: Manifest; files: Record<string, string> } {
  const dir = storedAt(dataDir, hash);
  if (!existsSync(dir)) throw new Error(`release ${hash.slice(0, 12)} has no stored files`);
  const files = readFolder(dir);
  const manifest = Manifest.parse(JSON.parse(files["agx.json"] ?? "null"));
  if (hashRelease(manifest, files) !== hash) {
    throw new Error(`release ${hash.slice(0, 12)} doesn't match its hash; its files were changed`);
  }
  return { manifest, files };
}

// The threads folder is what Agentix ships, so it is trusted by shipping, unless the scan flags
// it or an update asks for more. Then it stays `scanned`, waiting for you, and the old release
// keeps running. Safe to run on every boot: a release already seen is left alone.
export function discoverReleases(db: Database, threadsDir: string, dataDir: string, log: Log) {
  if (!existsSync(threadsDir)) return;
  for (const folder of readdirSync(threadsDir).sort()) {
    const dir = join(threadsDir, folder);
    if (folder.startsWith(".") || !statSync(dir).isDirectory()) continue;
    if (!existsSync(join(dir, "agx.json"))) continue;
    try {
      const manifest = Manifest.parse(JSON.parse(readFileSync(join(dir, "agx.json"), "utf8")));
      const files = readFolder(dir);
      const hash = hashRelease(manifest, files);
      storeRelease(dataDir, dir, hash);
      if (byHash(db, hash)) continue;
      db.transaction(() => admit(db, manifest, files, hash, log))();
    } catch (error) {
      // One bad folder must not stop the host. It simply isn't available.
      log("thread-refused", { folder, reason: (error as Error).message });
    }
  }
}

function admit(
  db: Database,
  manifest: Manifest,
  files: Record<string, string>,
  hash: string,
  log: Log
) {
  const { id } = db
    .query(
      "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'found', ?) RETURNING id"
    )
    .get(hash, manifest.name, manifest.version, JSON.stringify(manifest), Date.now()) as { id: number };

  const report = scan(manifest, files);
  move(db, releaseMachine, "thread_registry", id, "found", "scanned", { scan: JSON.stringify(report) });

  const current = installedRelease(db, manifest.name);
  if (report.flags.length || (current && !asksForNothingNew(manifest, current.manifest))) {
    log("thread-waiting", { name: manifest.name, version: manifest.version, flags: report.flags });
    return;
  }
  move(db, releaseMachine, "thread_registry", id, "scanned", "trusted", { trusted_by: "bundled" });
  if (current) move(db, releaseMachine, "thread_registry", current.id, "installed", "superseded");
  move(db, releaseMachine, "thread_registry", id, "trusted", "installed");
  log("thread-installed", { name: manifest.name, version: manifest.version, hash });
}
