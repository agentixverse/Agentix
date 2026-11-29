import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, type MoneyWire, move, row, rows, sqlList } from "@agentix/kernel";
import { ACTION_IN_FLIGHT, attachmentMachine, orbMachine, type OrbState } from "../lifecycle/machines";
import { deploymentsReading, stopDeployments } from "../reflex/commands";
import { activeLanesOf } from "../reflex/lanes";
import { append } from "../trading/journal";
import { closeExploration, missionsOnOrb, positionsOf, tradesOf } from "../trading/positions";
import { fitsNetwork, isSimulated, kindOf, supportsFork } from "../threads/manifest";
import { tradesOnPaper } from "../threads/paper";
import { byHash, installedRelease, type Release } from "../threads/releases";
import { Refusal } from "./errors";
import { requireInstalledIn } from "./sector-threads";
import { getSector } from "./sectors";

export type Attachment = { id: number; name: string; release_hash: string; role: "network" | "extension"; state: "attached" | "detached" };
export type Orb = {
  id: number;
  sector_id: number;
  name: string;
  context: string;
  network: string;
  address: string | null;
  last_error: string | null;
  policy: unknown;
  state: OrbState;
  threads: Attachment[];
};

// An explicit list, so a column added later isn't public until someone says so (RC1).
const COLUMNS = "id, sector_id, command_id, name, context, network, address, last_error, state, policy";
type Row = Omit<Orb, "threads"> & { command_id: string; policy: string | null };

function attachmentsOf(db: Database, orbId: number): Attachment[] {
  return db
    .query("SELECT id, name, release_hash, role, state FROM threads WHERE orb_id = ? ORDER BY id")
    .all(orbId) as Attachment[];
}

function decode(db: Database, { command_id: _, policy: raw, ...row }: Row): Orb {
  return { ...row, policy: raw ? JSON.parse(raw) : {}, threads: attachmentsOf(db, row.id) };
}

export function getOrb(db: Database, id: number): Orb {
  const r = db.query(`SELECT ${COLUMNS} FROM orbs WHERE id = ?`).get(id) as Row | null;
  if (!r) throw new Refusal(404, `no orb ${id}`);
  return decode(db, r);
}

export const listOrbs = (db: Database, sectorId: number) =>
  (db.query(`SELECT ${COLUMNS} FROM orbs WHERE sector_id = ? ORDER BY id`).all(sectorId) as Row[]).map((r) => decode(db, r));

function requireInstalled(db: Database, name: string): Release {
  const r = installedRelease(db, name);
  if (!r) throw new Refusal(400, `no installed thread called ${name}`);
  return r;
}

function attach(db: Database, orbId: number, release: Release, role: "network" | "extension") {
  db.query(
    "INSERT INTO threads (orb_id, release_hash, name, role, state, created_at) VALUES (?, ?, ?, ?, 'attached', ?)"
  ).run(orbId, release.hash, release.name, role, Date.now());
}

const DEFAULT_PAPER_USD_STARTING: MoneyWire[] = [{ asset: "fiat:usd", amount: "1000000000000", decimals: 8 }];
const DEFAULT_PAPER_NET_STARTING: MoneyWire[] = [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }];

function requireFits(extension: Release, network: Release, sectorMode?: string) {
  if (kindOf(extension.manifest) !== "extension") throw new Refusal(400, `${extension.name} is not an extension thread`);
  if (!fitsNetwork(extension.manifest, network.manifest)) {
    throw new Refusal(400, `${extension.name} needs ${extension.manifest.requires?.network}; this orb's network is ${network.name}`);
  }
  // A paper extension on a live orb would report fills that never happened.
  if (isSimulated(extension.manifest) !== isSimulated(network.manifest)) throw new Refusal(400, `${extension.name} and ${network.name} aren't both simulated, or both real`);
  if (sectorMode === "paper" && !isSimulated(extension.manifest) && !supportsFork(extension.manifest)) {
    throw new Refusal(400, `${extension.name} does not support fork mode; it can only run in a live sector`);
  }
  if (extension.manifest.capabilities.sign && network.manifest.network?.custody !== "wallet") throw new Refusal(400, `${extension.name} signs, and ${network.name} has no wallet`);
}

export type CreateOrb = {
  command_id: string;
  sector_id: number;
  name: string;
  context?: string;
  network: string;
  extensions?: string[];
  /** A paper orb's account: required when it trades on paper. */
  starting?: MoneyWire[];
  costs?: PaperCosts;
};
export type PaperCosts = { fee_bps?: number; slippage_bps?: number; delay_ms?: number; volume_share_bps?: number; fee_in?: "received" | "quote" };

/**
 * Everything local goes in one transaction, so there is no half-built orb to find later, and
 * the same command id gives back the same orb. Reaching the outside comes afterwards, as a job.
 */
export function createOrb(db: Database, c: CreateOrb): { orb: Orb; created: boolean } {
  const extensions = [...new Set(c.extensions ?? [])].sort();
  const hash = canonicalHash({ sector_id: c.sector_id, name: c.name, context: c.context ?? "", network: c.network, extensions, ...(c.starting ? { starting: c.starting } : {}), ...(c.costs ? { costs: c.costs } : {}) });
  return db.transaction(() => {
    const seen = db.query(`SELECT ${COLUMNS}, command_hash FROM orbs WHERE command_id = ?`).get(c.command_id) as
      | (Row & { command_hash: string })
      | null;
    if (seen) {
      if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different orb`);
      const { command_hash: _, ...row } = seen;
      return { orb: decode(db, row), created: false };
    }

    const sector = getSector(db, c.sector_id);
    if (sector.state !== "active") throw new Refusal(409, `sector ${sector.id} is archived`);

    const network = requireInstalled(db, c.network);
    if (kindOf(network.manifest) !== "network") throw new Refusal(400, `${c.network} is not a network thread`);
    // Made-up money can't pose as live. A paper sector accepts simulated threads or real threads declaring fork mode.
    if (isSimulated(network.manifest) && sector.mode === "live") throw new Refusal(400, `a live sector can't hold an orb made by ${c.network}`);
    if (sector.mode === "paper" && !isSimulated(network.manifest) && !supportsFork(network.manifest)) {
      throw new Refusal(400, `${c.network} does not support fork mode; it can only run in a live sector`);
    }
    const paper = tradesOnPaper(sector.mode, network.manifest);
    if (!paper && (c.starting || c.costs)) throw new Refusal(400, `${c.network} keeps its own account, so it takes no \`starting\` or \`costs\``);
    const defaultStarting = network.manifest.network?.id === "paper" ? DEFAULT_PAPER_NET_STARTING : DEFAULT_PAPER_USD_STARTING;
    const starting = paper ? (c.starting?.length ? c.starting : defaultStarting) : undefined;
    const added = extensions.map((name) => {
      const release = requireInstalled(db, name);
      requireFits(release, network, sector.mode);
      return release;
    });
    // The sector must have installed each thread the orb is made of (host-issues-threads M4).
    requireInstalledIn(db, sector.id, [c.network, ...extensions], `an orb made by ${c.network}`);

    const { id } = db
      .query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, network, name, context, state, created_at, paper)
         VALUES (?, ?, ?, ?, ?, ?, 'created', ?, ?) RETURNING id`
      )
      .get(c.sector_id, c.command_id, hash, network.manifest.network!.id, c.name, c.context ?? "", Date.now(), paper ? JSON.stringify({ starting, ...(c.costs ? { costs: c.costs } : {}) }) : null) as { id: number };
    attach(db, id, network, "network");
    for (const release of added) attach(db, id, release, "extension");
    return { orb: getOrb(db, id), created: true };
  }).immediate();
}

/** Where the next statement starts. Reconciliation has read up to here. */
export const statementRead = (db: Database, orbId: number, next: string) => void db.query("UPDATE orbs SET statement_next = ? WHERE id = ?").run(next, orbId);
/** The positions you marked as not Agentix's business, by their lists' keys. */
export const setOutsideCare = (db: Database, orbId: number, keys: readonly string[]) => void db.query("UPDATE orbs SET outside_care = ? WHERE id = ?").run(JSON.stringify(keys), orbId);

// Money still depends on these, so they can't be removed from under it.
// The missions with a nonzero position on this orb, read from the books. A mission holds where it
// traded, not at its home orb (6.9). With a thread, only the missions whose entries ran through it.
function holdingMissions(db: Database, orbId: number, threadId?: number): number[] {
  let missions = missionsOnOrb(db, orbId);
  if (threadId !== undefined) missions = missions.filter((id) => tradesOf(db, id).some((a) => a.orb_id === orbId && a.thread_id === threadId));
  return missions.filter((id) => [...positionsOf(db, id, orbId).values()].some((v) => v !== 0n));
}

export function requireNothingOpen(db: Database, orbId: number, threadId?: number) {
  // A position on the orb blocks until it is flat (or told to the user): the money is still there.
  const holding = holdingMissions(db, orbId, threadId);
  if (holding.length) throw new Refusal(409, `mission(s) ${holding.join(", ")} hold a position on orb ${orbId}`);
  const on = threadId === undefined ? "" : " AND thread_id = ?";
  const args = threadId === undefined ? [orbId] : [orbId, threadId];
  const actions = row(z.object({ n: z.number() }), db.query(`SELECT COUNT(*) AS n FROM actions WHERE orb_id = ? AND state IN ${sqlList(ACTION_IN_FLIGHT)}${on}`).get(...args))?.n ?? 0;
  if (actions) throw new Refusal(409, `${actions} action(s) are still in flight`);
}

/** Whether anything still depends on this orb's threads. */
export function nothingOpen(db: Database, orbId: number) {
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

/** Name and context only. The context is yours: nothing else ever writes it (10 F04). */
export function updateOrb(db: Database, id: number, c: { name?: string; context?: string }): Orb {
  requireNotArchived(getOrb(db, id));
  if (c.name !== undefined) db.query("UPDATE orbs SET name = ? WHERE id = ?").run(c.name, id);
  if (c.context !== undefined) db.query("UPDATE orbs SET context = ? WHERE id = ?").run(c.context, id);
  return getOrb(db, id);
}

export function attachExtension(db: Database, orbId: number, name: string): Orb {
  return db.transaction(() => {
    const orb = requireNotArchived(getOrb(db, orbId));
    const sector = getSector(db, orb.sector_id);
    const networkHash = orb.threads.find((t) => t.role === "network")!.release_hash;
    const release = requireInstalled(db, name);
    requireFits(release, byHash(db, networkHash)!, sector.mode);
    if (orb.threads.some((t) => t.name === name && t.state === "attached")) return orb;
    attach(db, orbId, release, "extension");
    return getOrb(db, orbId);
  }).immediate();
}

export function detachExtension(db: Database, orbId: number, attachmentId: number): Orb {
  return db.transaction(() => {
    const orb = requireNotArchived(getOrb(db, orbId));
    const t = orb.threads.find((a) => a.id === attachmentId);
    if (!t) throw new Refusal(404, `orb ${orbId} has no attachment ${attachmentId}`);
    if (t.role === "network") throw new Refusal(409, "a network thread is fixed for the orb's life");
    requireNothingOpen(db, orbId, attachmentId);
    // A running deployment trades through whichever thread declares `trade`. Without it, every
    // check after would fail.
    const trades = !!byHash(db, t.release_hash)?.manifest.capabilities.trade;
    const running = db.query("SELECT COUNT(DISTINCT d.id) AS n FROM deployments d JOIN deployment_lanes l ON l.deployment_id = d.id WHERE l.orb_id = ? AND l.stopped_at IS NULL AND d.state != 'stopped'").get(orbId) as { n: number };
    if (t.state === "attached" && trades && running.n) throw new Refusal(409, `${running.n} deployment(s) trade through ${t.name}`);
    const release = byHash(db, t.release_hash);
    const reading = release ? deploymentsReading(db, release.manifest, orbId) : [];
    if (t.state === "attached" && reading.length) throw new Refusal(409, `deployment(s) ${reading.join(", ")} read what ${t.name} publishes`);
    if (t.state === "attached") move(db, attachmentMachine, "threads", attachmentId, "attached", "detached");
    return getOrb(db, orbId);
  }).immediate();
}

/** A revoked release leaves an orb with nothing open. A network is fixed for the orb's life, so the orb goes with it. */
export function releaseLeaves(db: Database, orbId: number, attachment: { id: number; role: string }) {
  if (attachment.role === "network") return void archiveOrb(db, orbId);
  const trades = !!byHash(db, row(z.object({ release_hash: z.string() }), db.query("SELECT release_hash FROM threads WHERE id = ?").get(attachment.id))!.release_hash)?.manifest.capabilities.trade;
  if (trades) {
    // The thread is gone: its lanes can't trade any more, so they stop as well.
    db.query("UPDATE deployment_lanes SET stopped_at = ? WHERE orb_id = ? AND stopped_at IS NULL").run(Date.now(), orbId);
    stopDeployments(db, orbId);
  }
  detachExtension(db, orbId, attachment.id);
}

/** created → connected, once its network thread has answered. */
export const connected = (db: Database, id: number, address: string | null) =>
  move(db, orbMachine, "orbs", id, "created", "connected", { address, last_error: null });

/** Why an orb still created isn't connected yet. */
export const connectFailed = (db: Database, id: number, reason: string) =>
  db.query("UPDATE orbs SET last_error = ? WHERE id = ? AND state = 'created'").run(reason, id);

// Each change is on the record. It affects what is checked next, never what already happened.
export function setPolicy(db: Database, orb: Orb, policy: unknown) {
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
      // Stop this orb's lanes only (strategies "Lanes"). An exploring mission stays: it trades on
      // through its other lanes. A deployment whose last lane went has its exploring missions
      // closed first, so nothing is stuck open when it winds down.
      db.query("UPDATE deployment_lanes SET stopped_at = ? WHERE orb_id = ? AND stopped_at IS NULL").run(Date.now(), id);
      for (const { deployment_id } of rows(z.object({ deployment_id: z.number() }), db.query("SELECT DISTINCT deployment_id FROM deployment_lanes WHERE orb_id = ?").all(id))) {
        if (activeLanesOf(db, deployment_id).length) continue;
        for (const m of rows(z.object({ id: z.number() }), db.query("SELECT id FROM missions WHERE deployment_id = ? AND state = 'exploring'").all(deployment_id))) {
          closeExploration(db, m.id, { kind: "user" });
        }
      }
      move(db, orbMachine, "orbs", id, orb.state, "archived");
    }
    stopDeployments(db, id);
    return getOrb(db, id);
  }).immediate();
}
