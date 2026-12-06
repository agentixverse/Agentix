import type { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { canonicalHash, move, rows, sha256, sqlList } from "@agentix/kernel";
import { Refusal } from "../tradespace/errors";
import { checkReleaseUi } from "./ui";
import { RELEASE_REVOKED, releaseMachine, type ReleaseState } from "../lifecycle/machines";
import { Manifest, asksForNothingNew, parseStored, releasedRooms, signContractSummary } from "./manifest";
export { signContractSummary };
import { scan, type ScanReport } from "./scan";
import { z } from "zod";
import { CheckAnswer, composerCheck } from "../composer/wasm";
import { surfaceWith } from "../composer/surface";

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

type MetaRow = Omit<Release, "manifest" | "scan"> & { scan: string | null };
const META_COLUMNS = "id, hash, name, version, scan, trusted_by, state";
// A release's hash is its content hash, so its manifest never changes. Caching avoids re-parsing and
// re-validating large manifests (e.g. indicators' 277 KB agx.json) on every room/tool lookup. The stored
// text is compared too, so a row whose hash isn't its content (a hand-made one) never reads another's manifest.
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

export const listReleases = (db: Database) =>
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
 * `logic/**`, and optional `ui/**`. Ignores `src/`, `package.json`, `bun.lock`,
 * `tsconfig.json`, `node_modules/`, and any other dev/build files.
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

/** The release's name: the manifest plus every byte, as bytes, so an image counts too (RC6). */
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

/** You decide. The scan informs that; it doesn't replace it. */
export function trustRelease(db: Database, hash: string): Release {
  return db.transaction(() => {
    const r = requireScanned(db, hash);
    const current = installedRelease(db, r.name);
    if (current && Bun.semver.order(r.version, current.version) < 0) {
      throw new Refusal(409, `${r.name} ${current.version} is installed, and a pin only moves forward (16 F05)`);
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

/** You took your trust from this name once, so its next version asks you. */
const everRevoked = (db: Database, name: string) => !!db.query(`SELECT 1 FROM thread_registry WHERE name = ? AND state IN ${sqlList(RELEASE_REVOKED)} LIMIT 1`).get(name);

const storedAt = (dataDir: string, hash: string) => join(dataDir, "releases", hash);

// A release's bytes live under its hash, so an orb pinned to an old release can still run it
// after the threads folder moves on. The rename means a crash can't leave half a release.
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

/** Stores files under their hash, with no registry row. A block's code runs this way. */
export function storeFiles(dataDir: string, manifest: Manifest, files: Files): string {
  const hash = hashRelease(manifest, files);
  const to = storedAt(dataDir, hash);
  if (existsSync(to)) return hash;
  const temp = `${to}.partial`;
  rmSync(temp, { recursive: true, force: true });
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(temp, path)), { recursive: true });
    writeFileSync(join(temp, path), bytes);
  }
  renameSync(temp, to);
  return hash;
}

/** The files of a release, proved to be the bytes it was named for (16 F04). */
export function loadRelease(dataDir: string, hash: string): { manifest: Manifest; files: Files } {
  const dir = storedAt(dataDir, hash);
  if (!existsSync(dir)) throw new Error(`release ${hash.slice(0, 12)} has no stored files`);
  const files = readFolder(dir);
  const stored: unknown = JSON.parse(text(files["agx.json"] ?? new Uint8Array()));
  const manifest = parseStored(stored);
  // Named by what was written, so a release from before a change to the shape keeps its name.
  if (hashRelease(stored, files) !== hash) {
    throw new Error(`release ${hash.slice(0, 12)} doesn't match its hash; its files were changed`);
  }
  return { manifest, files };
}

// The threads folder is what Agentix ships, so it is trusted by shipping, unless the scan flags
// it or an update asks for more. Then it stays `scanned`, waiting for you, and the old release
// keeps running. Safe to run on every boot: a release already seen is left alone.
export function discoverReleases(db: Database, threadsDir: string, dataDir: string, log: Log) {
  const stored = join(dataDir, "releases");
  if (existsSync(stored)) {
    for (const f of readdirSync(stored)) if (f.endsWith(".partial")) rmSync(join(stored, f), { recursive: true, force: true });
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
      checkReleaseUi(manifest, files);
      if (manifest.icon && !files[manifest.icon]) throw new Error(`icon names "${manifest.icon}", which isn't in the release`);
      const hash = hashRelease(written, files);
      storeRelease(dataDir, files, hash);
      if (byHash(db, hash)) continue;
      db.transaction(() => admit(db, manifest, files, hash, log))();
    } catch (error) {
      // One bad folder must not stop the host. It simply isn't available.
      log("thread-refused", { folder, reason: (error as Error).message });
    }
  }
}

/** A room pattern by its shape: each hole, whatever its name, is `{}`, so `{assets}` and `{asset}` are one room. */
export const shapeOf = (pattern: string) => pattern.replace(/\{[a-z_]+\}/g, "{}");

/** Two patterns name a room in common when, word for word, the words are equal or either is a hole. */
export function overlap(a: string, b: string): boolean {
  const [x, y] = [shapeOf(a).split("."), shapeOf(b).split(".")];
  return x.length === y.length && x.every((w, i) => w === y[i] || w === "{}" || y[i] === "{}");
}

/**
 * A room released once keeps its body's schema (rooms rule 12): a new shape is a new room name, such as
 * `….v2`. Rooms are compared by shape, not text, and two patterns that can name one room are the same
 * room: each of this release's patterns against its others and against every stored release of this
 * thread, whatever its state. Each refusal names both patterns.
 */
export function changedRooms(db: Database, manifest: Manifest): string[] {
  // A release's rooms: those its capabilities imply, with the spec's bodies, and its own rooms and topics
  // (the master's review 2: rule 12 covers implied rooms too).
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
      // A new release can't declare an empty schema (manifest.ts, `broken`), so a stored `{}` is only ever
      // parseStored's default for a topic stored before 6.3b with no schema: it released no shape to keep,
      // and its first schema is free.
      const untyped = typeof body === "object" && body !== null && Object.keys(body).length === 0;
      if (untyped) continue;
      for (const [room, mine] of next) {
        if (overlap(room, old) && differ(mine, body)) changed.add(room === old ? room : `${room} and ${old} (released ${r.version})`);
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
  log: Log
) {
  const changed = changedRooms(db, manifest);
  if (changed.length) {
    throw new Error(`a released room's shape never changes, so this release changes ${changed.join(", ")}: give the new shape a new room name, such as ${changed[0]!.split(" ")[0]}.v2 (rooms rule 12)`);
  }
  const { id } = db
    .query(
      "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'found', ?) RETURNING id"
    )
    .get(hash, manifest.name, manifest.version, JSON.stringify(manifest), Date.now()) as { id: number };

  const report = scan(manifest, Object.fromEntries(Object.entries(files).map(([p, b]) => [p, text(b)])));
  move(db, releaseMachine, "thread_registry", id, "found", "scanned", { scan: JSON.stringify(report) });

  const current = installedRelease(db, manifest.name);
  const older = current !== null && Bun.semver.order(manifest.version, current.version) < 0;
  if (report.flags.length || older || everRevoked(db, manifest.name) || (current && !asksForNothingNew(manifest, current.manifest))) {
    if (!older) retireStaleScanned(db, manifest.name, hash, manifest.version);
    log("thread-waiting", { name: manifest.name, version: manifest.version, flags: report.flags });
    return;
  }

  // A release that would break a stored strategy file waits: the deployment keeps running
  // on the surface it was checked against (build plan 6.8b, Q4).
  const stored = rows(z.object({ id: z.number(), file: z.string() }), db.query("SELECT id, file FROM deployments WHERE file IS NOT NULL AND state != 'stopped'").all());
  if (stored.length) {
    const next = surfaceWith(db, manifest);
    for (const d of stored) {
      const answer = CheckAnswer.parse(composerCheck(d.file, next.surface));
      if (answer.passed !== true) {
        retireStaleScanned(db, manifest.name, hash, manifest.version);
        log("thread-waiting", {
          name: manifest.name,
          version: manifest.version,
          reason: `deployment ${d.id}'s strategy file no longer checks: ${answer.refusals?.[0]?.reason ?? "refused"}`,
        });
        return;
      }
    }
  }
  move(db, releaseMachine, "thread_registry", id, "scanned", "trusted", { trusted_by: "bundled" });
  if (current) move(db, releaseMachine, "thread_registry", current.id, "installed", "superseded");
  move(db, releaseMachine, "thread_registry", id, "trusted", "installed");
  retireStaleScanned(db, manifest.name, hash, manifest.version);
  const moved = followInstalled(db, byHash(db, hash)!);
  log("thread-installed", { name: manifest.name, version: manifest.version, hash, ...(moved.length ? { orbs: moved } : {}) });
}

/**
 * An orb's thread follows its name's installed release (state machine, Attachment: the pin only moves to a newer
 * release, and never to one that changes the network). Each attachment of this name on an orb still open moves to it,
 * unless the release would make a different network than the one the orb was made on. Answers the orbs that moved,
 * so their sandboxes can start again on the new code.
 */
export function followInstalled(db: Database, r: Release): number[] {
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'instances'").get()) return [];
  const network = r.manifest.network?.id;
  if (network) {
    const pinned = rows(
      z.object({ id: z.number(), orb_id: z.number() }),
      db.query(
        `SELECT i.id, o.id AS orb_id FROM instances i JOIN orbs o ON o.instance_id = i.id
         WHERE i.thread = ? AND i.state = 'attached' AND i.release_hash != ? AND o.state != 'archived' AND o.network = ?`
      ).all(r.name, r.hash, network)
    );
    for (const i of pinned) db.query("UPDATE instances SET release_hash = ? WHERE id = ?").run(r.hash, i.id);
    return [...new Set(pinned.map((i) => i.orb_id))];
  }
  const dataPinned = rows(
    z.object({ id: z.number() }),
    db.query(
      `SELECT i.id FROM instances i JOIN sectors s ON s.id = i.sector_id
       LEFT JOIN orbs o ON o.instance_id = i.id
       WHERE i.thread = ? AND i.state = 'attached' AND i.release_hash != ? AND s.state = 'active' AND o.id IS NULL`
    ).all(r.name, r.hash)
  );
  for (const i of dataPinned) db.query("UPDATE instances SET release_hash = ? WHERE id = ?").run(r.hash, i.id);
  return [];
}

/** What a release shows about itself and never runs (release.mdx, "Fields"): its README, CHANGELOG and icon. */
export type ReleaseDocs = { readme: string | null; changelog: string | null; icon: string | null };

// A release's files never change under its hash, so what it shows is read once.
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
