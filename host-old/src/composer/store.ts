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
