// A deployment's composer program (build plan 6.8b, Q3): the strategy file it was
// checked as, the surface it was checked against and that surface's hash, and its
// last commit. The binding calls these; it never reads the tables itself.
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, row, rows, sqlList } from "@agentix/kernel";
import { MISSION_OPEN } from "../lifecycle/machines";

const ProgramRow = z.object({
  file: z.string().nullable(),
  surface: z.string().nullable(),
  surface_hash: z.string().nullable(),
  save: z.string().nullable(),
  fitted: z.string().nullable(),
});

export type DeploymentProgram = { file: string; surface: string; surface_hash: string; save: string | null };

/** A deployment's fitted named values: the link open values were settled to, validated at deploy. */
function fittedValuesOf(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    return z.object({ values: z.record(z.string(), z.number()) }).parse(JSON.parse(raw)).values;
  } catch {
    return {};
  }
}

/** The values a converted strategy's snap modifier reads (convert.ts): the instrument's tick, and its decimal places.
 * Names of the conversion's own, so a strategy's own value called `tick` is never fitted over. */
export const TICK = "instrument_tick";
export const TICK_PLACES = "instrument_tick_places";
/** The finest tick a snap can land on exactly: a double holds about 15 significant digits. */
const MOST_PLACES = 12;

/** The tick and its decimal places, from the instrument's own `tick_size` text (manager ruling 2026-11-23, (B)). A tick
 * finer than 12 places is refused: no double puts a price on it exactly, so the door would refuse the stop. */
export function tickValues(tickSize: string): Record<string, number> {
  const fraction = tickSize.includes(".") ? tickSize.split(".")[1]!.replace(/0+$/, "") : "";
  if (fraction.length > MOST_PLACES) throw new Error(`the tick ${tickSize} has ${fraction.length} decimal places; a stop can be put on a tick of at most ${MOST_PLACES}`);
  return { [TICK]: Number(tickSize), [TICK_PLACES]: fraction.length };
}

/** Whether a strategy file is a conversion that reads the instrument's tick, so whoever runs it fits the tick first. */
export function readsTick(file: string): boolean {
  return connectionsOf(file)?.[TICK] !== undefined;
}

/** Whether the file's tick is still to be fitted: unfitted, its stop could never be sent. */
export function tickUnfitted(file: string): boolean {
  return connectionsOf(file)?.[TICK]?.set_by === "open";
}

const Connections = z.object({ connections: z.record(z.string(), z.record(z.string(), z.unknown())) });

function connectionsOf(file: string): Record<string, { set_by?: unknown }> | undefined {
  try {
    const read = Connections.safeParse(JSON.parse(file));
    return read.success ? read.data.connections : undefined;
  } catch {
    return undefined;
  }
}

/** The file with its tick fitted from this instrument, whatever it was fitted with before (a test of a deployment). */
export function fitTickInFile(file: string, tickSize: string): string {
  const parsed = Connections.passthrough().parse(JSON.parse(file));
  for (const [name, is] of Object.entries(tickValues(tickSize))) {
    const conn = parsed.connections[name];
    if (conn) parsed.connections[name] = { value: conn.value, set_by: "written", is };
  }
  return JSON.stringify(parsed);
}

/** The deployment's fitted tick, refreshed from its instrument each time its program starts. */
export function fitTick(db: Database, deploymentId: number, tickSize: string): void {
  const r = row(z.object({ fitted: z.string().nullable() }), db.query("SELECT fitted FROM deployments WHERE id = ?").get(deploymentId));
  const fitted = r?.fitted ? z.object({ values: z.record(z.string(), z.number()).optional() }).passthrough().parse(JSON.parse(r.fitted)) : { values: {}, warm_up: 0, reads: [] };
  const next = { ...fitted, values: { ...(fitted.values ?? {}), ...tickValues(tickSize) } };
  db.query("UPDATE deployments SET fitted = ? WHERE id = ?").run(JSON.stringify(next), deploymentId);
}

/** Turns fitted open values into written connections: the runnable file the composer loads. */
export function materializeOpen(file: string, values: Record<string, number>): string {
  try {
    const parsed = JSON.parse(file) as { connections?: Record<string, Record<string, unknown>> } & Record<string, unknown>;
    const conns = parsed.connections;
    if (!conns) return file;
    let changed = false;
    for (const [name, conn] of Object.entries(conns)) {
      if (conn.set_by === "open" && values[name] !== undefined) {
        conns[name] = { ...conn, set_by: "written", is: values[name] };
        changed = true;
      }
    }
    return changed ? JSON.stringify(parsed) : file;
  } catch {
    return file;
  }
}

/** A deployment's program, if it has a strategy file. Null on old rows and missing ones. The save is the
 * current version's: the column holds every version's save (F1), so readers keep seeing the flat shape.
 * Fitted open values are materialized into the file here, at load; the template version's identity is untouched. */
export function deploymentProgram(db: Database, deploymentId: number, versionId?: number): DeploymentProgram | null {
  const r = row(ProgramRow, db.query("SELECT file, surface, surface_hash, save, fitted FROM deployments WHERE id = ?").get(deploymentId));
  if (!r || r.file === null || r.surface === null || r.surface_hash === null) return null;
  const dep = row(z.object({ version_id: z.number().nullable() }), db.query("SELECT version_id FROM deployments WHERE id = ?").get(deploymentId));
  // An earlier version it ran (a comparison of a window before an upgrade, 8.2b): that version's own file,
  // which the upgrade copied in (commands.ts approve), and that version's save. Null once its file is gone.
  if (versionId !== undefined && versionId !== dep?.version_id) {
    const v = row(z.object({ hash: z.string(), file: z.string().nullable() }), db.query("SELECT hash, file FROM template_versions WHERE id = ?").get(versionId));
    if (!v?.file) return null;
    return { file: materializeOpen(v.file, fittedValuesOf(r.fitted)), surface: r.surface, surface_hash: r.surface_hash, save: readVersionSaves(r.save, null).get(v.hash) ?? null };
  }
  const currentHash = dep?.version_id ? row(z.object({ hash: z.string() }), db.query("SELECT hash FROM template_versions WHERE id = ?").get(dep.version_id))?.hash ?? fileHash(r.file) : fileHash(r.file);
  return { file: materializeOpen(r.file, fittedValuesOf(r.fitted)), surface: r.surface, surface_hash: r.surface_hash, save: readVersionSaves(r.save, currentHash).get(currentHash) ?? null };
}

/** Keeps a deployment's last commit. */
export function writeSave(db: Database, deploymentId: number, save: string): void {
  db.query("UPDATE deployments SET save = ? WHERE id = ?").run(save, deploymentId);
}

/** A strategy file's hash: the same canonical hash the template version stores (strategy-file rule 2). */
export function fileHash(file: string): string {
  return canonicalHash(JSON.parse(file) as unknown);
}

/**
 * `deployments.save` holds every loaded version's last commit, keyed by version hash (F1). A legacy flat save
 * (`{ version, missions, ... }`) reads as the current version's save, so an old deployment upgrades on read.
 */
export function readVersionSaves(raw: string | null, currentHash: string | null): Map<string, string> {
  if (!raw || raw === "null") return new Map();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      if ("missions" in obj || "version" in obj) {
        return currentHash ? new Map([[currentHash, raw]]) : new Map();
      }
      const entries = Object.entries(obj);
      if (entries.length && entries.every(([, v]) => typeof v === "string")) {
        return new Map(entries as [string, string][]);
      }
      return currentHash ? new Map([[currentHash, raw]]) : new Map();
    }
  } catch { /* fall through: an unreadable save starts empty */ }
  return new Map();
}

/** Keeps one version's last commit beside the other versions' (F1). */
export function writeVersionSave(db: Database, deploymentId: number, versionHash: string, save: string, currentHash: string | null): void {
  const raw = row(z.object({ save: z.string().nullable() }), db.query("SELECT save FROM deployments WHERE id = ?").get(deploymentId))?.save ?? null;
  const saves = readVersionSaves(raw, currentHash);
  saves.set(versionHash, save);
  writeSave(db, deploymentId, JSON.stringify(Object.fromEntries(saves)));
}

export type DeploymentVersion = { versionId: number | null; hash: string; file: string; surface: string; save: string | null; current: boolean };

const VersionRow = z.object({ id: z.number(), file: z.string().nullable(), hash: z.string().nullable() });

/**
 * Every active version of a deployment (F1): the current file plus each open mission's version, from the
 * immutable `template_versions` rows (`versions_are_fixed`). Oldest first, so the last entry is `current`
 * and loading in order ends on it. The stored surface is today's; each version was checked against it
 * when it deployed, and an empty surface skips store-type checks anyway (overview rule 18).
 */
export function deploymentVersions(db: Database, deploymentId: number): DeploymentVersion[] {
  const prog = deploymentProgram(db, deploymentId);
  if (!prog) return [];
  // The raw column holds every version's save; deploymentProgram's save is the current version's only.
  const rawSave = row(z.object({ save: z.string().nullable() }), db.query("SELECT save FROM deployments WHERE id = ?").get(deploymentId))?.save ?? null;
  const rawFitted = row(z.object({ fitted: z.string().nullable() }), db.query("SELECT fitted FROM deployments WHERE id = ?").get(deploymentId))?.fitted ?? null;
  const fittedValues = fittedValuesOf(rawFitted);
  const dep = row(z.object({ version_id: z.number().nullable() }), db.query("SELECT version_id FROM deployments WHERE id = ?").get(deploymentId));
  // Fallback hash is of the stored (unmaterialized) file; the version hash itself is the identity.
  const rawFile = row(z.object({ file: z.string().nullable() }), db.query("SELECT file FROM deployments WHERE id = ?").get(deploymentId))?.file ?? prog.file;
  const currentHash = dep?.version_id ? row(z.object({ hash: z.string() }), db.query("SELECT hash FROM template_versions WHERE id = ?").get(dep.version_id))?.hash ?? fileHash(rawFile) : fileHash(rawFile);
  const saves = readVersionSaves(rawSave, currentHash);
  const byId = new Map<number, DeploymentVersion | null>();
  const ids = new Set<number>();
  if (dep?.version_id != null) ids.add(dep.version_id);
  for (const m of rows(z.object({ version_id: z.number().nullable() }), db.query(`SELECT version_id FROM missions WHERE deployment_id = ? AND state IN ${sqlList(MISSION_OPEN)}`).all(deploymentId))) {
    if (m.version_id != null) ids.add(m.version_id);
  }
  for (const id of ids) {
    // The current version runs the deployment's own file (deployments.file, which an upgrade copies in), never its
    // template version's: a deployment may bring its own file under a version (10.1e, now that every version is a file).
    if (id === dep?.version_id) continue;
    const v = row(VersionRow, db.query("SELECT id, file, hash FROM template_versions WHERE id = ?").get(id));
    if (!v?.file) continue;
    const hash = v.hash ?? fileHash(v.file);
    byId.set(id, { versionId: id, hash, file: materializeOpen(v.file, fittedValues), surface: prog.surface, save: saves.get(hash) ?? null, current: id === dep?.version_id });
  }
  const list = [...byId.values()].filter((v): v is DeploymentVersion => v !== null);
  if (!list.some((v) => v.current)) {
    // The current version: the deployment's own file.
    list.push({ versionId: dep?.version_id ?? null, hash: currentHash, file: prog.file, surface: prog.surface, save: saves.get(currentHash) ?? null, current: true });
  }
  return list.sort((a, b) => Number(a.current) - Number(b.current) || (a.versionId ?? 0) - (b.versionId ?? 0));
}

/** Stores a converted strategy file and its checked surface on an existing deployment. */
export function storeProgram(db: Database, deploymentId: number, file: string, surface: string, surfaceHash: string): void {
  db.query("UPDATE deployments SET file = ?, surface = ?, surface_hash = ? WHERE id = ?").run(file, surface, surfaceHash, deploymentId);
}

/** Which template a version belongs to, if it exists (build plan 7.1: `agentix.deploy` saves a file under one). */
const VersionTemplateRow = z.object({ template_id: z.number() });
export function versionTemplate(db: Database, versionId: number): number | null {
  const r = row(VersionTemplateRow, db.query("SELECT template_id FROM template_versions WHERE id = ?").get(versionId));
  return r?.template_id ?? null;
}

/** A deployment's own `explore`, if it states one (build plan 7.1, deployments.mdx Fields: it overrides the file's). JSON, `"once"` or `{"every": "1s"}`. */
const ExploreRow = z.object({ explore: z.string().nullable() });
export function readExplore(db: Database, deploymentId: number): unknown {
  const r = row(ExploreRow, db.query("SELECT explore FROM deployments WHERE id = ?").get(deploymentId));
  if (!r?.explore) return null;
  try { return JSON.parse(r.explore) as unknown; } catch { return null; }
}

/** The `explore` that governs a deployment: its own if it states one, else its strategy file's. */
export function effectiveExplore(db: Database, deploymentId: number): unknown {
  const own = readExplore(db, deploymentId);
  if (own !== null) return own;
  const program = deploymentProgram(db, deploymentId);
  if (!program) return null;
  return (JSON.parse(program.file) as { explore?: unknown }).explore ?? null;
}

/** A deployment made by `command_id`, if it exists: for answering a replayed command as it was answered before (7.1 review: deploy must not save a second version for one command). */
const ByCommandRow = z.object({ id: z.number(), state: z.string(), command_hash: z.string(), file: z.string().nullable(), trade: z.string().nullable(), interval: z.string().nullable() });
export function deploymentByCommand(db: Database, commandId: string): z.infer<typeof ByCommandRow> | null {
  return row(ByCommandRow, db.query("SELECT id, state, command_hash, file, trade, interval FROM deployments WHERE command_id = ?").get(commandId));
}

/** Which sector an orb is in, if it exists (so a scout's deploy cannot reach another sector). */
const OrbSectorRow = z.object({ sector_id: z.number() });
export function orbSector(db: Database, orbId: number): number | null {
  const r = row(OrbSectorRow, db.query("SELECT sector_id FROM orbs WHERE id = ?").get(orbId));
  return r?.sector_id ?? null;
}

/**
 * The file a mission's version runs as, for its deployment: the deployment's own file when it is the deployment's
 * current version (a deployment may bring its own file under a version, 10.1e), else that version's file. Null when
 * neither has one.
 */
export function versionFileFor(db: Database, deploymentId: number | null, versionId: number): string | null {
  const dep = deploymentId === null ? null : row(z.object({ version_id: z.number().nullable(), file: z.string().nullable() }), db.query("SELECT version_id, file FROM deployments WHERE id = ?").get(deploymentId));
  if (dep && dep.version_id === versionId && dep.file) return dep.file;
  return row(z.object({ file: z.string().nullable() }), db.query("SELECT file FROM template_versions WHERE id = ?").get(versionId))?.file ?? null;
}
