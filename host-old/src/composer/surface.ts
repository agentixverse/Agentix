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
  const networkHosts = new Map<string, string[]>();
  for (const m of manifests) {
    if (m.network?.id) {
      const list = networkHosts.get(m.network.id) ?? [];
      list.push(m.name);
      networkHosts.set(m.network.id, list);
    }
  }
  const addTrade = (target: string, trade: NonNullable<Manifest["capabilities"]["trade"]>) => {
    const existing = trading[target] ?? {};
    for (const [mode, s] of Object.entries(trade)) {
      if (!(mode in existing)) {
        existing[mode] = { order_types: s.order_types, ...(s.brackets === undefined ? {} : { brackets: s.brackets }) };
      }
    }
    trading[target] = existing;
  };
  for (const m of manifests) {
    const released = releasedRooms(m);
    for (const [pattern, body] of released) rooms[pattern] = { body };
    for (const [tool, t] of Object.entries(m.tools ?? {})) {
      tools[`${m.name}.${tool}`] = { input: t.input, output: t.output, pure: "pure" in t ? t.pure : undefined };
    }
    if (m.capabilities.trade) addTrade(m.name, m.capabilities.trade);
    // agentix: 2 orb capabilities (`uses.<k>: { orb: "<network>" }`) expose rooms, tools, and
    // trading modes declared by extensions whose `requires.network` targets that network.
    const reqNet = m.requires?.network?.split("@")[0];
    if (reqNet) {
      for (const hostName of networkHosts.get(reqNet) ?? []) {
        for (const [pattern, body] of released) {
          const projected = pattern.replace(new RegExp(`^(market|data|orders)\\.${m.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`), `$1.${hostName}.`);
          if (projected !== pattern && !(projected in rooms)) rooms[projected] = { body };
        }
        for (const [tool, t] of Object.entries(m.tools ?? {})) {
          const key = `${hostName}.${tool}`;
          if (!(key in tools)) tools[key] = { input: t.input, output: t.output, pure: "pure" in t ? t.pure : undefined };
        }
        if (m.capabilities.trade) addTrade(hostName, m.capabilities.trade);
      }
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
