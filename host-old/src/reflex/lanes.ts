import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row, rows } from "@agentix/kernel";
import type { OrderType } from "../modes";
import { Refused, requireDeclared } from "../trading/door";
import { Refusal } from "../tradespace/errors";
import { byHash, installedReleases } from "../threads/releases";

export const LaneRow = z.object({
  deployment_id: z.number(),
  connection: z.string(),
  orb_id: z.number(),
  stopped_at: z.number().nullable(),
});
export type Lane = z.infer<typeof LaneRow>;

export const lanesOf = (db: Database, deploymentId: number): Lane[] =>
  rows(LaneRow, db.query("SELECT deployment_id, connection, orb_id, stopped_at FROM deployment_lanes WHERE deployment_id = ? ORDER BY connection").all(deploymentId));

export const activeLanesOf = (db: Database, deploymentId: number): Lane[] =>
  rows(LaneRow, db.query("SELECT deployment_id, connection, orb_id, stopped_at FROM deployment_lanes WHERE deployment_id = ? AND stopped_at IS NULL ORDER BY connection").all(deploymentId));

export const laneMap = (db: Database, deploymentId: number): Record<string, number> =>
  Object.fromEntries(lanesOf(db, deploymentId).map((l) => [l.connection, l.orb_id]));


export type TradeConn = { trade: string; mode: string; assets?: unknown };
const TradeConnShape = z.looseObject({ trade: z.string(), mode: z.string().default("spot"), assets: z.unknown().optional() });

/** Every `trade` connection declared in a strategy file. */
export function tradeConnectionsOf(file: string): Record<string, TradeConn> {
  if (!file) return {}; // no file, no trade connections
  let raw: unknown;
  try {
    raw = JSON.parse(file);
  } catch (error) {
    throw new Refusal(400, `the strategy file is not json: ${(error as Error).message}`);
  }
  const parsed = z.looseObject({ connections: z.record(z.string(), z.unknown()).optional() }).safeParse(raw);
  if (!parsed.success || !parsed.data.connections) return {};
  const out: Record<string, TradeConn> = {};
  for (const [name, raw] of Object.entries(parsed.data.connections)) {
    const conn = TradeConnShape.safeParse(raw);
    if (conn.success) out[name] = conn.data;
  }
  return out;
}

export type OrderReq = { types: Set<OrderType>; brackets: boolean };

/** Every order `type` (and whether brackets are attached) used by `order` blocks per `via` connection. */
export function orderRequirementsOf(file: string): Map<string, OrderReq> {
  const out = new Map<string, OrderReq>();
  const doc = JSON.parse(file) as { tree?: unknown };
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const n = node as { type?: unknown; via?: unknown; fields?: Record<string, unknown>; children?: unknown[] };
    if (n.type === "order" && typeof n.via === "string") {
      let req = out.get(n.via);
      if (!req) {
        req = { types: new Set(), brackets: false };
        out.set(n.via, req);
      }
      const f = n.fields;
      if (f && typeof f === "object") {
        if (typeof f.type === "string") {
          const effectiveType = f.type === "close" ? "market" : f.type;
          req.types.add(effectiveType as OrderType);
        }
        if (f.type !== "oco" && (f.stop_loss !== undefined || f.take_profit !== undefined)) req.brackets = true;
      }
    }
    if (Array.isArray(n.children)) {
      for (const child of n.children) walk(child);
    }
  };
  walk(doc.tree);
  return out;
}

/** Whether `orbId` in `sectorId` meets `connName` and its order requirements. Null means it fits; a string says why not. */
export function meetsLane(
  db: Database,
  sectorId: number,
  connName: string,
  conn: TradeConn,
  req: OrderReq,
  orbId: number
): string | null {
  const orb = row(
    z.object({ id: z.number(), sector_id: z.number(), state: z.string() }),
    db.query("SELECT id, sector_id, state FROM orbs WHERE id = ?").get(orbId)
  );
  if (!orb) return `lane ${connName}: no orb ${orbId}`;
  if (orb.sector_id !== sectorId) return `lane ${connName}: orb ${orbId} is not in sector ${sectorId}`;
  if (orb.state !== "connected") return `lane ${connName}: orb ${orbId} is ${orb.state}`;
  const thread = row(
    z.object({ id: z.number() }),
    db.query("SELECT id FROM threads WHERE orb_id = ? AND name = ? AND state = 'attached'").get(orbId, conn.trade)
  );
  if (!thread) return `lane ${connName}: orb ${orbId} has no attached thread ${conn.trade}`;
  try {
    requireDeclared(db, thread.id, { mode: conn.mode, brackets: req.brackets });
    for (const type of req.types) {
      requireDeclared(db, thread.id, { mode: conn.mode, type });
    }
  } catch (error) {
    if (error instanceof Refused) return `lane ${connName} on orb ${orbId}: ${error.message}`;
    throw error;
  }
  return null;
}

/**
 * Matches every `trade` connection in `file` to a connected orb in `sectorId` (Q2, Q3).
 * A connection omitted from `requested` is filled when exactly one connected orb meets it,
 * and labelled `chosen`; zero or multiple candidates are refused by name.
 */
export function resolveLanes(
  db: Database,
  sectorId: number,
  file: string,
  requested: Record<string, number> = {}
): { lanes: Record<string, number>; sources: Record<string, "you" | "chosen"> } {
  const conns = tradeConnectionsOf(file);
  // Unknown lane keys are refused by name on whichever path applies: a strategy file knows
  // only its own connections; the legacy path knows only `trade`.
  const valid = Object.keys(conns).length === 0 ? new Set(["trade"]) : new Set(Object.keys(conns));
  for (const name of Object.keys(requested)) {
    if (!valid.has(name)) throw new Refusal(400, `lane ${name} is not a trade connection of this strategy`);
  }
  if (Object.keys(conns).length === 0) {
    // No file, or no trade connections in it: the one legacy lane. 0034 backfilled exactly
    // these rows (connection 'trade' on the old orb_id) with no thread check, and there is
    // no thread named 'trade' to check against. Q2 still holds: a named orb must be connected
    // in this sector; an omitted one is filled only when exactly one orb is connected.
    const connected = rows(
      z.object({ id: z.number(), name: z.string() }),
      db.query("SELECT id, name FROM orbs WHERE sector_id = ? AND state = 'connected' ORDER BY id").all(sectorId)
    );
    const given = requested.trade;
    if (given !== undefined) {
      const orb = connected.find((o) => o.id === given);
      if (!orb) throw new Refusal(400, `lane trade: orb ${given} is not connected in sector ${sectorId}`);
      return { lanes: { trade: given }, sources: { trade: "you" } };
    }
    if (connected.length === 1) return { lanes: { trade: connected[0]!.id }, sources: { trade: "chosen" } };
    if (connected.length === 0) throw new Refusal(400, `no connected orb in sector ${sectorId} meets lane trade`);
    throw new Refusal(400, `lane trade matches multiple orbs (${connected.map((o) => `${o.id} (${o.name})`).join(", ")}); pick one in lanes`);
  }
  const reqs = orderRequirementsOf(file);
  const connected = rows(
    z.object({ id: z.number(), name: z.string() }),
    db.query("SELECT id, name FROM orbs WHERE sector_id = ? AND state = 'connected' ORDER BY id").all(sectorId)
  );
  const lanes: Record<string, number> = {};
  const sources: Record<string, "you" | "chosen"> = {};
  for (const [connName, conn] of Object.entries(conns)) {
    const req = reqs.get(connName) ?? { types: new Set<OrderType>(), brackets: false };
    const given = requested[connName];
    if (given !== undefined) {
      const why = meetsLane(db, sectorId, connName, conn, req, given);
      if (why) throw new Refusal(400, why);
      lanes[connName] = given;
      sources[connName] = "you";
      continue;
    }
    const candidates: { id: number; name: string }[] = [];
    const reasons: string[] = [];
    for (const orb of connected) {
      const why = meetsLane(db, sectorId, connName, conn, req, orb.id);
      if (why === null) candidates.push(orb);
      else reasons.push(why);
    }
    if (candidates.length === 1) {
      lanes[connName] = candidates[0]!.id;
      sources[connName] = "chosen";
    } else if (candidates.length === 0) {
      throw new Refusal(
        400,
        reasons.length ? `no orb meets lane ${connName}: ${reasons.join("; ")}` : `no connected orb in sector ${sectorId} meets lane ${connName}`
      );
    } else {
      throw new Refusal(
        400,
        `lane ${connName} matches multiple orbs (${candidates.map((o) => `${o.id} (${o.name})`).join(", ")}); pick one in lanes`
      );
    }
  }
  return { lanes, sources };
}

const RoomConn = z.looseObject({ room: z.string() });

/**
 * Every room a strategy file reads is served where it runs (concepts/strategies.mdx, "Every connection is met"; 10.1e):
 * a market room by its thread as attached on one of the deployment's orbs, at the release that orb is pinned to, which
 * must serve its interval, its quotes or its depth; a data room by an installed data thread that publishes its topic.
 * The composer's check matches a room against the installed surface's patterns, where `{interval}` matches any interval,
 * so what one orb serves is checked here. Null means every room is met; a string names the first that isn't.
 */
export function meetsRooms(db: Database, file: string, orbIds: readonly number[]): string | null {
  let conns: Record<string, unknown>;
  try {
    conns = z.object({ connections: z.record(z.string(), z.unknown()).default({}) }).parse(JSON.parse(file)).connections;
  } catch {
    return null; // an unreadable file is the composer check's to refuse
  }
  for (const [name, raw] of Object.entries(conns)) {
    const c = RoomConn.safeParse(raw);
    if (!c.success) continue;
    const room = c.data.room;
    const market = /^market\.([^.]+)\.(.+)\.(bar\.([^.]+)|quote|depth)$/.exec(room);
    if (market) {
      const [, thread, , what, interval] = market;
      const releases = orbIds.flatMap((orbId) =>
        rows(z.object({ release_hash: z.string() }), db.query("SELECT release_hash FROM threads WHERE orb_id = ? AND name = ? AND state = 'attached'").all(orbId, thread!))
      ).map((t) => byHash(db, t.release_hash)?.manifest).filter((m): m is NonNullable<typeof m> => !!m);
      if (!releases.length) return `${name} reads ${room}, and no orb it runs on has ${thread} attached`;
      const md = (m: (typeof releases)[number]) => m.capabilities.market_data;
      if (interval !== undefined && !releases.some((m) => md(m)?.intervals?.includes(interval))) return `${name} needs ${interval} bars, and nothing here offers it`;
      if (what === "quote" && !releases.some((m) => md(m)?.quotes === true)) return `${name} needs quotes, and nothing here offers them`;
      if (what === "depth" && !releases.some((m) => md(m)?.depth === true)) return `${name} needs depth, and nothing here offers it`;
      continue;
    }
    const data = /^data\.([^.]+)\.(.+)$/.exec(room);
    if (data) {
      const [, thread, topic] = data;
      const served = installedReleases(db).some((r) => r.manifest.name === thread && (r.manifest.capabilities.data?.topics ?? []).some((t) => t.name === topic));
      if (!served) return `${name} needs the ${topic} topic, and nothing here offers it`;
    }
  }
  return null;
}
