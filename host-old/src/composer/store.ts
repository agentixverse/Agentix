// A deployment's composer program (build plan 6.8b, Q3): the strategy file it was
// checked as, the surface it was checked against and that surface's hash, and its
// last commit. The binding calls these; it never reads the tables itself.
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row } from "@agentix/kernel";

const ProgramRow = z.object({
  file: z.string().nullable(),
  surface: z.string().nullable(),
  surface_hash: z.string().nullable(),
  save: z.string().nullable(),
});

export type DeploymentProgram = { file: string; surface: string; surface_hash: string; save: string | null };

/** A deployment's program, if it has a strategy file. Null on old rows and missing ones. */
export function deploymentProgram(db: Database, deploymentId: number): DeploymentProgram | null {
  const r = row(ProgramRow, db.query("SELECT file, surface, surface_hash, save FROM deployments WHERE id = ?").get(deploymentId));
  if (!r || r.file === null || r.surface === null || r.surface_hash === null) return null;
  return { file: r.file, surface: r.surface, surface_hash: r.surface_hash, save: r.save };
}

/** Keeps a deployment's last commit. */
export function writeSave(db: Database, deploymentId: number, save: string): void {
  db.query("UPDATE deployments SET save = ? WHERE id = ?").run(save, deploymentId);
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
const ByCommandRow = z.object({ id: z.number(), state: z.string(), command_hash: z.string(), file: z.string().nullable(), trade: z.string(), interval: z.string() });
export function deploymentByCommand(db: Database, commandId: string): z.infer<typeof ByCommandRow> | null {
  return row(ByCommandRow, db.query("SELECT id, state, command_hash, file, trade, interval FROM deployments WHERE command_id = ?").get(commandId));
}

/** Which sector an orb is in, if it exists (so a scout's deploy cannot reach another sector). */
const OrbSectorRow = z.object({ sector_id: z.number() });
export function orbSector(db: Database, orbId: number): number | null {
  const r = row(OrbSectorRow, db.query("SELECT sector_id FROM orbs WHERE id = ?").get(orbId));
  return r?.sector_id ?? null;
}
