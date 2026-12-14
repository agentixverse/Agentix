import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  ACTION_IN_FLIGHT,
  canonicalHash,
  move,
  orbMachine,
  Refusal,
  row,
  rows,
  sqlList,
  type MoneyWire,
  type OrbState,
} from "@agentix/kernel";
import { append } from "../activity/journal";
import { installedRelease, isSimulated, kindOf, supportsFork, tradesOnPaper, type Release } from "../ports";
import { activeLanesOf } from "../strategy/lanes";
import { stopDeployments } from "../strategy/commands";
import { closeExploration, missionsOnOrb, positionsOf } from "../trading/positions";
import { installSectorThread, isInstalledIn, requireInstalledIn } from "./sector-threads";
import { getSector } from "./sectors";

export type Attachment = { id: number; name: string; release_hash: string; role: "network"; state: "attached" | "detached" };
export type Orb = {
  id: number;
  sector_id: number;
  instance_id: number | null;
  name: string;
  context: string;
  network: string;
  address: string | null;
  last_error: string | null;
  policy: unknown;
  state: OrbState;
  threads: Attachment[];
};

const COLUMNS = "id, sector_id, instance_id, command_id, name, context, network, address, last_error, state, policy";
type Row = Omit<Orb, "threads"> & { command_id: string; policy: string | null };

function attachmentsOf(db: Database, orbId: number): Attachment[] {
  return db
    .query(
      `SELECT i.id, i.thread AS name, i.release_hash, 'network' AS role, i.state
       FROM orbs o JOIN instances i ON i.id = o.instance_id
       WHERE o.id = ? ORDER BY i.id`,
    )
    .all(orbId) as Attachment[];
}

function decode(db: Database, { command_id: _, policy: raw, ...r }: Row): Orb {
  return { ...r, policy: raw ? JSON.parse(raw) : {}, threads: attachmentsOf(db, r.id) };
}

export function getOrb(db: Database, id: number): Orb {
  const r = db.query(`SELECT ${COLUMNS} FROM orbs WHERE id = ?`).get(id) as Row | null;
  if (!r) throw new Refusal(404, `no orb ${id}`);
  return decode(db, r);
}

export const listOrbs = (db: Database, sectorId: number): Orb[] =>
  (db.query(`SELECT ${COLUMNS} FROM orbs WHERE sector_id = ? ORDER BY id`).all(sectorId) as Row[]).map((r) => decode(db, r));

function requireInstalled(db: Database, name: string): Release {
  const r = installedRelease(db, name);
  if (!r) throw new Refusal(400, `no installed thread called ${name}`);
  return r;
}

function attach(db: Database, orbId: number, sectorId: number, release: Release) {
  const { id: instanceId } = db
    .query(
      "INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, ?, ?, 'attached', ?) RETURNING id",
    )
    .get(sectorId, release.name, release.hash, Date.now()) as { id: number };
  db.query("UPDATE orbs SET instance_id = ? WHERE id = ?").run(instanceId, orbId);
}

const DEFAULT_PAPER_USD_STARTING: MoneyWire[] = [{ asset: "fiat:usd", amount: "1000000000000", decimals: 8 }];
const DEFAULT_PAPER_NET_STARTING: MoneyWire[] = [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }];

export type PaperCosts = { fee_bps?: number; slippage_bps?: number; delay_ms?: number; volume_share_bps?: number; fee_in?: "received" | "quote" };
export type CreateOrb = {
  command_id: string;
  sector_id: number;
  name: string;
  context?: string;
  network: string;
  starting?: MoneyWire[];
  costs?: PaperCosts;
};

export function checkCreateOrb(db: Database, c: CreateOrb) {
  const hash = canonicalHash({
    sector_id: c.sector_id,
    name: c.name,
    context: c.context ?? "",
    network: c.network,
    ...(c.starting ? { starting: c.starting } : {}),
    ...(c.costs ? { costs: c.costs } : {}),
  });
  const seen = db.query(`SELECT ${COLUMNS}, command_hash FROM orbs WHERE command_id = ?`).get(c.command_id) as
    | (Row & { command_hash: string })
    | null;
  if (seen) {
    if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different orb`);
    const { command_hash: _, ...r } = seen;
    return { existing: decode(db, r), hash } as const;
  }

  const sector = getSector(db, c.sector_id);
  if (sector.state !== "active") throw new Refusal(409, `sector ${sector.id} is archived`);

  const network = requireInstalled(db, c.network);
  if (kindOf(network.manifest) !== "network") throw new Refusal(400, `${c.network} is not a network thread`);
  if (isSimulated(network.manifest) && sector.mode === "live") throw new Refusal(400, `a live sector can't hold an orb made by ${c.network}`);
  if (sector.mode === "paper" && !isSimulated(network.manifest) && !supportsFork(network.manifest)) {
    throw new Refusal(400, `${c.network} does not support fork mode; it can only run in a live sector`);
  }
  const paper = tradesOnPaper(sector.mode, network.manifest);
  if (!paper && (c.starting || c.costs)) throw new Refusal(400, `${c.network} keeps its own account, so it takes no \`starting\` or \`costs\``);
  const defaultStarting = network.manifest.network?.id === "paper" ? DEFAULT_PAPER_NET_STARTING : DEFAULT_PAPER_USD_STARTING;
  const starting = paper ? (c.starting?.length ? c.starting : defaultStarting) : undefined;
  requireInstalledIn(db, sector.id, [c.network], `an orb made by ${c.network}`);

  return { existing: null, hash, sector, network, paper, starting } as const;
}

export function createOrb(db: Database, c: CreateOrb): { orb: Orb; created: boolean } {
  return db.transaction(() => {
    const checked = checkCreateOrb(db, c);
    if (checked.existing) {
      return { orb: checked.existing, created: false };
    }
    const { hash, network, paper, starting } = checked;

    const { id } = db
      .query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, network, name, context, state, created_at, paper)
         VALUES (?, ?, ?, ?, ?, ?, 'created', ?, ?) RETURNING id`,
      )
      .get(
        c.sector_id,
        c.command_id,
        hash,
        network.manifest.network!.id,
        c.name,
        c.context ?? "",
        Date.now(),
        paper ? JSON.stringify({ starting, ...(c.costs ? { costs: c.costs } : {}) }) : null,
      ) as { id: number };
    attach(db, id, c.sector_id, network);
    return { orb: getOrb(db, id), created: true };
  }).immediate();
}

/**
 * Idempotently ensures a default paper orb exists in `sectorId` for `opts.thread`.
 * Installs `opts.thread` into the sector if needed and seeds starting USDC balance.
 */
export function ensureDefaultOrb(
  db: Database,
  sectorId: number,
  opts: { name?: string; thread: string; startingUsdc?: number; starting?: MoneyWire[]; costs?: PaperCosts },
): { orb: Orb; created: boolean } {
  const existing = listOrbs(db, sectorId).find(
    (o) => o.state !== "archived" && o.threads.some((t) => t.name === opts.thread && t.state === "attached"),
  );
  if (existing) return { orb: existing, created: false };

  if (!isInstalledIn(db, sectorId, opts.thread)) {
    installSectorThread(db, sectorId, opts.thread);
  }
  const startingUsdc = opts.startingUsdc ?? 10_000;
  const rel = installedRelease(db, opts.thread);
  const netId = rel?.manifest.network?.id;
  const asset = netId === "paper" ? "paper:usdc" : netId === "solana-coingecko" ? "spl:usdc" : "fiat:usd";
  const decimals = asset === "fiat:usd" ? 8 : 6;
  const amount = String(BigInt(Math.round(startingUsdc)) * 10n ** BigInt(decimals));
  return createOrb(db, {
    command_id: `default-orb:${sectorId}:${opts.thread}`,
    sector_id: sectorId,
    name: opts.name ?? "Paper Account",
    network: opts.thread,
    starting: opts.starting?.length ? opts.starting : [{ asset, amount, decimals }],
    ...(opts.costs ? { costs: opts.costs } : {}),
  });
}

/**
 * Per concepts/orb.mdx: "A reset is a new orb. Nothing in the record is deleted."
 * Archives the old orb and creates a fresh orb on the same network thread with fresh starting balance.
 */
export function resetOrb(
  db: Database,
  orbId: number,
  opts: { command_id?: string; name?: string; starting?: MoneyWire[]; costs?: PaperCosts } = {},
): { archived: Orb; fresh: Orb } {
  return db.transaction(() => {
    const old = getOrb(db, orbId);
    const threadName = old.threads[0]?.name;
    if (!threadName) throw new Refusal(409, `orb ${orbId} has no network thread to reset`);
    const paperRaw = db.query<{ paper: string | null }, [number]>("SELECT paper FROM orbs WHERE id = ?").get(orbId)?.paper ?? null;
    const prevPaper = paperRaw ? (JSON.parse(paperRaw) as { starting?: MoneyWire[]; costs?: PaperCosts }) : {};
    const archived = archiveOrb(db, orbId);
    const { orb: fresh } = createOrb(db, {
      command_id: opts.command_id ?? `reset:${orbId}:${Date.now()}`,
      sector_id: old.sector_id,
      name: opts.name ?? old.name,
      context: old.context,
      network: threadName,
      starting: opts.starting ?? prevPaper.starting,
      costs: opts.costs ?? prevPaper.costs,
    });
    return { archived, fresh };
  }).immediate();
}

export const statementRead = (db: Database, orbId: number, next: string) =>
  void db.query("UPDATE orbs SET statement_next = ? WHERE id = ?").run(next, orbId);

export const setOutsideCare = (db: Database, orbId: number, keys: readonly string[]) =>
  void db.query("UPDATE orbs SET outside_care = ? WHERE id = ?").run(JSON.stringify(keys), orbId);

function holdingMissions(db: Database, orbId: number): number[] {
  return missionsOnOrb(db, orbId).filter((id) => [...positionsOf(db, id, orbId).values()].some((v) => v !== 0n));
}

export function requireNothingOpen(db: Database, orbId: number) {
  const holding = holdingMissions(db, orbId);
  if (holding.length) throw new Refusal(409, `mission(s) ${holding.join(", ")} hold a position on orb ${orbId}`);
  const actions = row(z.object({ n: z.number() }), db.query(`SELECT COUNT(*) AS n FROM actions WHERE orb_id = ? AND state IN ${sqlList(ACTION_IN_FLIGHT)}`).get(orbId))?.n ?? 0;
  if (actions) throw new Refusal(409, `${actions} action(s) are still in flight`);
}

export function nothingOpen(db: Database, orbId: number): boolean {
  try {
    requireNothingOpen(db, orbId);
    return true;
  } catch (error) {
    if (error instanceof Refusal) return false;
    throw error;
  }
}

export function requireNotArchived(orb: Orb): Orb {
  if (orb.state === "archived") throw new Refusal(409, `orb ${orb.id} is archived`);
  return orb;
}

export function updateOrb(db: Database, id: number, c: { name?: string; context?: string }): Orb {
  requireNotArchived(getOrb(db, id));
  if (c.name !== undefined) db.query("UPDATE orbs SET name = ? WHERE id = ?").run(c.name, id);
  if (c.context !== undefined) db.query("UPDATE orbs SET context = ? WHERE id = ?").run(c.context, id);
  return getOrb(db, id);
}

export const releaseLeaves = (db: Database, orbId: number) => archiveOrb(db, orbId);

export const connected = (db: Database, id: number, address: string | null) =>
  move(db, orbMachine, "orbs", id, "created", "connected", { address, last_error: null });

export const connectFailed = (db: Database, id: number, reason: string) =>
  db.query("UPDATE orbs SET last_error = ? WHERE id = ? AND state = 'created'").run(reason, id);

export function setOrbPolicy(db: Database, orb: Orb, policy: unknown) {
  db.transaction(() => {
    db.query("UPDATE orbs SET policy = ? WHERE id = ?").run(JSON.stringify(policy), orb.id);
    append(db, { sector_id: orb.sector_id, mission_id: null, type: "policy.changed", by: { kind: "user" }, content: { scope: { kind: "orb", id: orb.id }, policy } });
  }).immediate();
  return policy;
}

export function archiveOrb(db: Database, id: number): Orb {
  return db.transaction(() => {
    const orb = getOrb(db, id);
    if (orb.state !== "archived") {
      requireNothingOpen(db, id);
      if (orb.instance_id !== null) {
        db.query("UPDATE deployment_bindings SET stopped_at = ? WHERE instance_id = ? AND stopped_at IS NULL").run(Date.now(), orb.instance_id);
        for (const { deployment_id } of rows(z.object({ deployment_id: z.number() }), db.query("SELECT DISTINCT deployment_id FROM deployment_bindings WHERE instance_id = ?").all(orb.instance_id))) {
          if (activeLanesOf(db, deployment_id).length) continue;
          for (const m of rows(z.object({ id: z.number() }), db.query("SELECT id FROM missions WHERE deployment_id = ? AND state = 'exploring'").all(deployment_id))) {
            closeExploration(db, m.id, { kind: "user" });
          }
        }
      }
      move(db, orbMachine, "orbs", id, orb.state, "archived");
    }
    stopDeployments(db, id);
    return getOrb(db, id);
  }).immediate();
}
