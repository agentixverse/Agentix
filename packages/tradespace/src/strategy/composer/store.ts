import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, MISSION_OPEN, row, rows, sqlList } from "@agentix/kernel";

const ProgramRow = z.object({
  file: z.string().nullable(),
  surface: z.string().nullable(),
  surface_hash: z.string().nullable(),
  save: z.string().nullable(),
  fitted: z.string().nullable(),
});

export type DeploymentProgram = { file: string; surface: string; surface_hash: string; save: string | null };

function fittedValuesOf(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    return z.object({ values: z.record(z.string(), z.number()) }).parse(JSON.parse(raw)).values;
  } catch {
    return {};
  }
}

const InputsDoc = z.looseObject({
  inputs: z
    .record(
      z.string(),
      z.looseObject({
        by: z.string().optional(),
        default: z.unknown().optional(),
      }),
    )
    .optional(),
});

export function materializeOpen(file: string, values: Record<string, number>): string {
  try {
    const parsed = InputsDoc.safeParse(JSON.parse(file));
    if (!parsed.success || !parsed.data.inputs) return file;
    const inputs = { ...parsed.data.inputs };
    let changed = false;
    for (const [name, inp] of Object.entries(inputs)) {
      if (inp.by === "deploy" && values[name] !== undefined) {
        inputs[name] = { ...inp, by: "fixed", default: values[name] };
        changed = true;
      }
    }
    return changed ? JSON.stringify({ ...parsed.data, inputs }) : file;
  } catch {
    return file;
  }
}

export function deploymentProgram(db: Database, deploymentId: number, versionId?: number): DeploymentProgram | null {
  const r = row(ProgramRow, db.query("SELECT file, surface, surface_hash, save, fitted FROM deployments WHERE id = ?").get(deploymentId));
  if (!r || r.file === null || r.surface === null || r.surface_hash === null) return null;
  const dep = row(z.object({ version_id: z.number().nullable() }), db.query("SELECT version_id FROM deployments WHERE id = ?").get(deploymentId));
  if (versionId !== undefined && versionId !== dep?.version_id) {
    const v = row(z.object({ hash: z.string(), file: z.string().nullable() }), db.query("SELECT hash, file FROM template_versions WHERE id = ?").get(versionId));
    if (!v?.file) return null;
    return { file: materializeOpen(v.file, fittedValuesOf(r.fitted)), surface: r.surface, surface_hash: r.surface_hash, save: readVersionSaves(r.save, null).get(v.hash) ?? null };
  }
  const currentHash = dep?.version_id
    ? (row(z.object({ hash: z.string() }), db.query("SELECT hash FROM template_versions WHERE id = ?").get(dep.version_id))?.hash ?? fileHash(r.file))
    : fileHash(r.file);
  return { file: materializeOpen(r.file, fittedValuesOf(r.fitted)), surface: r.surface, surface_hash: r.surface_hash, save: readVersionSaves(r.save, currentHash).get(currentHash) ?? null };
}

export function writeSave(db: Database, deploymentId: number, save: string): void {
  db.query("UPDATE deployments SET save = ? WHERE id = ?").run(save, deploymentId);
}

export function fileHash(file: string): string {
  return canonicalHash(JSON.parse(file) as unknown);
}

export function readVersionSaves(raw: string | null, _currentHash: string | null): Map<string, string> {
  if (!raw || raw === "null") return new Map();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const entries = Object.entries(parsed as Record<string, unknown>);
      if (entries.length && entries.every(([, v]) => typeof v === "string")) {
        return new Map(entries as [string, string][]);
      }
    }
  } catch {
    // ignore
  }
  return new Map();
}

export function writeVersionSave(db: Database, deploymentId: number, versionHash: string, save: string, currentHash: string | null): void {
  const raw = row(z.object({ save: z.string().nullable() }), db.query("SELECT save FROM deployments WHERE id = ?").get(deploymentId))?.save ?? null;
  const saves = readVersionSaves(raw, currentHash);
  saves.set(versionHash, save);
  writeSave(db, deploymentId, JSON.stringify(Object.fromEntries(saves)));
}

export type DeploymentVersion = { versionId: number | null; hash: string; file: string; surface: string; save: string | null; current: boolean };
const VersionRow = z.object({ id: z.number(), file: z.string().nullable(), hash: z.string().nullable() });

export function deploymentVersions(db: Database, deploymentId: number): DeploymentVersion[] {
  const prog = deploymentProgram(db, deploymentId);
  if (!prog) return [];
  const rawSave = row(z.object({ save: z.string().nullable() }), db.query("SELECT save FROM deployments WHERE id = ?").get(deploymentId))?.save ?? null;
  const rawFitted = row(z.object({ fitted: z.string().nullable() }), db.query("SELECT fitted FROM deployments WHERE id = ?").get(deploymentId))?.fitted ?? null;
  const fittedValues = fittedValuesOf(rawFitted);
  const dep = row(z.object({ version_id: z.number().nullable() }), db.query("SELECT version_id FROM deployments WHERE id = ?").get(deploymentId));
  const rawFile = row(z.object({ file: z.string().nullable() }), db.query("SELECT file FROM deployments WHERE id = ?").get(deploymentId))?.file ?? prog.file;
  const currentHash = dep?.version_id
    ? (row(z.object({ hash: z.string() }), db.query("SELECT hash FROM template_versions WHERE id = ?").get(dep.version_id))?.hash ?? fileHash(rawFile))
    : fileHash(rawFile);
  const saves = readVersionSaves(rawSave, currentHash);
  const byId = new Map<number, DeploymentVersion | null>();
  const ids = new Set<number>();
  if (dep?.version_id != null) ids.add(dep.version_id);
  for (const m of rows(z.object({ version_id: z.number().nullable() }), db.query(`SELECT version_id FROM missions WHERE deployment_id = ? AND state IN ${sqlList(MISSION_OPEN)}`).all(deploymentId))) {
    if (m.version_id != null) ids.add(m.version_id);
  }
  for (const id of ids) {
    if (id === dep?.version_id) continue;
    const v = row(VersionRow, db.query("SELECT id, file, hash FROM template_versions WHERE id = ?").get(id));
    if (!v?.file) continue;
    const hash = v.hash ?? fileHash(v.file);
    byId.set(id, { versionId: id, hash, file: materializeOpen(v.file, fittedValues), surface: prog.surface, save: saves.get(hash) ?? null, current: id === dep?.version_id });
  }
  const list = [...byId.values()].filter((v): v is DeploymentVersion => v !== null);
  if (!list.some((v) => v.current)) {
    list.push({ versionId: dep?.version_id ?? null, hash: currentHash, file: prog.file, surface: prog.surface, save: saves.get(currentHash) ?? null, current: true });
  }
  return list.sort((a, b) => Number(a.current) - Number(b.current) || (a.versionId ?? 0) - (b.versionId ?? 0));
}

export function storeProgram(db: Database, deploymentId: number, file: string, surface: string, surfaceHash: string): void {
  db.query("UPDATE deployments SET file = ?, surface = ?, surface_hash = ? WHERE id = ?").run(file, surface, surfaceHash, deploymentId);
}

export function versionTemplate(db: Database, versionId: number): number | null {
  return row(z.object({ template_id: z.number() }), db.query("SELECT template_id FROM template_versions WHERE id = ?").get(versionId))?.template_id ?? null;
}

export function readExplore(db: Database, deploymentId: number): unknown {
  const r = row(z.object({ explore: z.string().nullable() }), db.query("SELECT explore FROM deployments WHERE id = ?").get(deploymentId));
  if (!r?.explore) return null;
  try {
    return JSON.parse(r.explore) as unknown;
  } catch {
    return null;
  }
}

export function effectiveExplore(db: Database, deploymentId: number): unknown {
  const own = readExplore(db, deploymentId);
  if (own !== null) return own;
  const program = deploymentProgram(db, deploymentId);
  if (!program) return null;
  return (JSON.parse(program.file) as { explore?: unknown }).explore ?? null;
}

export function versionFileFor(db: Database, deploymentId: number | null, versionId: number): string | null {
  const dep =
    deploymentId === null
      ? null
      : row(z.object({ version_id: z.number().nullable(), file: z.string().nullable() }), db.query("SELECT version_id, file FROM deployments WHERE id = ?").get(deploymentId));
  if (dep && dep.version_id === versionId && dep.file) return dep.file;
  return row(z.object({ file: z.string().nullable() }), db.query("SELECT file FROM template_versions WHERE id = ?").get(versionId))?.file ?? null;
}
