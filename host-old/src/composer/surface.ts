// The installed surface (build plan 6.8b, Q4): what `check(file, surface)` reads, built
// from installed manifests. The running program never swaps it; a release that would break
// a stored file waits instead of installing.
import type { Database } from "bun:sqlite";
import { canonicalHash } from "@agentix/kernel";
import { releasedRooms, type Manifest } from "../threads/manifest";
import { listReleases } from "../threads/releases";

/** The surface a list of manifests declares, and its hash. */
export function surfaceOf(manifests: Manifest[]): { surface: string; surface_hash: string } {
  const rooms: Record<string, unknown> = {};
  const tools: Record<string, unknown> = {};
  const trading: Record<string, Record<string, unknown>> = {};
  for (const m of manifests) {
    const released = releasedRooms(m);
    for (const [pattern, body] of released) rooms[pattern] = { body };
    for (const [tool, t] of Object.entries(m.tools ?? {})) {
      tools[`${m.name}.${tool}`] = { input: t.input, output: t.output, pure: "pure" in t ? t.pure : undefined };
    }
    // Each thread speaks for itself: an orb's handle is its network thread, whose own modes these are.
    if (m.capabilities.trade) {
      trading[m.name] = Object.fromEntries(Object.entries(m.capabilities.trade).map(([mode, s]) => [mode, { order_types: s.order_types, ...(s.brackets === undefined ? {} : { brackets: s.brackets }) }]));
    }
  }
  const surface = JSON.stringify({ rooms, tools, trading });
  return { surface, surface_hash: canonicalHash(JSON.parse(surface)) };
}

/** The surface the installed releases declare, and its hash. */
export function installedSurface(db: Database): { surface: string; surface_hash: string } {
  return surfaceOf(listReleases(db).filter((x) => x.state === "installed").map((x) => x.manifest));
}

/** The surface with one more release applied, as if it had installed. */
export function surfaceWith(db: Database, manifest: Manifest): { surface: string; surface_hash: string } {
  return surfaceOf([
    ...listReleases(db)
      .filter((x) => x.state === "installed" && x.name !== manifest.name)
      .map((x) => x.manifest),
    manifest,
  ]);
}
