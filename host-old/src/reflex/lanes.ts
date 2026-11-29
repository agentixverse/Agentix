import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row, rows } from "@agentix/kernel";
import type { OrderType } from "../modes";
import { Refused, requireDeclared } from "../trading/door";
import { Refusal } from "../tradespace/errors";
import { byHash, installedRelease, installedReleases, type Release } from "../threads/releases";

/**
 * Resolves a thread or network name (e.g. `paper-net` -> `paper-dex`) to the installed release
 * that serves market data / trading capabilities. When `orbId` is given, prefers an extension
 * attached to that orb; otherwise falls back to any installed extension targeting that network.
 */
export function resolveMarketThread(db: Database, threadName: string, orbId?: number): Release | null {
  const direct = installedRelease(db, threadName);
  if (!direct) return null;
  if (direct.manifest.capabilities.market_data || direct.manifest.capabilities.trade) return direct;
  const netId = direct.manifest.network?.id;
  if (!netId) return direct;
  const matchesNet = (r: Release) =>
    r.manifest.requires?.network?.split("@")[0] === netId &&
    Boolean(r.manifest.capabilities.market_data || r.manifest.capabilities.trade);
  if (orbId !== undefined) {
    const attached = rows(
      z.object({ release_hash: z.string() }),
      db.query("SELECT release_hash FROM threads WHERE orb_id = ? AND state = 'attached' ORDER BY id").all(orbId),
    )
      .map((t) => byHash(db, t.release_hash))
      .filter((r): r is Release => r !== null && matchesNet(r));
    const bestAttached = attached.find((r) => Boolean(r.manifest.capabilities.market_data)) ?? attached[0];
    if (bestAttached) return bestAttached;
  }
  const installed = installedReleases(db).filter(matchesNet);
  return installed.find((r) => Boolean(r.manifest.capabilities.market_data)) ?? installed[0] ?? direct;
}

export const LaneRow = z.object({
  deployment_id: z.number(),
  connection: z.string(),
  orb_id: z.number(),
  stopped_at: z.number().nullable(),
});
export type Lane = z.infer<typeof LaneRow>;

export const lanesOf = (db: Database, deploymentId: number): Lane[] =>
  rows(
    LaneRow,
    db
      .query("SELECT deployment_id, connection, orb_id, stopped_at FROM deployment_lanes WHERE deployment_id = ? ORDER BY connection")
      .all(deploymentId),
  );

export const activeLanesOf = (db: Database, deploymentId: number): Lane[] =>
  rows(
    LaneRow,
    db
      .query("SELECT deployment_id, connection, orb_id, stopped_at FROM deployment_lanes WHERE deployment_id = ? AND stopped_at IS NULL ORDER BY connection")
      .all(deploymentId),
  );

export const laneMap = (db: Database, deploymentId: number): Record<string, number> =>
  Object.fromEntries(lanesOf(db, deploymentId).map((l) => [l.connection, l.orb_id]));

export const UseEntryShape = z.looseObject({
  orb: z.string().optional(),
  thread: z.string().optional(),
  in_test: z.enum(["pass", "block", "skip"]).optional(),
});
export type UseEntry = z.infer<typeof UseEntryShape>;

export const InputEntryShape = z.looseObject({
  schema: z.record(z.string(), z.unknown()).optional(),
  by: z.enum(["fixed", "deploy"]).optional(),
  default: z.unknown().optional(),
});

export const RoomEntryShape = z.looseObject({
  from: z.string(),
  room: z.string(),
  assets: z.array(z.unknown()).optional(),
  last: z.number().int().positive().optional(),
  wake: z.unknown().optional(),
  in_test: z.enum(["pass", "block"]).optional(),
});

const StrategyV2Header = z.looseObject({
  uses: z.record(z.string(), UseEntryShape).optional(),
  inputs: z.record(z.string(), InputEntryShape).optional(),
  rooms: z.record(z.string(), RoomEntryShape).optional(),
  tree: z.unknown().optional(),
});

/**
 * Expands a relative `agentix: 2` room pattern (e.g. `market.{assets}.bar.5m` with `from: "main"`)
 * into a fully-qualified room pattern (`market.binance-testnet.{assets}.bar.5m`) using `uses[from]`.
 */
export function resolveRoomPattern(
  room: string,
  from: string,
  uses: Record<string, { orb?: string; thread?: string }>,
): string {
  const target = uses[from]?.orb ?? uses[from]?.thread ?? from;
  if (room.startsWith("market.")) {
    const rest = room.slice("market.".length);
    if (rest.startsWith(`${target}.`)) return room;
    if (rest.startsWith("{assets}.") || !/^[a-z0-9-]+\.\{assets\}\./.test(rest)) {
      return `market.${target}.${rest}`;
    }
    return room;
  }
  if (room.startsWith("data.")) {
    const rest = room.slice("data.".length);
    if (rest.startsWith(`${target}.`)) return room;
    return `data.${target}.${rest}`;
  }
  return room;
}

export type TradeConn = { trade: string; mode: string; assets?: unknown };

/** Every `{ orb: "<network>" }` trading lane declared in `uses` of an `agentix: 2` strategy file. */
export function tradeConnectionsOf(file: string): Record<string, TradeConn> {
  if (!file) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(file);
  } catch (error) {
    throw new Refusal(400, `the strategy file is not json: ${error instanceof Error ? error.message : String(error)}`);
  }
  const parsed = StrategyV2Header.safeParse(raw);
  if (!parsed.success || !parsed.data.uses) return {};

  // Resolve default pair & mode from `inputs.pair` or first `schema.type === "assets"` input.
  let mode = "spot";
  let defaultAssets: unknown = undefined;
  const inputs = parsed.data.inputs ?? {};
  const pairInput =
    inputs.pair ??
    Object.values(inputs).find((inp) => inp.schema?.type === "assets");
  if (pairInput) {
    if (typeof pairInput.schema?.mode === "string") mode = pairInput.schema.mode;
    if (pairInput.default !== undefined) defaultAssets = pairInput.default;
  }

  const out: Record<string, TradeConn> = {};
  for (const [handle, u] of Object.entries(parsed.data.uses)) {
    if (typeof u.orb === "string" && u.orb.length > 0) {
      out[handle] = {
        trade: u.orb,
        mode,
        ...(defaultAssets !== undefined ? { assets: defaultAssets } : {}),
      };
    }
  }
  return out;
}

export type OrderReq = { types: Set<OrderType>; brackets: boolean };

const ORDER_TYPES_SET = new Set<string>([
  "market",
  "limit",
  "stop_loss",
  "stop_loss_limit",
  "take_profit",
  "take_profit_limit",
  "oco",
]);

function asOrderType(value: string): OrderType | null {
  const parsed = z
    .enum(["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit", "oco"])
    .safeParse(value);
  return parsed.success ? parsed.data : null;
}

const CallNodeShape = z.looseObject({
  kind: z.string().optional(),
  tool: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  children: z.array(z.unknown()).optional(),
  then: z.array(z.unknown()).optional(),
  else: z.array(z.unknown()).optional(),
});

const SpotPayloadShape = z.looseObject({
  type: z.string().optional(),
  stop_loss: z.unknown().optional(),
  take_profit: z.unknown().optional(),
});

/** Every order `type` (and whether brackets are attached) used by `call` leaves (`<orb>.trade` / `<orb>.close`) per `uses` handle. */
export function orderRequirementsOf(file: string): Map<string, OrderReq> {
  const out = new Map<string, OrderReq>();
  let raw: unknown;
  try {
    raw = JSON.parse(file);
  } catch {
    return out;
  }
  const doc = StrategyV2Header.safeParse(raw);
  if (!doc.success) return out;

  const ensureReq = (handle: string): OrderReq => {
    let req = out.get(handle);
    if (!req) {
      req = { types: new Set(), brackets: false };
      out.set(handle, req);
    }
    return req;
  };

  const walk = (node: unknown) => {
    const parsed = CallNodeShape.safeParse(node);
    if (!parsed.success) return;
    const n = parsed.data;
    if (n.kind === "call" && typeof n.tool === "string") {
      const dot = n.tool.indexOf(".");
      if (dot > 0) {
        const handle = n.tool.slice(0, dot);
        const toolName = n.tool.slice(dot + 1);
        if (toolName === "close") {
          ensureReq(handle).types.add("market");
        } else if (toolName === "trade" && n.input) {
          const req = ensureReq(handle);
          const modePayload = n.input.spot ?? Object.values(n.input)[0];
          const spot = SpotPayloadShape.safeParse(modePayload);
          if (spot.success) {
            if (typeof spot.data.type === "string" && ORDER_TYPES_SET.has(spot.data.type)) {
              const ot = asOrderType(spot.data.type);
              if (ot) req.types.add(ot);
            }
            if (
              spot.data.type !== "oco" &&
              (spot.data.stop_loss !== undefined || spot.data.take_profit !== undefined)
            ) {
              req.brackets = true;
            }
          }
        }
      }
    }
    for (const list of [n.children, n.then, n.else]) {
      if (list) for (const child of list) walk(child);
    }
  };
  walk(doc.data.tree);
  return out;
}

/** Whether `orbId` in `sectorId` meets `connName` and its order requirements. Null means it fits; a string says why not. */
export function meetsLane(
  db: Database,
  sectorId: number,
  connName: string,
  conn: TradeConn,
  req: OrderReq,
  orbId: number,
): string | null {
  const orb = row(
    z.object({ id: z.number(), sector_id: z.number(), state: z.string(), network: z.string() }),
    db.query("SELECT id, sector_id, state, network FROM orbs WHERE id = ?").get(orbId),
  );
  if (!orb) return `lane ${connName}: no orb ${orbId}`;
  if (orb.sector_id !== sectorId) return `lane ${connName}: orb ${orbId} is not in sector ${sectorId}`;
  if (orb.state !== "connected") return `lane ${connName}: orb ${orbId} is ${orb.state}`;

  // Look for an attached thread matching `conn.trade` directly, OR (when `conn.trade` is the orb's network, e.g. `paper-net`)
  // any attached trading extension on that orb (e.g. `paper-dex`).
  const attached = rows(
    z.object({ id: z.number(), name: z.string(), release_hash: z.string() }),
    db.query("SELECT id, name, release_hash FROM threads WHERE orb_id = ? AND state = 'attached' ORDER BY id").all(orbId),
  );
  const direct = attached.find((t) => t.name === conn.trade);
  const tradingCandidates = direct
    ? [
        direct,
        ...attached.filter(
          (t) => t.id !== direct.id && Boolean(byHash(db, t.release_hash)?.manifest.capabilities.trade),
        ),
      ]
    : [];
  const tradeThread =
    tradingCandidates.find((t) => Boolean(byHash(db, t.release_hash)?.manifest.capabilities.trade)) ??
    direct;

  if (!tradeThread) return `lane ${connName}: orb ${orbId} has no attached thread ${conn.trade}`;
  try {
    requireDeclared(db, tradeThread.id, { mode: conn.mode, brackets: req.brackets });
    for (const type of req.types) {
      requireDeclared(db, tradeThread.id, { mode: conn.mode, type });
    }
  } catch (error) {
    if (error instanceof Refused) return `lane ${connName} on orb ${orbId}: ${error.message}`;
    throw error;
  }
  return null;
}

/**
 * Matches every `orb` capability in `uses` to a connected orb in `sectorId`.
 * A lane omitted from `requested` is filled when exactly one connected orb meets it,
 * and labelled `chosen`; zero or multiple candidates are refused by name.
 */
export function resolveLanes(
  db: Database,
  sectorId: number,
  file: string,
  requested: Record<string, number> = {},
): { lanes: Record<string, number>; sources: Record<string, "you" | "chosen"> } {
  const conns = tradeConnectionsOf(file);
  const valid = Object.keys(conns).length === 0 ? new Set(["trade"]) : new Set(Object.keys(conns));
  for (const name of Object.keys(requested)) {
    if (!valid.has(name)) throw new Refusal(400, `lane ${name} is not a trade connection of this strategy`);
  }
  if (Object.keys(conns).length === 0) {
    const connected = rows(
      z.object({ id: z.number(), name: z.string() }),
      db.query("SELECT id, name FROM orbs WHERE sector_id = ? AND state = 'connected' ORDER BY id").all(sectorId),
    );
    const given = requested.trade;
    if (given !== undefined) {
      const orb = connected.find((o) => o.id === given);
      if (!orb) throw new Refusal(400, `lane trade: orb ${given} is not connected in sector ${sectorId}`);
      return { lanes: { trade: given }, sources: { trade: "you" } };
    }
    if (connected.length === 1) return { lanes: { trade: connected[0]!.id }, sources: { trade: "chosen" } };
    if (connected.length === 0) throw new Refusal(400, `no connected orb in sector ${sectorId} meets lane trade`);
    throw new Refusal(
      400,
      `lane trade matches multiple orbs (${connected.map((o) => `${o.id} (${o.name})`).join(", ")}); pick one in lanes`,
    );
  }
  const reqs = orderRequirementsOf(file);
  const connected = rows(
    z.object({ id: z.number(), name: z.string() }),
    db.query("SELECT id, name FROM orbs WHERE sector_id = ? AND state = 'connected' ORDER BY id").all(sectorId),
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
        reasons.length
          ? `no orb meets lane ${connName}: ${reasons.join("; ")}`
          : `no connected orb in sector ${sectorId} meets lane ${connName}`,
      );
    } else {
      throw new Refusal(
        400,
        `lane ${connName} matches multiple orbs (${candidates.map((o) => `${o.id} (${o.name})`).join(", ")}); pick one in lanes`,
      );
    }
  }
  return { lanes, sources };
}

/**
 * Every room declared in `rooms` is served where the deployment runs:
 * expands relative `rooms.<name>.room` against `uses[r.from]` (`orb` or `thread`),
 * checks attached orb threads for market intervals/quotes/depth, and checks installed data threads for data topics.
 */
export function meetsRooms(db: Database, file: string, orbIds: readonly number[]): string | null {
  let parsed: z.infer<typeof StrategyV2Header>;
  try {
    parsed = StrategyV2Header.parse(JSON.parse(file));
  } catch {
    return null;
  }
  const uses = parsed.uses ?? {};
  const rooms = parsed.rooms ?? {};

  for (const [name, r] of Object.entries(rooms)) {
    const room = resolveRoomPattern(r.room, r.from, uses);
    const market = /^market\.([^.]+)\.(.+)\.(bar\.([^.]+)|quote|depth)$/.exec(room);
    if (market) {
      const [, thread, , what, interval] = market;
      const useEntry = uses[r.from];
      if (useEntry && typeof useEntry === "object" && typeof useEntry.thread === "string") {
        // Non-orb thread capability (e.g. `uses.feed: { thread: "binance-testnet" }`): verify against installed releases.
        const resolved = resolveMarketThread(db, thread!);
        if (!resolved) {
          return `${name} reads ${room}, and no installed thread ${thread} exists`;
        }
        const md = resolved.manifest.capabilities.market_data;
        if (interval !== undefined && !md?.intervals?.includes(interval)) {
          return `${name} needs ${interval} bars, and nothing here offers it`;
        }
        if (what === "quote" && md?.quotes !== true) {
          return `${name} needs quotes, and nothing here offers them`;
        }
        if (what === "depth" && md?.depth !== true) {
          return `${name} needs depth, and nothing here offers it`;
        }
        continue;
      }
      const orbReleases = orbIds
        .flatMap((orbId) => {
          const attached = rows(
            z.object({ name: z.string(), release_hash: z.string() }),
            db.query("SELECT name, release_hash FROM threads WHERE orb_id = ? AND state = 'attached'").all(orbId),
          );
          const hasNamed = attached.some((t) => t.name === thread);
          return hasNamed ? attached : [];
        })
        .map((t) => byHash(db, t.release_hash)?.manifest)
        .filter((m): m is NonNullable<typeof m> => !!m);
      if (!orbReleases.length) {
        return `${name} reads ${room}, and no orb it runs on has ${thread} attached`;
      }
      const md = (m: (typeof orbReleases)[number]) => m.capabilities.market_data;
      if (interval !== undefined && !orbReleases.some((m) => md(m)?.intervals?.includes(interval))) {
        return `${name} needs ${interval} bars, and nothing here offers it`;
      }
      if (what === "quote" && !orbReleases.some((m) => md(m)?.quotes === true)) {
        return `${name} needs quotes, and nothing here offers them`;
      }
      if (what === "depth" && !orbReleases.some((m) => md(m)?.depth === true)) {
        return `${name} needs depth, and nothing here offers it`;
      }
      continue;
    }
    const data = /^data\.([^.]+)\.(.+)$/.exec(room);
    if (data) {
      const [, thread, topic] = data;
      const served = installedReleases(db).some(
        (rel) =>
          rel.manifest.name === thread &&
          (rel.manifest.capabilities.data?.topics ?? []).some((t) => t.name === topic),
      );
      if (!served) return `${name} needs the ${topic} topic, and nothing here offers it`;
    }
  }
  return null;
}
