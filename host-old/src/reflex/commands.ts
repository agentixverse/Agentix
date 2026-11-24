import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, isOneOf, MoneyWire, move, row, rows, sqlList } from "@agentix/kernel";
import { writeExpectationReport } from "../trading/expectations";
import { DEPLOYMENT_CHATABLE, DEPLOYMENT_RUNNING, DEPLOYMENT_WINDABLE, deploymentMachine } from "../lifecycle/machines";
import type { Manifest } from "../threads/manifest";
import { finishWindDown, openMissionsOf, windDown } from "./winding";
import { Refusal } from "../tradespace/errors";
import { threadFor } from "../trading/door";
import { closeExploration } from "../trading/positions";
import { byHash, installedRelease, installedReleases } from "../threads/releases";
import { CheckAnswer, composerCheck } from "../composer/wasm";
import { installedSurface } from "../composer/surface";
import { DEFAULT_ENTRY, type Block, type Entry, Read, StoredBlock, StoredEntry, type Values } from "./reflex";
import { matchAtDeploy, Needs, type World } from "./needs";
import { readsOfCode } from "../composer/convert";
import { DeploymentRow, versionHash, warmUpOf, type Defaults, type Deployment } from "./reflex";
import { laneMap, lanesOf, resolveLanes, activeLanesOf, meetsLane, meetsRooms, orderRequirementsOf, tradeConnectionsOf } from "./lanes";
import { intervalMs } from "./bars";
import type { OrderType } from "../modes";
import { AssetList, assetsText, sameAssets } from "../modes/assets";
import { MODES, readTrade, type ReadTrade, TradeJson, TradeRefused } from "../modes";
import { applyPatch } from "fast-json-patch";
import { append } from "../trading/journal";
import { readFileSync } from "node:fs";

// A template states the trade it opens, as its mode's JSON. Versions stored before build plan M2b
// state a `qty` beside one list instead, and a version never changes, so it's read as the spot trade
// it was: spot was the only mode then, and it opened only with a buy.
const StoredDefaults = z
  .looseObject({ assets: z.array(AssetList).optional(), interval: z.string().optional(), trade: TradeJson.optional(), qty: MoneyWire.optional() })
  .transform(({ qty, ...d }) => {
    // Modern defaults (a trade, no qty, or not one asset) need nothing from a mode: return them
    // before spot is even looked up, so a mode with no test part can't block them.
    if (d.trade || !qty || d.assets?.length !== 1) return d;
    // A record from before M2b was spot's own open, whatever the registry's order now, so restore it through spot's sample open.
    const legacy = MODES["spot"]!;
    return { ...d, trade: { [legacy.name]: legacy.sampleOpen!(d.assets[0]!, qty) } };
  })
const VersionRow = z.object({ blocks: z.string(), entry: z.string().nullable(), defaults: z.string(), needs: z.string().nullable() });
/** A template version, as what it is. Everyone who reads one reads it here. */
export function readVersion(db: Database, id: number) {
  const v = row(VersionRow, db.query("SELECT blocks, entry, defaults, needs FROM template_versions WHERE id = ?").get(id));
  if (!v) return null;
  return {
    blocks: z.array(StoredBlock).parse(JSON.parse(v.blocks)),
    entry: v.entry ? StoredEntry.parse(JSON.parse(v.entry)) : DEFAULT_ENTRY,
    defaults: StoredDefaults.parse(JSON.parse(v.defaults)),
    needs: v.needs ? Needs.parse(JSON.parse(v.needs)) : {},
  };
}

/** Every installed thread's release, which is what a sector can offer a strategy. */
export const installedThreads = (db: Database) => installedReleases(db);

/** A template must yield an entry and an exit, or there is nothing safe to run. */
export function createTemplate(db: Database, c: { command_id: string; name: string; blocks: Block[]; entry?: Entry; values?: Defaults; needs?: Needs }) {
  const defaults = c.values ?? {};
  const entry = c.entry ?? DEFAULT_ENTRY;
  const needs = c.needs ?? {};
  const hash = canonicalHash({ name: c.name, blocks: c.blocks, entry, defaults, needs });
  const seen = db.query("SELECT id, command_hash FROM templates WHERE command_id = ?").get(c.command_id) as { id: number; command_hash: string } | null;
  if (seen) {
    if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different template`);
    const v = db.query("SELECT id, hash FROM template_versions WHERE template_id = ? ORDER BY id DESC LIMIT 1").get(seen.id) as { id: number; hash: string };
    return { created: false, template: { id: seen.id, version_id: v.id, hash: v.hash } };
  }
  if (!c.blocks.some((b) => b.kind === "probe")) throw new Refusal(400, "a template needs an entry: a probe block");
  if (!c.blocks.some((b) => b.kind === "auto_exit")) throw new Refusal(400, "a template needs an exit: an auto_exit block");
  if (defaults.interval) checkInterval(defaults.interval);
  const blocks = c.blocks;
  return db.transaction(() => {
    const t = db.query("INSERT INTO templates (command_id, command_hash, name, created_at) VALUES (?, ?, ?, ?) RETURNING id").get(c.command_id, hash, c.name, Date.now()) as { id: number };
    const vh = versionHash(blocks, entry, defaults, needs);
    const v = db
      .query("INSERT INTO template_versions (template_id, hash, blocks, defaults, entry, needs, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id")
      .get(t.id, vh, JSON.stringify(blocks), JSON.stringify(defaults), JSON.stringify(entry), JSON.stringify(needs), Date.now()) as { id: number };
    return { created: true, template: { id: t.id, version_id: v.id, hash: vh } };
  }).immediate();
}

/**
 * A deployment winds down when its last active lane goes (strategies "Lanes"): an orb that goes
 * stops only its own lane, and a strategy with other lanes keeps running (build plan 6.9).
 */
export function stopDeployments(db: Database, orbId: number) {
  const lanes = rows(z.object({ deployment_id: z.number() }), db.query("SELECT DISTINCT deployment_id FROM deployment_lanes WHERE orb_id = ?").all(orbId));
  for (const { deployment_id } of lanes) {
    if (activeLanesOf(db, deployment_id).length) continue; // another lane still trades
    const d = getDeployment(db, deployment_id);
    if (isOneOf(DEPLOYMENT_WINDABLE, d.state)) windDown(db, deployment_id, "reduce", `its last lane, on orb ${orbId}, is gone`, { kind: "user" });
    else if (d.state === "winding_down") finishWindDown(db, deployment_id);
    // One still waiting for you will never be approved now.
    else if (d.state === "awaiting_approval") move(db, deploymentMachine, "deployments", deployment_id, "awaiting_approval", "stopped");
  }
  // If any of them just stopped, their report writes now (rule 11): yesterday's (in case the
  // last sweep never ran after midnight) and today's; idempotent per day, gated on existence.
  for (const { deployment_id } of lanes) {
    const d = getDeployment(db, deployment_id);
    if (d.state === "stopped") {
      for (const t of [Date.now() - 86_400_000, Date.now()]) { try { writeExpectationReport(db, deployment_id, t); } catch { /* best-effort */ } }
    }
  }
}


function checkInterval(interval: string) {
  try {
    intervalMs(interval);
  } catch (error) {
    throw new Refusal(400, (error as Error).message);
  }
}

type ValueFrom = { source: "you" | "template" | "scout" | "chosen"; reason?: string };

/** Where each value came from: you, the template, the scout (scout values carry reason), or a chosen lane (6.9). */
type ValueSources = Record<string, ValueFrom>;

/** A row's sources, before 7.2a one of the three words alone. */
const ValueFromShape = z.union([
  z.string().transform((s) => ({ source: s as "you" | "template" | "scout" | "chosen" })),
  z.object({ source: z.enum(["you", "template", "scout", "chosen"]), reason: z.string().optional() }),
]);
const SourcesShape = z.record(z.string(), ValueFromShape);

/** Where each value came from, as stored. */
const readSources = (s: string): ValueSources => SourcesShape.parse(JSON.parse(s));

/** A strategy file's trade connection names, for lazy lane synthesis when no lanes are named (6.9). */
const fileConnNames = (file: string | undefined): string[] => {
  if (file === undefined) return [];
  try {
    const parsed = JSON.parse(file) as { connections?: Record<string, { trade?: unknown }> };
    return Object.entries(parsed.connections ?? {}).filter(([, v]) => v?.trade !== undefined).map(([k]) => k);
  } catch {
    return [];
  }
};
/** What a deployment's values make of its blocks: how far back they reach, and what they read. */
export type Fitted = { values: Values; warm_up: number; reads: Read[] };
const FittedShape = z.object({ values: z.record(z.string(), z.number()), warm_up: z.number(), reads: z.array(Read) });
export const fittedOf = (d: Pick<Deployment, "fitted">): Fitted => (d.fitted ? FittedShape.parse(JSON.parse(d.fitted)) : { values: {}, warm_up: 0, reads: [] });

/** The named numbers among a template's values: everything that isn't its assets, an interval or a size. */
export const namedValues = (d: Defaults): Values => Object.fromEntries(Object.entries(d).filter((e): e is [string, number] => typeof e[1] === "number"));

/**
 * What you approve: the values, where each came from, and a strategy file with the surface it was checked
 * against. If any change, so does this, and the approval is refused. A deployment with no file hashes as
 * it always has.
 */
const valuesHash = (db: Database, d: Deployment) =>
  canonicalHash({
    version_id: d.version_id, trade: d.trade, interval: d.interval, values: fittedOf(d).values, sources: readSources(d.sources),
    ...(d.file == null ? {} : { file: JSON.parse(d.file), surface_hash: d.surface_hash }),
    ...(d.explore == null ? {} : { explore: JSON.parse(d.explore) }),
    lanes: laneMap(db, d.id),
  });

/** What the API hands back: the deployment, its values' sources, its lanes (6.9), and what approval checks. */
/** `orb_id` is kept for readers not yet lane-aware: the first lane's orb (6.9). */
export const deploymentView = (db: Database, d: Deployment) => ({
  ...d,
  orb_id: activeLanesOf(db, d.id)[0]?.orb_id ?? lanesOf(db, d.id)[0]?.orb_id ?? 0,
  sources: readSources(d.sources),
  values_hash: valuesHash(db, d),
  lanes: Object.fromEntries(lanesOf(db, d.id).map((l) => [l.connection, { orb_id: l.orb_id, source: readSources(d.sources)[`lane:${l.connection}`]?.source ?? "you" }])),
});

function getDeployment(db: Database, id: number): Deployment {
  const d = db.query("SELECT * FROM deployments WHERE id = ?").get(id);
  if (!d) throw new Refusal(404, `no deployment ${id}`);
  return DeploymentRow.parse(d);
}
export const readDeployment = (db: Database, id: number) => {
  const d = getDeployment(db, id);
  const pending = pendingUpgrade(db, id);
  const offer = upgradeOffer(db, d);
  return {
    ...deploymentView(db, d),
    ...(offer ? { upgrade: offer } : {}),
    ...(pending?.upgrade_version ? { pending_upgrade: { version: pending.upgrade_version, hash: pending.upgrade_hash } } : {}),
  };
};
/** Every deployment in a sector (or all of them), newest first. The dashboard and the archive dialog read this; one row per deployment, same view as the single read. */
export const listDeployments = (db: Database, opts: { sectorId?: number } = {}) => {
  const rows = (opts.sectorId === undefined
    ? db.query("SELECT id FROM deployments ORDER BY id DESC").all()
    : db.query("SELECT id FROM deployments WHERE sector_id = ? ORDER BY id DESC").all(opts.sectorId)) as { id: number }[];
  return rows.map(({ id }) => readDeployment(db, id));
};

// Approval is the human gate, and it authorizes exactly what you were shown (the old studio's
// rule: approving values that no longer exist would pin behaviour nobody reviewed).
export function approveDeployment(db: Database, id: number, shown: string) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (valuesHash(db, d) !== shown) throw new Refusal(409, `deployment ${id} isn't what you were shown; look at it again before approving`);
    if (d.state === "deployed") return deploymentView(db, d);
    if (d.state !== "awaiting_approval") throw new Refusal(409, `deployment ${id} is ${d.state}, so it can't be approved`);
    move(db, deploymentMachine, "deployments", id, "awaiting_approval", "deployed");
    return readDeployment(db, id);
  }).immediate();
}

/** No new entries. Exits and managers keep running, and bars it misses aren't replayed when it resumes. */
export function pauseDeployment(db: Database, id: number) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "paused") return deploymentView(db, d);
    if (d.state !== "deployed") throw new Refusal(409, `deployment ${id} is ${d.state}, so it can't be paused`);
    move(db, deploymentMachine, "deployments", id, "deployed", "paused");
    // composer/missions.9: a paused deployment's explorations end, unless something is in flight (D6).
    for (const m of openMissionsOf(db, id)) if (m.state === "exploring") closeExploration(db, m.id, { kind: "user" });
    return readDeployment(db, id);
  }).immediate();
}

export function resumeDeployment(db: Database, id: number) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "deployed") return deploymentView(db, d);
    if (d.state !== "paused") throw new Refusal(409, `deployment ${id} is ${d.state}, so it can't resume`);
    move(db, deploymentMachine, "deployments", id, "paused", "deployed");
    return readDeployment(db, id);
  }).immediate();
}

/**
 * Ends it. With something open and no choice made it asks, naming what's open, so a screen can draw
 * the question from the refusal. `close` is a standing order, which the sweep keeps trying.
 */
export function undeployDeployment(db: Database, id: number, close?: boolean) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "stopped") return deploymentView(db, d);
    if (!isOneOf(DEPLOYMENT_RUNNING, d.state) && d.state !== "winding_down") throw new Refusal(409, `deployment ${id} is ${d.state}; decline it instead`);
    const open = openMissionsOf(db, id);
    if (open.length && close === undefined && d.state !== "winding_down") {
      throw new Refusal(409, `deployment ${id} holds ${open.length} open mission(s). Close them now, or keep them until they exit by themselves?`, { open_missions: open, choices: [{ close: true }, { close: false }] });
    }
    if (d.state !== "winding_down" || close) windDown(db, id, close ? "flatten" : "reduce", close ? "you undeployed it, closing what it holds" : "you undeployed it, keeping what it holds until it exits", { kind: "user" });
    return readDeployment(db, id);
  }).immediate();
}

/** Running deployments that read this release: a file's connection naming this thread (a data or market room, or a tool), or (an old row) a need with nobody else publishing its topic. */
export function deploymentsReading(db: Database, manifest: Manifest, onOrb?: number): number[] {
  const topics = (manifest.capabilities.data?.topics ?? []).map((t) => t.name);
  const others = installedThreads(db).filter((r) => r.manifest.name !== manifest.name).flatMap((r) => (r.manifest.capabilities.data?.topics ?? []).map((t) => t.name));
  const running = rows(z.object({ id: z.number(), version_id: z.number(), file: z.string().nullable() }), db.query(`SELECT id, version_id, file FROM deployments WHERE state IN ${sqlList(DEPLOYMENT_RUNNING)}`).all());
  const onOrbLanes = onOrb === undefined ? null : new Set(rows(z.object({ deployment_id: z.number() }), db.query("SELECT DISTINCT deployment_id FROM deployment_lanes WHERE orb_id = ? AND stopped_at IS NULL").all(onOrb)).map((l) => l.deployment_id));
  // A strategy file reads a thread through any connection naming it (10.1e, Master ruling 2026-11-24): a data room
  // `data.<thread>.…`, a market room `market.<thread>.…`, or a tool `<thread>.<tool>`. No other thread stands in for it.
  const name = manifest.name;
  const readsThis = (file: string) => {
    try {
      const conns = z.object({ connections: z.record(z.string(), z.looseObject({ room: z.string().optional(), function: z.string().optional() })).default({}) }).parse(JSON.parse(file)).connections;
      return Object.values(conns).some((c) => !!c.room?.startsWith(`data.${name}.`) || !!c.room?.startsWith(`market.${name}.`) || !!c.function?.startsWith(`${name}.`));
    } catch {
      return false;
    }
  };
  return running
    .filter((d) => onOrbLanes === null || onOrbLanes.has(d.id))
    .filter((d) => (d.file !== null ? readsThis(d.file) : topics.length > 0 && Object.values(readVersion(db, d.version_id)?.needs ?? {}).some((n) => n.data && topics.includes(n.data) && !others.includes(n.data))))
    .map((d) => d.id);
}

export function declineDeployment(db: Database, id: number) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "stopped") return deploymentView(db, d);
    if (d.state !== "awaiting_approval") throw new Refusal(409, `deployment ${id} is ${d.state}; undeploy it instead`);
    move(db, deploymentMachine, "deployments", id, "awaiting_approval", "stopped");
    for (const t of [Date.now() - 86_400_000, Date.now()]) { try { writeExpectationReport(db, id, t); } catch { /* best-effort */ } }
    return readDeployment(db, id);
  }).immediate();
}

/** What a deployment's values make of its blocks, and whether the orb can give what they need. */
export async function fitDeployment(db: Database, c: { version_id: number; sector_id?: number; orb_id?: number; lanes?: Record<string, number>; file?: string; values?: Values; interval?: string }): Promise<Fitted | null> {
  const version = readVersion(db, c.version_id);
  if (!version) return null; // createDeployment says so, by name
  const stated = namedValues(version.defaults);
  for (const name of Object.keys(c.values ?? {})) if (!(name in stated)) throw new Refusal(400, `this template states no value called ${name}`);
  const values = { ...stated, ...c.values };
  // With the composer run in place (6.10a), the blocks a version carries are a plain record,
  // not something a checker stamps. The fit reads them as saved.
  const blocks = version.blocks;
  const entry = version.entry;
  // 6.9: every named lane's orb is fitted; main's single-orb request fits its orb; a sector-only
  // request (the legacy path) fits the lane that resolveLanes would name for it, so needs are still checked.
  const laneOrbs = (sector: number | undefined, file: string, picked: Record<string, number>) => Object.values(resolveLanes(db, sector ?? -1, file, picked).lanes);
  const fittedOrbs = c.lanes !== undefined
    ? laneOrbs(c.sector_id ?? (db.query("SELECT sector_id FROM orbs WHERE id = ?").get(c.orb_id!) as { sector_id: number } | null)?.sector_id ?? -1, c.file ?? "", c.lanes)
    : c.orb_id !== undefined ? [c.orb_id]
    : c.sector_id !== undefined ? laneOrbs(c.sector_id, c.file ?? "", {})
    : [];
  // What each block reads, by the converter's own scan: since 6.10a a saved block carries no reads, so the match would
  // see none (concepts/strategies.mdx, "Every connection is met": what nothing meets is refused, by name). A bar read
  // that names no interval reads the deployment's own.
  const interval = c.interval ?? version.defaults.interval ?? "1m";
  const reading = blocks.map((b) => ({ name: b.name, reads: readsOfCode(b.code, b.kind, values, interval) }));
  const levels = [entry.stop, entry.target].flatMap((code, i) => (code ? readsOfCode(code, i ? "target" : "stop", values, interval) : []));
  for (const orbId of fittedOrbs) if (db.query("SELECT 1 FROM orbs WHERE id = ?").get(orbId)) matchAtDeploy(reading, { ...entry, reads: levels }, version.needs, worldOf(db, orbId));
  return { values, warm_up: warmUpOf(blocks, entry), reads: [...blocks.flatMap((b) => b.reads ?? []), ...(entry.reads ?? [])] };
}

/** What a sector offers an orb's strategies: its trading thread's market and orders, and every installed data thread. */
function worldOf(db: Database, orbId: number): World {
  const thread = (() => {
    try {
      return threadFor(db, orbId, "trade");
    } catch {
      return null;
    }
  })();
  const manifest = thread ? (byHash(db, thread.release_hash)?.manifest ?? null) : null;
  return { market: manifest, trade: manifest?.capabilities.trade ?? null, dataThreads: installedThreads(db).map((r) => r.manifest) };
}

/** A trade a strategy can open with, read through its mode, or a 400 saying why not. */
function openable(raw: unknown): ReadTrade {
  let trade: ReadTrade;
  try {
    trade = readTrade(raw);
  } catch (error) {
    if (error instanceof TradeRefused) throw new Refusal(400, error.message);
    throw error;
  }
  const why = trade.mode.openProblem(trade.ticket);
  if (why) throw new Refusal(400, why);
  return trade;
}

/** A deployment's own `explore` (build plan 7.1, deployments.mdx): `"once"` or a duration, or nothing. Refused by name if it is neither. */
const Explore = z.union([z.literal("once"), z.strictObject({ every: z.string().regex(/^[1-9][0-9]*[smhdw]$/) })]);
function exploreOf(raw: unknown): unknown {
  if (raw === undefined) return null;
  const answer = Explore.safeParse(raw);
  if (!answer.success) throw new Refusal(400, `explore must be "once", or {"every": "30s"} with one whole number of s, m, h, d or w`);
  return answer.data;
}

// ── Strategy-file open values (7.2a): those a user or the scout fills before deploy (connections.mdx).
/** A strategy file's `open` value connections, by name, each with its JSON Schema. */
export function openValuesOfFile(file: string): { name: string; schema: Record<string, unknown> }[] {
  let doc: { connections?: Record<string, { value?: unknown; set_by?: unknown }> };
  try {
    doc = JSON.parse(file);
  } catch {
    return []; // an unparseable file is refused by the check, never here
  }
  return Object.entries(doc.connections ?? {})
    // The instrument's tick is fitted by the host from the venue, never proposed (composer/store.ts TICK, TICK_PLACES).
    .filter(([name, k]) => k?.set_by === "open" && typeof k?.value === "object" && k?.value !== null && name !== "instrument_tick" && name !== "instrument_tick_places")
    .map(([name, k]) => ({ name, schema: k.value as Record<string, unknown> }));
}

/** A scout's value against its connection's JSON Schema and range (deployments.mdx rule 3): refused, never clamped. */
function checkValueAgainstSchema(name: string, schema: Record<string, unknown>, value: number): void {
  const refuse = (why: string) => { throw new Refusal(400, `${name} ${value} is outside its range: ${why}`); };
  if (schema.type === "number" && typeof value !== "number") refuse("not a number");
  const minimum = schema.minimum;
  const exclMin = schema.exclusiveMinimum;
  if (typeof exclMin === "number" && value <= exclMin) refuse(`exclusiveMinimum ${exclMin}`);
  else if (exclMin === true && typeof minimum === "number" && value <= minimum) refuse(`exclusiveMinimum ${minimum}`);
  else if (typeof minimum === "number" && value < minimum) refuse(`minimum ${minimum}`);
  const maximum = schema.maximum;
  const exclMax = schema.exclusiveMaximum;
  if (typeof exclMax === "number" && value >= exclMax) refuse(`exclusiveMaximum ${exclMax}`);
  else if (exclMax === true && typeof maximum === "number" && value >= maximum) refuse(`exclusiveMaximum ${maximum}`);
  else if (typeof maximum === "number" && value > maximum) refuse(`maximum ${maximum}`);
}

/**
 * Each value comes from the first place that has it: what you said, then what the template
 * states. Fitting (build plan 7.2a): when something is missing and a model is set, the deployment
 * waits in `fitting`, with its trade and interval unset, while the scout proposes each one. With no
 * model set, missing values are refused by name, as always.
 */
export function existingDeployment(db: Database, commandId: string, hash: string) {
  const seenRow = db.query("SELECT * FROM deployments WHERE command_id = ?").get(commandId);
  if (!seenRow) return null;
  if (z.object({ command_hash: z.string() }).parse(seenRow).command_hash !== hash) throw new Refusal(409, `command ${commandId} already made a different deployment`);
  return DeploymentRow.parse(seenRow);
}

export function createDeployment(
  db: Database,
  c: { command_id: string; version_id: number; sector_id?: number; orb_id?: number; lanes?: Record<string, number>; trade?: unknown; interval?: string; values?: Values; file?: string; explore?: unknown },
  fitted: Fitted | null = null,
  opts: { modelReady?: boolean; ask?: string } = {}
) {
  const explore = exploreOf(c.explore);
  const hash = canonicalHash(c);
  const seen = existingDeployment(db, c.command_id, hash);
  if (seen) return { created: false, deployment: deploymentView(db, seen) };
  // A deployment of a template that is a file runs that file when the request names none (10.1e, Q2).
  if (c.file === undefined) {
    const own = fileOfVersion(db, c.version_id);
    if (own !== null) c = { ...c, file: own };
  }
  const version = readVersion(db, c.version_id);
  if (!version) throw new Refusal(404, `no template version ${c.version_id}`);
  const tid = db.query("SELECT template_id FROM template_versions WHERE id = ?").get(c.version_id) as { template_id: number } | null;
  // A draft yields no entry or no exit: there is nothing safe to deploy (7.3), with or without a file.
  if (tid && templateState(db, tid.template_id) === "draft") throw new Refusal(400, `template ${tid.template_id} is still a draft: it has no entry or no exit yet`);
  const defaults = version.defaults;
  // A strategy file fits on its `open` values (7.2a): each user-supplied value is checked against
  // its connection's schema and range below, refused never clamped, and persisted as fitted with source you.
  const fileOpen = c.file === undefined ? [] : openValuesOfFile(c.file);
  if (c.file !== undefined) {
    for (const [name, value] of Object.entries(c.values ?? {})) {
      const conn = fileOpen.find((o) => o.name === name);
      if (!conn) throw new Refusal(400, `this strategy has no open value called ${name}`);
      checkValueAgainstSchema(name, conn.schema, value);
    }
  }
  // An `open` value nobody gave takes the file's own default, sourced `template` (deployments.mdx rule 3).
  const fileValues = c.file === undefined ? {} : { ...openDefaultsOfFile(c.file), ...(c.values ?? {}) };
  const effectiveFitted: Fitted | null = c.file === undefined || (fitted === null && Object.keys(fileValues).length === 0)
    ? fitted
    : { values: { ...fitted?.values, ...fileValues }, warm_up: fitted?.warm_up ?? 0, reads: fitted?.reads ?? [] };
  const sources: ValueSources = {};
  for (const name of Object.keys(effectiveFitted?.values ?? {})) sources[name] = c.values?.[name] !== undefined ? { source: "you" } : { source: "template" };
  const pick = <T>(name: string, yours: T | undefined, template: T | undefined): T | undefined => {
    if (yours !== undefined) sources[name] = { source: "you" };
    else if (template !== undefined) sources[name] = { source: "template" };
    return yours ?? template;
  };
  const asked = pick("trade", c.trade, defaults.trade);
  const interval = pick("interval", c.interval, defaults.interval);
  const trade = asked === undefined ? null : openable(asked);
  if (trade && defaults.assets && !defaults.assets.some((a) => sameAssets(a, trade.ticket.assets))) throw new Refusal(400, `the template trades only ${defaults.assets.map(assetsText).join(", ")}`);
  // Something missing and a model set: the deployment enters fitting instead of being refused.
  // A strategy file fits on its `open` values, not on the legacy trade/interval (7.2a):
  // with a file, trade/interval are optional and unrelated to fitting.
  // A malformed strategy file is refused with 400, not a 500 (6.9 F3).
  if (c.file !== undefined) {
    try { JSON.parse(c.file); } catch (error) { throw new Refusal(400, `the strategy file is not json: ${(error as Error).message}`); }
  }
  const openMissing = c.file === undefined ? [] : fileOpen.filter((o) => effectiveFitted?.values[o.name] === undefined).map((o) => o.name);
  const missingLanes = c.file === undefined && (asked === undefined || interval === undefined);
  const fitting = !!opts.modelReady && (missingLanes || openMissing.length > 0);
  if (!fitting && (missingLanes || openMissing.length > 0)) {
    const missing = [
      c.file === undefined && asked === undefined && (defaults.assets ? `trade (on one of ${defaults.assets.map(assetsText).join(", ")})` : "trade"),
      c.file === undefined && interval === undefined && "interval",
      ...openMissing,
    ].filter(Boolean);
    throw new Refusal(400, `the template doesn't state ${missing.join(", ")}, so give ${missing.length > 1 ? "them" : "it"}`);
  }
  // The orb, when the request names one (7.2a), and the sector: stated by the request
  // (6.9, which is how its lanes resolve), or taken from the orb.
  const orb = c.orb_id !== undefined ? (db.query("SELECT sector_id, state FROM orbs WHERE id = ?").get(c.orb_id) as { sector_id: number; state: string } | null) : null;
  if (c.orb_id !== undefined) {
    if (!orb) throw new Refusal(404, `no orb ${c.orb_id}`);
    if (orb.state !== "connected") throw new Refusal(409, `orb ${c.orb_id} is ${orb.state}`);
  }
  let sectorId = c.sector_id ?? orb?.sector_id;
  if (c.sector_id !== undefined) {
    const sector = db.query("SELECT state FROM sectors WHERE id = ?").get(c.sector_id) as { state: string } | null;
    if (!sector) throw new Refusal(404, `no sector ${c.sector_id}`);
    if (sector.state !== "active") throw new Refusal(409, `sector ${c.sector_id} is ${sector.state}; nothing deploys there`);
  }
  if (interval !== undefined) checkInterval(interval);
  // Lanes (6.9): named ones resolve against the sector; unnamed ones sit on the deployment's own orb,
  // or — with neither a name nor an orb given — on the one orb the sector offers (chosen for you).
  // The orb shorthand (c.orb_id instead of lanes) resolves too: every trade connection in the file
  // is named with that orb, so each one gets its meetsLane check — a shared orb that doesn't meet a
  // file trade connection is refused, and it must be in the deployment's sector (6.9 review F4).
  let laneList: [string, number][];
  if (c.lanes !== undefined || sectorId !== undefined) {
    if (sectorId === undefined) throw new Refusal(400, "lanes name orbs in a sector: give the sector too");
    const requested: Record<string, number> = { ...(c.lanes ?? {}) };
    if (c.orb_id !== undefined) {
      const names = fileConnNames(c.file);
      if (names.length === 0) requested.trade = c.orb_id;
      else for (const name of names) requested[name] = c.orb_id;
    }
    const resolved = resolveLanes(db, sectorId, c.file ?? "", requested);
    laneList = Object.entries(resolved.lanes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    // A lane the request named is sourced; one the resolver filled is chosen. In the orb shorthand the
    // orb is the deployment's own orb, and an explicit lane set says so itself (7.2a sources contract).
    for (const [connection, source] of Object.entries(resolved.sources)) {
      if (c.lanes?.[connection] !== undefined || source === "chosen") sources[`lane:${connection}`] = { source: source as "you" | "chosen" };
    }
  } else {
    throw new Refusal(400, "which orb does this deployment trade through?");
  }
  // A strategy file is checked against the exact installed surface before it is stored. A file
  // the surface refuses is refused with the check's error, and nothing is stored (build plan 6.8b, Q3).
  let program: { file: string; surface: string; surface_hash: string } | null = null;
  if (c.file !== undefined) {
    const { surface, surface_hash } = installedSurface(db);
    const answer = CheckAnswer.parse(composerCheck(c.file, surface));
    if (answer.passed !== true) throw new Refusal(400, answer.refusals?.[0]?.reason ?? "the strategy file failed its check");
    // What the surface can't say: each room is served on the orbs this deployment runs on (10.1e).
    const unmet = meetsRooms(db, c.file, [...new Set(laneList.map(([, orb]) => orb))]);
    if (unmet) throw new Refusal(400, unmet);
    program = { file: c.file, surface, surface_hash };
  }
  return db.transaction(() => {
    const deployment = db
      .query(
        `INSERT INTO deployments (sector_id, version_id, trade, interval, state, sources, fitted, file, surface, surface_hash, explore, command_id, command_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
      )
      .get(sectorId!, c.version_id, trade ? JSON.stringify(trade.json) : null, interval ?? null, fitting ? "fitting" : "awaiting_approval", JSON.stringify(sources), effectiveFitted ? JSON.stringify(effectiveFitted) : null, program?.file ?? null, program?.surface ?? null, program?.surface_hash ?? null, explore === null ? null : JSON.stringify(explore), c.command_id, hash, Date.now()) as Record<string, unknown>;
    for (const [connection, orb_id] of laneList) db.query("INSERT INTO deployment_lanes (deployment_id, connection, orb_id) VALUES (?, ?, ?)").run(deployment.id as number, connection, orb_id);
    if (fitting) {
      // Your words first: the first entry of an ask-created deployment is the ask itself.
      if (opts.ask) append(db, { sector_id: sectorId!, mission_id: null, deployment_id: deployment.id as number, type: "chat", by: { kind: "user" }, content: { text: opts.ask } });
      append(db, { sector_id: sectorId!, mission_id: null, deployment_id: deployment.id as number, type: "deployment.fitting", by: { kind: "host" }, content: { missing: [c.file === undefined && asked === undefined ? "trade" : null, c.file === undefined && interval === undefined ? "interval" : null, ...openMissing].filter((m) => m) } });    }
    return { created: true, deployment: deploymentView(db, DeploymentRow.parse(deployment)) };
  })();
}

// ── 7.2a: the scout's work before approval. `agentix.deploy` proposes the trade, the interval and
// named values; anything refused goes back to the scout for a retry, never clamped. When everything
// is set the deployment moves to awaiting_approval and nothing runs until you say so.

/** One trade you asked for: a probe that fires once, an auto_exit that never does, no values stated for you. */
const ONE_TRADE_BLOCKS: Block[] = [
  { kind: "probe", name: "entry", code: "true", hash: canonicalHash({ kind: "probe", code: "true" }), warm_up: 1 },
  { kind: "auto_exit", name: "exit", code: "false", hash: canonicalHash({ kind: "auto_exit", code: "false" }), warm_up: 1 },
];

/** The one-trade template, made once and reused by every ask: the asks deploy the file, saved under it once. */
function oneTradeTemplate(db: Database) {
  const t = createTemplate(db, { command_id: "one-trade-7.2a-v1", name: "one-trade", blocks: ONE_TRADE_BLOCKS });
  const seen = db.query("SELECT id FROM template_versions WHERE template_id = ? AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get(t.template.id) as { id: number } | null;
  if (seen) return { ...t.template, version_id: seen.id };
  const saved = saveStrategyVersionNow(db, t.template.id, readFileSync(new URL("../../../templates/one-trade.json", import.meta.url), "utf8"));
  return { ...t.template, version_id: saved.id };
}

/**
 * A trade you ask for, in your own words. One trade, in the one-trade file, with no open values stated for you:
 * the deployment enters fitting and the scout proposes them. With no model set, it is refused by name.
 */
export function createFromAsk(db: Database, c: { command_id: string; orb_id: number; ask: string }, opts: { modelReady?: boolean } = {}) {
  if (!opts.modelReady) throw new Refusal(400, "the template doesn't state qty, trigger, so give them");
  const t = oneTradeTemplate(db);
  const file = readFileSync(new URL("../../../templates/one-trade.json", import.meta.url), "utf8");
  return createDeployment(db, { command_id: c.command_id, version_id: t.version_id, orb_id: c.orb_id, file, explore: "once" }, null, { modelReady: true, ask: c.ask });
}

export async function proposeDeploy(
  db: Database,
  c: { deployment_id: number; trade?: unknown; interval?: string; values?: Values; reason: string }
) {
  const d = getDeployment(db, c.deployment_id);
  if (d.state !== "fitting") throw new Refusal(409, `deployment ${c.deployment_id} is ${d.state}; say what to change in a chat instead`);
  const version = readVersion(db, d.version_id)!;
  const values = { ...fittedOf(d).values, ...c.values };
  // A strategy file's values are its `open` connections (deployments.mdx rule 3): each is checked against
  // its schema and range, refused never clamped. A file version states no defaults, so its values never go
  // through fitDeployment's named check; they are stored as fitted, which values_hash pins.
  const openConns = d.file ? openValuesOfFile(d.file) : [];
  let fitted: Fitted | null;
  if (openConns.length) {
    for (const [name, value] of Object.entries(c.values ?? {})) {
      const conn = openConns.find((o) => o.name === name);
      if (!conn) throw new Refusal(400, `this strategy has no open value called ${name}`);
      checkValueAgainstSchema(name, conn.schema, value);
    }
    fitted = { values, warm_up: 0, reads: [] };
  } else {
    fitted = await fitDeployment(db, { version_id: d.version_id, orb_id: lanesOf(db, c.deployment_id)[0]?.orb_id ?? 0, values, ...(d.interval ? { interval: d.interval } : {}) });
  }
  const one = c.trade !== undefined ? openable(c.trade) : null;
  if (one && version.defaults.assets && !version.defaults.assets.some((a) => sameAssets(a, one.ticket.assets))) throw new Refusal(400, `the template trades only ${version.defaults.assets.map(assetsText).join(", ")}`);
  const interval = c.interval ?? d.interval ?? undefined;
  if (interval !== undefined) checkInterval(interval);
  const missing = openConns.length ? openConns.filter((o) => !(o.name in values)).map((o) => o.name) : [one || d.trade ? null : "trade", interval ? null : "interval"].filter((m) => m);
  const tradeJson = one ? JSON.stringify(one.json) : d.trade ? JSON.stringify(d.trade) : null;
  return db.transaction(() => {
    const d2 = getDeployment(db, c.deployment_id);
    if (d2.state !== "fitting") throw new Refusal(409, `deployment ${c.deployment_id} is ${d2.state}; say what to change in a chat instead`);
    const sources = readSources(d2.sources);
    if (c.trade !== undefined) sources.trade = { source: "scout", reason: c.reason };
    if (c.interval !== undefined) sources.interval = { source: "scout", reason: c.reason };
    for (const name of Object.keys(c.values ?? {})) sources[name] = { source: "scout", reason: c.reason };
    db.query("UPDATE deployments SET trade = ?, interval = ?, sources = ?, fitted = ? WHERE id = ?").run(tradeJson, interval ?? null, JSON.stringify(sources), fitted ? JSON.stringify(fitted) : null, c.deployment_id);
    if (!missing.length) {
      move(db, deploymentMachine, "deployments", c.deployment_id, "fitting", "awaiting_approval");
      const view = readDeployment(db, c.deployment_id);
      append(db, { sector_id: d2.sector_id, mission_id: null, deployment_id: c.deployment_id, type: "deployment.fitted", by: { kind: "host" }, content: { values, sources: view.sources } });
    }
    return readDeployment(db, c.deployment_id);
  }).immediate();
}

/**
 * Your words to the scout about one deployment. While one is awaiting approval, saying what to
 * change puts it back into fitting; any other state is refused.
 */
export function deploymentChat(db: Database, c: { deployment_id: number; text: string }) {
  return db.transaction(() => {
    const d = getDeployment(db, c.deployment_id);
    if (!isOneOf(DEPLOYMENT_CHATABLE, d.state)) throw new Refusal(409, `deployment ${c.deployment_id} is ${d.state}, so there's nothing to change`);
    const seq = append(db, { sector_id: d.sector_id, mission_id: null, deployment_id: d.id, type: "chat", by: { kind: "user" }, content: { text: c.text } });
    if (d.state === "awaiting_approval") move(db, deploymentMachine, "deployments", d.id, "awaiting_approval", "fitting");
    return { seq };
  }).immediate();
}

/** Decision 33: how long a deployment may fit before the host stops it, naming what was missing. */
export const FITTING_MS = 120_000;

/** Deployments currently fitting, as the scout's waking list reads them. */
export type FittingDeployment = { id: number; sector_id: number; created_at: number };
export const fittingDeployments = (db: Database): FittingDeployment[] =>
  rows(z.object({ id: z.number(), sector_id: z.number(), created_at: z.number() }), db.query("SELECT id, sector_id, created_at FROM deployments WHERE state = 'fitting' ORDER BY created_at").all());

/** When the deployment last entered fitting: the latest `deployment.fitting` or `chat` entry for it (7.2a). The deadline runs from here, so a wait in `awaiting_approval` never eats it (review finding 1). Falls back to `created_at` with no such entry. */
export function fittingSinceMs(db: Database, id: number): number | null {
  const e = db.query("SELECT at FROM journal WHERE deployment_id = ? AND type IN ('deployment.fitting', 'chat') ORDER BY seq DESC LIMIT 1").get(id) as { at: number } | null;
  if (e) return e.at;
  const row = db.query("SELECT created_at FROM deployments WHERE id = ?").get(id) as { created_at: number } | null;
  return row?.created_at ?? null;
}

/**
 * After FITTING_MS with no proposal, stops the deployment and says what was missing (the machine's
 * fitting → stopped move). Returns whether it stopped anything.
 */
/** What's still missing on a fitting deployment: legacy lanes, or a file's open values (7.2a). */
const fittingMissing = (d: Deployment): string[] => {
  if (d.file) {
    const have = fittedOf(d).values;
    return openValuesOfFile(d.file).filter((o) => have[o.name] === undefined).map((o) => o.name);
  }
  return [d.trade ? null : "trade", d.interval ? null : "interval"].filter((m) => m) as string[];
};
export function stopFittingIfTimedOut(db: Database, id: number, nowMs: number, timeoutMs: number = FITTING_MS) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state !== "fitting") return false;
    const since = fittingSinceMs(db, id);
    if (since === null || nowMs - since < timeoutMs) return false;
    const missing = fittingMissing(d);
    append(db, { sector_id: d.sector_id, mission_id: null, deployment_id: d.id, type: "deployment.refused", by: { kind: "host" }, content: { missing, reason: `no proposal in ${Math.round(timeoutMs / 1000)} seconds` } });
    move(db, deploymentMachine, "deployments", d.id, "fitting", "stopped");
    for (const t of [Date.now() - 86_400_000, Date.now()]) { try { writeExpectationReport(db, d.id, t); } catch { /* best-effort */ } }
    return true;
  }).immediate();
}

/** The host's stop-out for a fitting that failed for another reason: refused, naming what's missing. */
export function refuseFitting(db: Database, id: number, reason: string) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state !== "fitting") return false;
    const missing = fittingMissing(d);
    append(db, { sector_id: d.sector_id, mission_id: null, deployment_id: d.id, type: "deployment.refused", by: { kind: "host" }, content: { missing, reason } });
    move(db, deploymentMachine, "deployments", d.id, "fitting", "stopped");
    for (const t of [Date.now() - 86_400_000, Date.now()]) { try { writeExpectationReport(db, d.id, t); } catch { /* best-effort */ } }
    return true;
  }).immediate();
}


// ── 7.2b: the scout writes a change to a template. A proposal is a journal entry, never a save
// (strategy-file rules 11-12): the host applies the RFC 6902 patch, runs check(file, surface) on the
// result, and journals template.proposed with check's answer. Approving saves the proposed file as
// one new immutable template version, only if check passed and the base is still the newest.


const FileVersion = z.object({ id: z.number(), template_id: z.number(), hash: z.string(), file: z.string().nullable() });
type FileVersion = z.infer<typeof FileVersion>;

/** The newest version of a template that is a strategy file, if any (strategy-file rule 12's "newest"). */
function newestFileVersion(db: Database, templateId: number): FileVersion | null {
  const v = row(FileVersion, db.query("SELECT id, template_id, hash, file FROM template_versions WHERE template_id = ? AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get(templateId));
  return v && v.file ? v : null;
}

/** What composer_check answers, read the way the host reads it: passed with names and the saved file, or refusals. */
const CheckOut = z.looseObject({
  passed: z.unknown().optional(),
  names: z.unknown().optional(),
  file: z.unknown().optional(),
  refusals: z.array(z.looseObject({ block: z.unknown().optional(), pointer: z.string().optional(), reason: z.string().optional() })).optional(),
});

/** The file check saves, as a string: check returns it as an object, with the scout, journal and mission connections written in. */
function savedFileOf(answer: z.infer<typeof CheckOut>): string | null {
  const f = answer.file;
  if (typeof f === "string") return f;
  if (f && typeof f === "object") return JSON.stringify(f);
  return null;
}

/** check's answer as the proposal's schema states it: refusals by block number, and nothing else. */
function journalCheck(answer: z.infer<typeof CheckOut>) {
  if (answer.passed === true) return { passed: true as const, names: (answer.names ?? {}) as Record<string, unknown> };
  return {
    passed: false as const,
    refusals: (answer.refusals ?? []).map((r) => ({ block: typeof r.block === "string" ? r.block : null, pointer: r.pointer ?? "", reason: r.reason ?? "refused" })),
  };
}

/** Applies an RFC 6902 patch to a copy of the base file. A patch that does not apply is refused to the caller. */
function applyJsonPatch(base: unknown, patch: unknown[]): unknown {
  try {
    return applyPatch(JSON.parse(JSON.stringify(base)), patch as never).newDocument;
  } catch (error) {
    throw new Refusal(400, `the patch does not apply: ${(error as Error).message}`);
  }
}

/**
 * Saves a strategy file as a new version of its template (build plan 7.2b): checked against the installed
 * surface, storing the file check saved, hashed by that file. Reflex rows stay reflex rows; a file row is
 * what a proposal applies to and what an upgrade takes.
 */
export function saveStrategyVersion(db: Database, templateId: number, file: string) {
  return db.transaction(() => saveStrategyVersionNow(db, templateId, file)).immediate();
}

/** The insert inside saveStrategyVersion, without its own transaction, for callers already in one. */
export function saveStrategyVersionNow(db: Database, templateId: number, file: string) {
  if (!db.query("SELECT 1 FROM templates WHERE id = ?").get(templateId)) throw new Refusal(404, `no template ${templateId}`);
  const { surface } = installedSurface(db);
  const answer = CheckOut.parse(composerCheck(file, surface));
  if (answer.passed !== true) throw new Refusal(400, answer.refusals?.[0]?.reason ?? "the strategy file failed its check");
  const saved = savedFileOf(answer);
  if (!saved) throw new Refusal(400, "the strategy file failed its check");
  const hash = canonicalHash(JSON.parse(saved));
  const v = db
    .query("INSERT INTO template_versions (template_id, hash, blocks, defaults, entry, needs, file, created_at) VALUES (?, ?, '[]', '{}', NULL, NULL, ?, ?) RETURNING id")
    .get(templateId, hash, saved, Date.now()) as { id: number };
  return { id: v.id, hash, file: saved };
}

/**
 * The scout's tool `agentix.propose` (strategy-file rule 11): applies the patch to the base version's file,
 * runs check on the result, and journals template.proposed. Nothing is saved as a template version.
 */
export function proposeTemplateChange(db: Database, c: { sector_id: number; template_version: string; patch: unknown[]; evidence?: number[] }) {
  return db.transaction(() => {
    const base = row(FileVersion, db.query("SELECT id, template_id, hash, file FROM template_versions WHERE hash = ? AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get(c.template_version));
    if (!base?.file) throw new Refusal(404, `no strategy file for version ${c.template_version}`);
    const patched = applyJsonPatch(JSON.parse(base.file), c.patch);
    const { surface } = installedSurface(db);
    const answer = CheckOut.parse(composerCheck(JSON.stringify(patched), surface));
    const check = journalCheck(answer);
    const hash = check.passed ? canonicalHash(JSON.parse(savedFileOf(answer) ?? JSON.stringify(patched))) : canonicalHash(patched);
    const seq = append(db, {
      sector_id: c.sector_id,
      mission_id: null,
      type: "template.proposed",
      by: { kind: "host" },
      content: { base_version: base.hash, patch: c.patch, hash, check, ...(c.evidence ? { evidence: c.evidence } : {}) },
    });
    const entry = row(z.object({ id: z.number() }), db.query("SELECT id FROM journal WHERE sector_id = ? AND seq = ?").get(c.sector_id, seq))!;
    return { id: entry.id, seq, hash, check };
  }).immediate();
}

const ProposalContent = z.looseObject({
  base_version: z.string(),
  patch: z.array(z.unknown()),
  hash: z.string(),
  check: z.looseObject({ passed: z.boolean(), refusals: z.array(z.looseObject({ reason: z.string().optional() })).optional() }),
});

/** A proposal entry, read back from the journal, or null when the id names no proposal. */
function proposalEntry(db: Database, entryId: number) {
  const r = db.query("SELECT id, sector_id, type, content FROM journal WHERE id = ?").get(entryId) as { id: number; sector_id: number; type: string; content: string } | null;
  if (!r || r.type !== "template.proposed") return null;
  return { id: r.id, sector_id: r.sector_id, ...ProposalContent.parse(JSON.parse(r.content)) };
}

/** A proposal decides once: the journal is append-only, so a decided proposal stays decided. */
function decided(db: Database, entryId: number, sectorId: number): boolean {
  return (
    (db.query("SELECT 1 FROM journal WHERE sector_id = ? AND type IN ('template.approved', 'template.rejected') AND json_extract(content, '$.proposal_id') = ? LIMIT 1").get(sectorId, entryId) as unknown) !== null
  );
}

/**
 * Saves the proposed file as a new template version, only if check passed and the base version is still the
 * newest (strategy-file rule 12). The file is checked again, and the saved hash must be the journaled one.
 */
export function approveProposal(db: Database, entryId: number) {
  return db.transaction(() => {
    const entry = proposalEntry(db, entryId);
    if (!entry) throw new Refusal(404, `no proposal ${entryId}`);
    if (decided(db, entryId, entry.sector_id)) throw new Refusal(409, `proposal ${entryId} is already decided`);
    if (!entry.check.passed) throw new Refusal(409, `proposal ${entryId} didn't pass check: ${entry.check.refusals?.[0]?.reason ?? "refused"}`);
    const base = row(FileVersion, db.query("SELECT id, template_id, hash, file FROM template_versions WHERE hash = ? AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get(entry.base_version));
    if (!base?.file) throw new Refusal(404, `no strategy file for version ${entry.base_version}`);
    const newest = newestFileVersion(db, base.template_id);
    if (!newest || newest.hash !== entry.base_version) throw new Refusal(409, "someone changed it since: this proposal's base is no longer the newest version");
    const patched = applyJsonPatch(JSON.parse(base.file), entry.patch);
    const { surface } = installedSurface(db);
    const answer = CheckOut.parse(composerCheck(JSON.stringify(patched), surface));
    if (answer.passed !== true) throw new Refusal(409, `proposal ${entryId} doesn't pass check now: ${answer.refusals?.[0]?.reason ?? "refused"}`);
    const saved = savedFileOf(answer);
    if (!saved) throw new Refusal(409, `proposal ${entryId} doesn't pass check now`);
    // The second check binds what runs to what was proposed: a different file is a different proposal.
    if (canonicalHash(JSON.parse(saved)) !== entry.hash) throw new Refusal(409, `proposal ${entryId} changed since it was written; look at it again`);
    const version = saveStrategyVersionNow(db, base.template_id, saved);
    append(db, { sector_id: entry.sector_id, mission_id: null, type: "template.approved", by: { kind: "user" }, content: { proposal_id: entryId, version: version.hash, hash: version.hash } });
    return version;
  }).immediate();
}

/** Turns a proposal down. Nothing is deleted; the journal is append-only. */
export function rejectProposal(db: Database, entryId: number) {
  return db.transaction(() => {
    const entry = proposalEntry(db, entryId);
    if (!entry) throw new Refusal(404, `no proposal ${entryId}`);
    if (decided(db, entryId, entry.sector_id)) throw new Refusal(409, `proposal ${entryId} is already decided`);
    append(db, { sector_id: entry.sector_id, mission_id: null, type: "template.rejected", by: { kind: "user" }, content: { proposal_id: entryId } });
    return { ok: true as const, proposal_id: entryId };
  }).immediate();
}

/** The pending upgrade on a deployment, if one is held (build plan 7.2b). */
function pendingUpgrade(db: Database, id: number) {
  return row(z.object({ upgrade_version: z.string().nullable(), upgrade_hash: z.string().nullable() }), db.query("SELECT upgrade_version, upgrade_hash FROM deployments WHERE id = ?").get(id));
}

/** The upgrade a deployment is offered: its template's newest strategy file, when that is newer than the file it runs (deployments' upgrade field). */
function upgradeOffer(db: Database, d: Deployment) {
  if (!d.file) return undefined;
  const v = row(FileVersion, db.query("SELECT id, template_id, hash, file FROM template_versions WHERE id = ?").get(d.version_id));
  if (!v) return undefined;
  const newest = newestFileVersion(db, v.template_id);
  if (!newest || newest.hash === canonicalHash(JSON.parse(d.file))) return undefined;
  return { version: newest.hash, hash: newest.hash };
}

/** 6.9 review F5: the upgraded file's trade connections must be served by active lanes that meet them.
 * Run at hold AND at approve: archiving an orb or changing a trade thread between the two must be caught. */
function assertUpgradeLanes(db: Database, d: Deployment, file: string | null) {
  if (!file) return;
  const reqs = orderRequirementsOf(file);
  for (const [conn, c] of Object.entries(tradeConnectionsOf(file))) {
    const laneOrb = activeLanesOf(db, d.id).find((l) => l.connection === conn)?.orb_id;
    if (laneOrb === undefined) throw new Refusal(409, `the new version needs lane ${conn}, but this deployment has no active lane for it`);
    const why = meetsLane(db, d.sector_id, conn, c, reqs.get(conn) ?? { types: new Set<OrderType>(), brackets: false }, laneOrb);
    if (why) throw new Refusal(409, why);
  }
}

/**
 * Holds the new version and the deployment's values as a pending upgrade (deployments rule 6: an upgrade is
 * approved like a deployment). The deployment's state doesn't move; new missions still run the old version
 * until the upgrade is approved.
 */
export function holdUpgrade(db: Database, id: number, version?: string) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state !== "deployed") throw new Refusal(409, `deployment ${id} is ${d.state}, so it can't take an upgrade`);
    const offer = upgradeOffer(db, d);
    if (!offer) throw new Refusal(409, `deployment ${id} is already on the newest version`);
    const v = row(FileVersion, db.query("SELECT id, template_id, hash, file FROM template_versions WHERE id = ?").get(d.version_id))!;
    let target = newestFileVersion(db, v.template_id)!;
    if (version !== undefined) {
      const named = row(FileVersion, db.query("SELECT id, template_id, hash, file FROM template_versions WHERE hash = ? AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get(version));
      if (!named?.file) throw new Refusal(404, `no strategy file for version ${version}`);
      if (named.template_id !== v.template_id) throw new Refusal(400, `version ${version} isn't one of this template's versions`);
      target = named;
    }
    if (target.hash === canonicalHash(JSON.parse(d.file!))) throw new Refusal(409, `deployment ${id} is already on version ${target.hash}`);
    // 6.9 review F5: the upgraded file's trade connections must be served by active lanes that meet them.
    assertUpgradeLanes(db, d, target.file);
    const hash = canonicalHash({ version_id: target.id, file: target.hash, values: fittedOf(d).values, lanes: laneMap(db, id), trade: d.trade, interval: d.interval });
    db.query("UPDATE deployments SET upgrade_version = ?, upgrade_hash = ? WHERE id = ?").run(target.hash, hash, id);
    return readDeployment(db, id);
  }).immediate();
}

/**
 * Approves a pending upgrade: new missions run the new version (deployments rule 6, overview rule 5). The
 * deployment's state is untouched, and a running mission keeps the version_id it started under.
 */
export function approveUpgrade(db: Database, id: number, shown: string) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    const pending = pendingUpgrade(db, id);
    if (!pending?.upgrade_version) throw new Refusal(409, `deployment ${id} has no pending upgrade`);
    if (pending.upgrade_hash !== shown) throw new Refusal(409, `deployment ${id} isn't what you were shown; look at it again before approving`);
    const v = row(FileVersion, db.query("SELECT id, template_id, hash, file FROM template_versions WHERE id = ?").get(d.version_id))!;
    const target = row(FileVersion, db.query("SELECT id, template_id, hash, file FROM template_versions WHERE hash = ? AND template_id = ? AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get(pending.upgrade_version, v.template_id));
    if (!target?.file) throw new Refusal(409, `deployment ${id}'s pending upgrade is gone`);
    // Approved like a deployment: the file it will run is checked against today's installed surface.
    // Re-validate lanes: archiving an orb or changing a trade thread since the hold must be caught here.
    assertUpgradeLanes(db, d, target.file);
    const { surface, surface_hash } = installedSurface(db);
    const answer = CheckOut.parse(composerCheck(target.file, surface));
    if (answer.passed !== true) throw new Refusal(409, `the new version doesn't pass check: ${answer.refusals?.[0]?.reason ?? "refused"}`);
    db.query("UPDATE deployments SET version_id = ?, file = ?, surface = ?, surface_hash = ?, upgrade_version = NULL, upgrade_hash = NULL WHERE id = ?").run(target.id, target.file, surface, surface_hash, id);
    return readDeployment(db, id);
  }).immediate();
}

/**
 * Your words to the scout about one template: one turn in the sector's journal, with no mission (decision 31).
 * The scout's replies about it carry cause naming this entry, as their own entries are written.
 */
export function templateChat(db: Database, c: { sector_id: number; template_id: number; text: string }) {
  return db.transaction(() => {
    if (!(db.query("SELECT 1 FROM sectors WHERE id = ?").get(c.sector_id) as unknown)) throw new Refusal(404, `no sector ${c.sector_id}`);
    if (!(db.query("SELECT 1 FROM templates WHERE id = ?").get(c.template_id) as unknown)) throw new Refusal(404, `no template ${c.template_id}`);
    const seq = append(db, { sector_id: c.sector_id, mission_id: null, type: "chat", by: { kind: "user" }, cause: `template:${c.template_id}`, content: { text: c.text } });
    return { seq };
  }).immediate();
}

/** One strategy file the tradespace knows, whatever sector it was made in (9.2e): `file` is the deployment's
 * stored strategy file, `hash` its canonical hash and `sectors` where a deployment of it runs. `pairs` are
 * the file's trade connections' lists, the ones a reader asks the instruments of. `template_id` is the
 * template that deployment's version belongs to — the id the chat/copy routes address (9.2e-proposals-ui). */
export interface TemplateFileEntry {
  name: string;
  hash: string;
  file: unknown;
  sectors: number[];
  created_at: number;
  orb_id: number;
  template_id: number;
  pairs: { via: string; assets: string[]; mode: string }[];
  state: "draft" | "ready";
}
export function listTemplateFiles(db: Database, opts: { sectorId?: number } = {}): TemplateFileEntry[] {
  const rows = z
    .array(z.object({ file: z.string(), sector_id: z.number().int(), orb_id: z.number().int(), version_id: z.number().int(), created_at: z.number() }))
    .parse(
      db
        .query(
          `SELECT file, sector_id, COALESCE((SELECT orb_id FROM deployment_lanes WHERE deployment_id = d.id ORDER BY connection LIMIT 1), 0) AS orb_id, version_id, created_at FROM deployments d
          WHERE file IS NOT NULL AND file <> '' ORDER BY created_at, id`,
        )
        .all(),
    );
  // A deployment's version names its template; the list entry carries the earliest deployment's, as it does for orb_id.
  const templateOf = new Map(
    (db.query("SELECT id, template_id FROM template_versions").all() as { id: number; template_id: number }[]).map((v) => [v.id, v.template_id]),
  );
  const byHash = new Map<
    string,
    { file: unknown; name: string; sectors: Set<number>; created_at: number; orb_id: number; template_id: number; pairs: { via: string; assets: string[]; mode: string }[] }
  >();
  for (const r of rows) {
    let file: unknown;
    try {
      file = JSON.parse(r.file);
    } catch {
      continue; // unreadable bytes are not a template; nothing writes one
    }
    const hash = canonicalHash(file);
    const entry = byHash.get(hash) ?? { file, name: "", sectors: new Set<number>(), created_at: r.created_at, orb_id: r.orb_id, template_id: templateOf.get(r.version_id) ?? 0, pairs: [] };
    if (entry.name === "") entry.name = typeof (file as { name?: unknown })?.name === "string" ? (file as { name: string }).name : "";
    entry.sectors.add(r.sector_id);
    if (r.created_at < entry.created_at) {
      entry.created_at = r.created_at;
      entry.orb_id = r.orb_id;
      entry.template_id = templateOf.get(r.version_id) ?? entry.template_id;
    }
    if (!entry.pairs.length) entry.pairs = tradePairsOf(file);
    byHash.set(hash, entry);
  }
  const entries = [...byHash.entries()].map(([hash, e]) => ({ name: e.name, hash, file: e.file, sectors: [...e.sectors].sort((a, b) => a - b), created_at: e.created_at, orb_id: e.orb_id, template_id: e.template_id, pairs: e.pairs, state: e.template_id ? templateState(db, e.template_id) : "ready" as const }));
  entries.sort((a, b) => {
    const at = opts.sectorId !== undefined && a.sectors.includes(opts.sectorId) ? 0 : 1;
    const bt = opts.sectorId !== undefined && b.sectors.includes(opts.sectorId) ? 0 : 1;
    return at - bt || a.created_at - b.created_at || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0);
  });
  return entries;
}
function tradePairsOf(file: unknown): { via: string; assets: string[]; mode: string }[] {
  const connections = (file as { connections?: unknown })?.connections;
  if (!connections || typeof connections !== "object") return [];
  const out: { via: string; assets: string[]; mode: string }[] = [];
  for (const [via, connection] of Object.entries(connections as Record<string, unknown>)) {
    if (!connection || typeof connection !== "object" || !("trade" in (connection as Record<string, unknown>))) continue;
    const assets = (connection as { assets?: unknown }).assets;
    if (Array.isArray(assets) && assets.length === 2 && assets.every((a) => typeof a === "string")) {
      const mode = (connection as { mode?: unknown }).mode;
      out.push({ via, assets: assets as string[], mode: typeof mode === "string" && mode ? mode : "spot" });
    }
  }
  return out;
}

// ── 7.3: copying part of one strategy into another (strategy-file rule 13). A copy is one
// more use of the proposal machinery above: build the RFC 6902 patch that adds the group
// and every connection it reads, journal it as template.proposed, and approving saves the new
// version. Titles and connection names that are already in the target refuse the copy by name,
// unless `rename` maps each one, and the copied group carries `copied_from`.

type JsonNode = Record<string, unknown>;
const GROUP_TYPES = new Set(["line", "if", "all"]);

/** Every node object under `root`, depth first. A branch is a node too, so rules that count
 * titles (rule 8) see it the same way. */
function walk(root: unknown, visit: (n: JsonNode) => void) {
  if (Array.isArray(root)) {
    for (const c of root) walk(c, visit);
    return;
  }
  if (root && typeof root === "object") {
    visit(root as JsonNode);
    for (const v of Object.values(root as JsonNode)) walk(v, visit);
  }
}

/** The CEL strings a subtree carries: `pass`, a branch `guard`, order `{ cel }` fields and `keep`. */
function celStrings(root: unknown): string[] {
  const out: string[] = [];
  walk(root, (n) => {
    for (const k of ["pass", "guard"]) if (typeof n[k] === "string") out.push(n[k] as string);
    if (n.fields && typeof n.fields === "object") for (const v of Object.values(n.fields as JsonNode)) {
      if (v && typeof v === "object" && typeof (v as JsonNode).cel === "string") out.push((v as JsonNode).cel as string);
    }
    if (n.keep && typeof n.keep === "object") for (const v of Object.values(n.keep as JsonNode)) if (typeof v === "string") out.push(v);
  });
  return out;
}

const identifiers = (cel: string): string[] => [...cel.matchAll(/\b[a-z_][a-z0-9_]*\b/g)].map((m) => m[0]!);

/** One JSON Pointer (RFC 6901) step, or the path is named and refused. */
function resolvePointer(root: unknown, pointer: string, what: string): unknown {
  if (pointer === "") return root;
  if (!pointer.startsWith("/")) throw new Refusal(400, `no ${what} at ${pointer}`);
  let cur: unknown = root;
  for (const raw of pointer.split("/").slice(1)) {
    const token = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(token) || Number(token) >= cur.length) throw new Refusal(400, `no ${what} at ${pointer}`);
      cur = cur[Number(token)];
    } else if (cur && typeof cur === "object" && token in (cur as JsonNode)) cur = (cur as JsonNode)[token];
    else throw new Refusal(400, `no ${what} at ${pointer}`);
  }
  return cur;
}

/** A path into `tree` (as the card writes it); a path already naming the file (`/tree...`) is taken as is. */
function intoTree(file: JsonNode, pointer: string, what: string): unknown {
  if (pointer === "/tree" || pointer.startsWith("/tree/")) return resolvePointer(file, pointer, what);
  return resolvePointer(file.tree, pointer, what);
}

const titlesOf = (root: unknown): Set<string> => {
  const out = new Set<string>();
  walk(root, (n) => { if (typeof n.title === "string") out.add(n.title); });
  return out;
};

/**
 * Copies the group at `from.path` in the template version `from.version` into template
 * `template_id` at `to.path`, as a proposal (rule 13). The patch adds the group and every
 * connection it reads: through `via`, `on`, `asks_scout` and `each`, through its formulas,
 * and transitively through each of those connections' own `when` and function input.
 * A title or connection name already in the target refuses the copy, naming it, unless
 * `rename` maps it. The copied group carries `copied_from: { version, path }`.
 */
export function copyGroup(db: Database, c: { sector_id: number; template_id: number; from: { version: string; path: string }; to: { path: string }; rename?: Record<string, string> }) {
  const src = row(FileVersion, db.query("SELECT id, template_id, hash, file FROM template_versions WHERE hash = ? AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get(c.from.version));
  if (!src?.file) throw new Refusal(404, `no strategy file for version ${c.from.version}`);
  const srcFile = JSON.parse(src.file) as JsonNode;
  const group = intoTree(srcFile, c.from.path, "group");
  if (!group || typeof group !== "object" || !GROUP_TYPES.has((group as JsonNode).type as string))
    throw new Refusal(400, `no group at ${c.from.path} in version ${c.from.version}`);
  const srcConns = ((srcFile.connections ?? {}) as JsonNode);
  const needed = new Set<string>();
  const note = (name: unknown) => { if (typeof name === "string" && name in srcConns) needed.add(name); };
  walk(group, (n) => { for (const k of ["via", "on", "asks_scout", "each"]) note(n[k]); });
  for (const cel of celStrings(group)) for (const id of identifiers(cel)) note(id);
  // The connections those connections read, in turn (a function's `when` and its input).
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of [...needed]) {
      const conn = srcConns[name] as JsonNode;
      const refs = new Set<string>();
      if (typeof conn.when === "string") refs.add(conn.when);
      if (typeof conn.input === "string") for (const id of identifiers(conn.input)) refs.add(id);
      const mods = (conn.modifiers ?? {}) as JsonNode;
      for (const k of ["in", "out"]) if (Array.isArray(mods[k])) for (const f of mods[k] as unknown[]) if (typeof f === "string") for (const id of identifiers(f)) refs.add(id);
      for (const r of refs) if (r in srcConns && !needed.has(r)) { needed.add(r); grew = true; }
    }
  }
  const target = newestFileVersion(db, c.template_id);
  if (!target?.file) {
    if (!db.query("SELECT 1 FROM templates WHERE id = ?").get(c.template_id)) throw new Refusal(404, `no template ${c.template_id}`);
    throw new Refusal(400, `template ${c.template_id} has no strategy file yet`);
  }
  const tgtFile = JSON.parse(target.file) as JsonNode;
  // The destination must be a real place in the target tree: fast-json-patch would append
  // past the end of an array, silently ignoring a position that is not there.
  const toParentPath = c.to.path.replace(/\/[^/]*$/, "");
  const toParent = intoTree(tgtFile, toParentPath, "destination");
  const toToken = c.to.path.split("/").at(-1)!.replace(/~1/g, "/").replace(/~0/g, "~");
  if (Array.isArray(toParent) && toToken !== "-" && (!/^\d+$/.test(toToken) || Number(toToken) > toParent.length)) throw new Refusal(400, `no destination at ${c.to.path}`);
  if (!Array.isArray(toParent) && !(toParent && typeof toParent === "object")) throw new Refusal(400, `no destination at ${c.to.path}`);
  const tgtTitles = titlesOf(tgtFile.tree);
  const tgtConns = new Set(Object.keys((tgtFile.connections ?? {}) as JsonNode));
  const srcTitles = titlesOf(group);
  const rename = c.rename ?? {};
  // A renamed name landing on one the target already has would silently overwrite it through
  // the patch's `add` (identity renames and chains like { a: "b", b: "c" } included).
  for (const [old, next] of Object.entries(rename)) {
    if (srcTitles.has(old) && tgtTitles.has(next)) throw new Refusal(400, `copy refused: title ${next} is already in the target`);
    if (needed.has(old) && tgtConns.has(next)) throw new Refusal(400, `copy refused: connection ${next} is already in the target`);
  }
  const clashTitles = [...srcTitles].filter((t) => tgtTitles.has(t) && !(t in rename));
  if (clashTitles.length) throw new Refusal(400, `copy refused: title(s) already in the target: ${clashTitles.sort().join(", ")}`);
  const clashConns = [...needed].filter((n) => tgtConns.has(n) && !(n in rename));
  if (clashConns.length) throw new Refusal(400, `copy refused: connection(s) already in the target: ${clashConns.sort().join(", ")}`);
  const connRenames = Object.fromEntries(Object.entries(rename).filter(([old]) => needed.has(old)));
  const titleRenames = Object.fromEntries(Object.entries(rename).filter(([old]) => srcTitles.has(old)));
  // One pass, so a chain or swap ({ a: "b", b: "c" }) doesn't rewrite twice; a name after a
  // `.` is a property, never a connection, so it is left alone.
  const renameKeys = Object.keys(connRenames);
  const renameRe = renameKeys.length ? new RegExp(`(?<!\\.)\\b(${renameKeys.join("|")})\\b`, "g") : null;
  const renameCel = (cel: string) => (renameRe ? cel.replace(renameRe, (m) => connRenames[m]!) : cel);
  const copied = JSON.parse(JSON.stringify(group)) as JsonNode;
  walk(copied, (n) => {
    if (typeof n.title === "string" && titleRenames[n.title]) n.title = titleRenames[n.title];
    for (const k of ["via", "on", "asks_scout", "each"]) if (typeof n[k] === "string" && connRenames[n[k] as string]) n[k] = connRenames[n[k] as string];
    if (typeof n.pass === "string") n.pass = renameCel(n.pass);
    if (typeof n.guard === "string") n.guard = renameCel(n.guard);
    if (n.fields && typeof n.fields === "object") for (const v of Object.values(n.fields as JsonNode)) {
      if (v && typeof v === "object" && typeof (v as JsonNode).cel === "string") (v as JsonNode).cel = renameCel((v as JsonNode).cel as string);
    }
    if (n.keep && typeof n.keep === "object") for (const k of Object.keys(n.keep as JsonNode)) {
      const v = (n.keep as JsonNode)[k];
      if (typeof v === "string") (n.keep as JsonNode)[k] = renameCel(v);
    }
  });
  copied.copied_from = { version: c.from.version, path: c.from.path };
  const patch: unknown[] = [];
  for (const name of [...needed].sort()) {
    const value = JSON.parse(JSON.stringify(srcConns[name])) as JsonNode;
    if (typeof value.when === "string" && connRenames[value.when]) value.when = connRenames[value.when];
    if (typeof value.input === "string") value.input = renameCel(value.input);
    const mods = (value.modifiers ?? {}) as JsonNode;
    for (const k of ["in", "out"]) if (Array.isArray(mods[k])) mods[k] = (mods[k] as unknown[]).map((f: unknown) => (typeof f === "string" ? renameCel(f) : f));
    const key = connRenames[name] ?? name;
    patch.push({ op: "add", path: `/connections/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`, value });
  }
  patch.push({ op: "add", path: c.to.path === "/tree" || c.to.path.startsWith("/tree/") ? c.to.path : `/tree${c.to.path}`, value: copied });
  return proposeTemplateChange(db, { sector_id: c.sector_id, template_version: target.hash, patch });
}

/**
 * A template's state (state-machine #template): `ready` when its newest file yields an entry
 * and an exit, `draft` otherwise. An entry is a buy-side order; an exit is a sell-side or stop
 * order. A reflex template (no file) is ready exactly as createTemplate leaves it: probe and
 * auto_exit blocks, which that path already requires. Archiving has no storage yet, so no
 * third state is derived here.
 */
export function templateState(db: Database, templateId: number): "draft" | "ready" {
  if (!db.query("SELECT 1 FROM templates WHERE id = ?").get(templateId)) throw new Refusal(404, `no template ${templateId}`);
  const newest = newestFileVersion(db, templateId);
  if (newest?.file) {
    let entry = false, exit = false;
    // The sides and stop types stored in a template are the modes' own, read through their test parts.
    const fills = Object.values(MODES).map((m) => m.test?.fills).filter((f): f is NonNullable<typeof f> => !!f);
    walk((JSON.parse(newest.file) as JsonNode).tree, (n) => {
      if (n.type !== "order") return;
      const fields = (n.fields ?? {}) as JsonNode;
      if (typeof fields.side === "string" && fills.some((f) => fields.side === f.openSide)) entry = true;
      if (typeof fields.side === "string" && fills.some((f) => fields.side === f.closeSide)) exit = true;
      if (typeof fields.type === "string" && fills.some((f) => fields.type === f.stopType || fields.type === `${f.stopType}_limit`)) exit = true;
    });
    return entry && exit ? "ready" : "draft";
  }
  const v = db.query("SELECT id FROM template_versions WHERE template_id = ? ORDER BY id DESC LIMIT 1").get(templateId) as { id: number } | null;
  const kinds = v ? readVersion(db, v.id)?.blocks.map((b) => b.kind) ?? [] : [];
  return kinds.includes("probe") && kinds.includes("auto_exit") ? "ready" : "draft";
}

/**
 * Saves a template from a strategy file (10.1e: a template is its file). The file is checked against the installed
 * surface and stored as the template's first version, the way any strategy version is; an entry and an exit are not
 * required to save it, only to deploy it (state-machine #template: `draft` until it yields both). The same command
 * twice is one template; a different template under the same command is refused.
 */
export function createTemplateFile(db: Database, c: { command_id: string; name: string; file: string }) {
  let parsed: unknown;
  try { parsed = JSON.parse(c.file); } catch (error) { throw new Refusal(400, `the strategy file is not json: ${(error as Error).message}`); }
  const hash = canonicalHash({ name: c.name, file: parsed });
  const seen = row(z.object({ id: z.number(), command_hash: z.string() }), db.query("SELECT id, command_hash FROM templates WHERE command_id = ?").get(c.command_id));
  if (seen) {
    if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different template`);
    const v = row(z.object({ id: z.number(), hash: z.string() }), db.query("SELECT id, hash FROM template_versions WHERE template_id = ? ORDER BY id DESC LIMIT 1").get(seen.id))!;
    return { created: false, template: { id: seen.id, version_id: v.id, hash: v.hash }, state: templateState(db, seen.id) };
  }
  return db.transaction(() => {
    const t = row(z.object({ id: z.number() }), db.query("INSERT INTO templates (command_id, command_hash, name, created_at) VALUES (?, ?, ?, ?) RETURNING id").get(c.command_id, hash, c.name, Date.now()))!;
    const version = saveStrategyVersionNow(db, t.id, c.file);
    return { created: true, template: { id: t.id, version_id: version.id, hash: version.hash }, state: templateState(db, t.id) };
  }).immediate();
}

/** A template version's strategy file, or null for a version from before templates were files. */
export const fileOfVersion = (db: Database, versionId: number): string | null =>
  row(z.object({ file: z.string().nullable() }), db.query("SELECT file FROM template_versions WHERE id = ?").get(versionId))?.file ?? null;

/** The `open` values a file states for itself: each one's `value.default`, when it has one (deployments.mdx rule 3). */
export function openDefaultsOfFile(file: string): Values {
  const out: Values = {};
  const Open = z.looseObject({ set_by: z.literal("open"), value: z.looseObject({ default: z.number() }) });
  try {
    const conns = z.looseObject({ connections: z.record(z.string(), z.unknown()).default({}) }).parse(JSON.parse(file)).connections;
    for (const [name, raw] of Object.entries(conns)) {
      const c = Open.safeParse(raw);
      if (c.success) out[name] = c.data.value.default;
    }
  } catch { /* an unreadable file is the check's to refuse */ }
  return out;
}

/**
 * Saves a group alone as a template in `draft`: a strategy file whose tree is that group
 * (state-machine #template), checked and stored the same way any strategy version is, so no
 * entry or exit is required of it yet. One transaction: a file check refuses, and nothing of
 * the template is left behind.
 */
export function saveGroupAsTemplate(db: Database, c: { command_id: string; name: string; group: unknown; connections?: Record<string, unknown> }) {
  if (!c.group || typeof c.group !== "object" || !GROUP_TYPES.has((c.group as JsonNode).type as string))
    throw new Refusal(400, "a group saved alone must be a group: line, if or all");
  const connections = c.connections ?? {};
  const file = JSON.stringify({ agentix: 1, name: c.name, connections, tree: c.group });
  const hash = canonicalHash({ name: c.name, group: c.group, connections });
  const seen = db.query("SELECT id, command_hash FROM templates WHERE command_id = ?").get(c.command_id) as { id: number; command_hash: string } | null;
  if (seen) {
    if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different template`);
    const v = db.query("SELECT id, hash FROM template_versions WHERE template_id = ? ORDER BY id DESC LIMIT 1").get(seen.id) as { id: number; hash: string };
    return { created: false, template: { id: seen.id, version_id: v.id, hash: v.hash }, state: templateState(db, seen.id) };
  }
  return db.transaction(() => {
    const t = db.query("INSERT INTO templates (command_id, command_hash, name, created_at) VALUES (?, ?, ?, ?) RETURNING id").get(c.command_id, hash, c.name, Date.now()) as { id: number };
    const version = saveStrategyVersionNow(db, t.id, file);
    return { created: true, template: { id: t.id, version_id: version.id, hash: version.hash }, state: templateState(db, t.id) };
  }).immediate();
}
