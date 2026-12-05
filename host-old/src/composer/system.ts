import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row, rows } from "@agentix/kernel";

/**
 * What the host tells a strategy about its run, read as `sys.*` (docs/reference/composer/system.mdx). The composer adds
 * `sys.now`, `sys.test` and `sys.mission` itself; these are the host's: the mode, the deployment, its sector, the
 * version's hash, and each orb handle's orb.
 */
export type SystemContext = {
  mode: "test" | "paper" | "live";
  deployment: number | null;
  sector: number | null;
  version: string | null;
  orbs: Record<string, { id: number; name: string; network: string }>;
};

/** A deployment's system context: its sector's mode, its lanes' orbs. */
export function deploymentSystem(db: Database, deploymentId: number, versionHash: string | null): SystemContext {
  const dep = row(
    z.object({ sector_id: z.number(), mode: z.string().nullable() }),
    db.query("SELECT d.sector_id, s.mode FROM deployments d JOIN sectors s ON s.id = d.sector_id WHERE d.id = ?").get(deploymentId),
  );
  const lanes = rows(
    z.object({ connection: z.string(), id: z.number(), name: z.string(), network: z.string() }),
    db
      .query("SELECT b.handle AS connection, o.id, o.name, o.network FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id WHERE b.deployment_id = ? AND b.stopped_at IS NULL ORDER BY b.handle")
      .all(deploymentId),
  );
  return {
    mode: dep?.mode === "live" ? "live" : "paper",
    deployment: deploymentId,
    sector: dep?.sector_id ?? null,
    version: versionHash,
    orbs: Object.fromEntries(lanes.map((l) => [l.connection, { id: l.id, name: l.name, network: l.network }])),
  };
}

/** A test's system context: mode `test`, and any orb ids explicitly supplied. */
export function testSystem(db: Database, c: { sector: number | null; deployment: number | null; version: string | null; orbIds: Record<string, number> }): SystemContext {
  const orbs: SystemContext["orbs"] = {};
  for (const [handle, id] of Object.entries(c.orbIds)) {
    const o = row(z.object({ id: z.number(), name: z.string(), network: z.string() }), db.query("SELECT id, name, network FROM orbs WHERE id = ?").get(id));
    if (o) orbs[handle] = o;
  }
  return { mode: "test", deployment: c.deployment, sector: c.sector, version: c.version, orbs };
}
