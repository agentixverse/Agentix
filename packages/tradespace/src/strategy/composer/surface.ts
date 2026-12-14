import type { Database } from "bun:sqlite";
import { canonicalHash } from "@agentix/kernel";
import { listReleases, releasedRooms, type Manifest } from "../../ports";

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
    if (m.capabilities?.trade) {
      trading[m.name] = Object.fromEntries(
        Object.entries(m.capabilities.trade).map(([mode, s]) => [mode, { order_types: s.order_types, ...(s.brackets === undefined ? {} : { brackets: s.brackets }) }]),
      );
    }
  }
  const surface = JSON.stringify({ rooms, tools, trading });
  return { surface, surface_hash: canonicalHash(JSON.parse(surface)) };
}

export function installedSurface(db: Database): { surface: string; surface_hash: string } {
  return surfaceOf(listReleases(db).filter((x) => x.state === "installed").map((x) => x.manifest));
}

export function surfaceWith(db: Database, manifest: Manifest): { surface: string; surface_hash: string } {
  return surfaceOf([
    ...listReleases(db)
      .filter((x) => x.state === "installed" && x.name !== manifest.name)
      .map((x) => x.manifest),
    manifest,
  ]);
}
