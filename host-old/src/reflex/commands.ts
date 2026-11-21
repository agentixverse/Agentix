import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, isOneOf, MoneyWire, move, row, rows, sqlList } from "@agentix/kernel";
import { DEPLOYMENT_CHATABLE, DEPLOYMENT_RUNNING, DEPLOYMENT_WINDABLE, deploymentMachine } from "../lifecycle/machines";
import type { Manifest } from "../threads/manifest";
import { finishWindDown, openMissionsOf, windDown } from "./winding";
import { Refusal } from "../tradespace/errors";
import { threadFor } from "../trading/door";
import { byHash, installedRelease, installedReleases } from "../threads/releases";
import { CheckAnswer, composerCheck } from "../composer/wasm";
import { installedSurface } from "../composer/surface";
import { type Cel, DEFAULT_ENTRY, type Block, type Entry, Read, StoredBlock, StoredEntry, type Values } from "./blocks";
import { matchAtDeploy, Needs, type World } from "./needs";
import { DeploymentRow, versionHash, warmUpOf, type Defaults, type Deployment } from "./reflex";
import { intervalMs } from "./bars";
import { AssetList, assetsText, sameAssets } from "../modes/assets";
import { readTrade, type ReadTrade, TradeJson, TradeRefused } from "../modes";
import { applyPatch } from "fast-json-patch";
import { append } from "../trading/journal";

// A template states the trade it opens, as its mode's JSON. Versions stored before build plan M2b
// state a `qty` beside one list instead, and a version never changes, so it's read as the spot trade
// it was: spot was the only mode then, and it opened only with a buy.
const StoredDefaults = z
  .looseObject({ assets: z.array(AssetList).optional(), interval: z.string().optional(), trade: TradeJson.optional(), qty: MoneyWire.optional() })
  .transform(({ qty, ...d }) =>
    d.trade || !qty || d.assets?.length !== 1 ? d : { ...d, trade: { spot: { assets: d.assets[0], side: "buy", qty, type: "market" } } }
  );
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
 * A deployment is a standing intent to trade on its orb. When the orb goes, it winds down on the record, with its
 * `wound_down` kill, like undeploying it; with nothing open it stops at once (build plan 6.8c, fault 3).
 */
export function stopDeployments(db: Database, orbId: number) {
  const windable = rows(z.object({ id: z.number() }), db.query(`SELECT id FROM deployments WHERE orb_id = ? AND state IN ${sqlList(DEPLOYMENT_WINDABLE)}`).all(orbId));
  for (const d of windable) windDown(db, d.id, "reduce", `its orb ${orbId} is gone`, { kind: "user" });
  for (const { id } of db.query("SELECT id FROM deployments WHERE orb_id = ? AND state = 'winding_down'").all(orbId) as { id: number }[]) finishWindDown(db, id);
  // One still waiting for you will never be approved now.
  for (const { id } of db.query("SELECT id FROM deployments WHERE orb_id = ? AND state = 'awaiting_approval'").all(orbId) as { id: number }[]) {
    move(db, deploymentMachine, "deployments", id, "awaiting_approval", "stopped");
  }
}

/** The last bar a deployment ran. Every closed bar after it runs, in order. */
export const barRan = (db: Database, deploymentId: number, barT: number) => void db.query("UPDATE deployments SET last_bar = ? WHERE id = ?").run(barT, deploymentId);

function checkInterval(interval: string) {
  try {
    intervalMs(interval);
  } catch (error) {
    throw new Refusal(400, (error as Error).message);
  }
}

type ValueFrom = { source: "you" | "template" | "scout"; reason?: string };

/** Where each value came from: you, the template, or the scout (scout values carry the scout's own reason). */
type ValueSources = Record<string, ValueFrom>;

/** A row's sources, before 7.2a one of the three words alone. */
const ValueFromShape = z.union([
  z.string().transform((s) => ({ source: s as "you" | "template" | "scout" })),
  z.object({ source: z.enum(["you", "template", "scout"]), reason: z.string().optional() }),
]);
const SourcesShape = z.record(z.string(), ValueFromShape);

/** Where each value came from, as stored. */
const readSources = (s: string): ValueSources => SourcesShape.parse(JSON.parse(s));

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
const valuesHash = (d: Deployment) =>
  canonicalHash({
    version_id: d.version_id, orb_id: d.orb_id, trade: d.trade, interval: d.interval, values: fittedOf(d).values, sources: readSources(d.sources),
    ...(d.file == null ? {} : { file: JSON.parse(d.file), surface_hash: d.surface_hash }),
  });

/** What the API hands back: the deployment, its values' sources, and what approval checks. */
export const deploymentView = (d: Deployment) => ({ ...d, sources: readSources(d.sources), values_hash: valuesHash(d) });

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
    ...deploymentView(d),
    ...(offer ? { upgrade: offer } : {}),
    ...(pending?.upgrade_version ? { pending_upgrade: { version: pending.upgrade_version, hash: pending.upgrade_hash } } : {}),
  };
};

// Approval is the human gate, and it authorizes exactly what you were shown (the old studio's
// rule: approving values that no longer exist would pin behaviour nobody reviewed).
export function approveDeployment(db: Database, id: number, shown: string) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (valuesHash(d) !== shown) throw new Refusal(409, `deployment ${id} isn't what you were shown; look at it again before approving`);
    if (d.state === "deployed") return deploymentView(d);
    if (d.state !== "awaiting_approval") throw new Refusal(409, `deployment ${id} is ${d.state}, so it can't be approved`);
    move(db, deploymentMachine, "deployments", id, "awaiting_approval", "deployed");
    return readDeployment(db, id);
  }).immediate();
}

/** No new entries. Exits and managers keep running, and bars it misses aren't replayed when it resumes. */
export function pauseDeployment(db: Database, id: number) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "paused") return deploymentView(d);
    if (d.state !== "deployed") throw new Refusal(409, `deployment ${id} is ${d.state}, so it can't be paused`);
    move(db, deploymentMachine, "deployments", id, "deployed", "paused");
    return readDeployment(db, id);
  }).immediate();
}

export function resumeDeployment(db: Database, id: number) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "deployed") return deploymentView(d);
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
    if (d.state === "stopped") return deploymentView(d);
    if (!isOneOf(DEPLOYMENT_RUNNING, d.state) && d.state !== "winding_down") throw new Refusal(409, `deployment ${id} is ${d.state}; decline it instead`);
    const open = openMissionsOf(db, id);
    if (open.length && close === undefined && d.state !== "winding_down") {
      throw new Refusal(409, `deployment ${id} holds ${open.length} open mission(s). Close them now, or keep them until they exit by themselves?`, { open_missions: open, choices: [{ close: true }, { close: false }] });
    }
    if (d.state !== "winding_down" || close) windDown(db, id, close ? "flatten" : "reduce", close ? "you undeployed it, closing what it holds" : "you undeployed it, keeping what it holds until it exits", { kind: "user" });
    return readDeployment(db, id);
  }).immediate();
}

/** Running deployments that read a topic this release publishes, with nobody else publishing it. */
export function deploymentsReading(db: Database, manifest: Manifest, onOrb?: number): number[] {
  const topics = (manifest.capabilities.data?.topics ?? []).map((t) => t.name);
  if (!topics.length) return [];
  const others = installedThreads(db).filter((r) => r.manifest.name !== manifest.name).flatMap((r) => (r.manifest.capabilities.data?.topics ?? []).map((t) => t.name));
  const running = rows(z.object({ id: z.number(), orb_id: z.number(), version_id: z.number() }), db.query(`SELECT id, orb_id, version_id FROM deployments WHERE state IN ${sqlList(DEPLOYMENT_RUNNING)}`).all());
  return running
    .filter((d) => onOrb === undefined || d.orb_id === onOrb)
    .filter((d) => Object.values(readVersion(db, d.version_id)?.needs ?? {}).some((n) => n.data && topics.includes(n.data) && !others.includes(n.data)))
    .map((d) => d.id);
}

export function declineDeployment(db: Database, id: number) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "stopped") return deploymentView(d);
    if (d.state !== "awaiting_approval") throw new Refusal(409, `deployment ${id} is ${d.state}; undeploy it instead`);
    move(db, deploymentMachine, "deployments", id, "awaiting_approval", "stopped");
    return readDeployment(db, id);
  }).immediate();
}

/** What a deployment's values make of its blocks, and whether the orb can give what they need. */
export async function fitDeployment(db: Database, cel: Pick<Cel, "checked" | "checkedEntry">, c: { version_id: number; orb_id: number; values?: Values }): Promise<Fitted | null> {
  const version = readVersion(db, c.version_id);
  if (!version) return null; // createDeployment says so, by name
  const stated = namedValues(version.defaults);
  for (const name of Object.keys(c.values ?? {})) if (!(name in stated)) throw new Refusal(400, `this template states no value called ${name}`);
  const values = { ...stated, ...c.values };
  const blocks = await cel.checked(version.blocks, values);
  const entry = await cel.checkedEntry(version.entry, values);
  if (db.query("SELECT 1 FROM orbs WHERE id = ?").get(c.orb_id)) matchAtDeploy(blocks, entry, version.needs, worldOf(db, c.orb_id));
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

/**
 * Each value comes from the first place that has it: what you said, then what the template
 * states. Fitting (build plan 7.2a): when something is missing and a model is set, the deployment
 * waits in `fitting`, with its trade and interval unset, while the scout proposes each one. With no
 * model set, missing values are refused by name, as always.
 */
export function createDeployment(
  db: Database,
  c: { command_id: string; version_id: number; orb_id: number; trade?: unknown; interval?: string; values?: Values; file?: string },
  fitted: Fitted | null = null,
  opts: { modelReady?: boolean; ask?: string } = {}
) {
  const hash = canonicalHash(c);
  const seenRow = db.query("SELECT * FROM deployments WHERE command_id = ?").get(c.command_id);
  if (seenRow) {
    if (z.object({ command_hash: z.string() }).parse(seenRow).command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different deployment`);
    return { created: false, deployment: deploymentView(DeploymentRow.parse(seenRow)) };
  }
  const version = readVersion(db, c.version_id);
  if (!version) throw new Refusal(404, `no template version ${c.version_id}`);
  const defaults = version.defaults;
  const sources: ValueSources = {};
  for (const name of Object.keys(fitted?.values ?? {})) sources[name] = c.values?.[name] !== undefined ? { source: "you" } : { source: "template" };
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
  const fitting = (asked === undefined || interval === undefined) && !!opts.modelReady && c.file === undefined;
  if (!fitting && (asked === undefined || interval === undefined)) {
    const missing = [
      asked === undefined && (defaults.assets ? `trade (on one of ${defaults.assets.map(assetsText).join(", ")})` : "trade"),
      interval === undefined && "interval",
    ].filter(Boolean);
    throw new Refusal(400, `the template doesn't state ${missing.join(", ")}, so give ${missing.length > 1 ? "them" : "it"}`);
  }
  const orb = db.query("SELECT sector_id, state FROM orbs WHERE id = ?").get(c.orb_id) as { sector_id: number; state: string } | null;
  if (!orb) throw new Refusal(404, `no orb ${c.orb_id}`);
  if (orb.state !== "connected") throw new Refusal(409, `orb ${c.orb_id} is ${orb.state}`);
  if (interval !== undefined) checkInterval(interval);
  // A strategy file is checked against the exact installed surface before it is stored. A file
  // the surface refuses is refused with the check's error, and nothing is stored (build plan 6.8b, Q3).
  let program: { file: string; surface: string; surface_hash: string } | null = null;
  if (c.file !== undefined) {
    const { surface, surface_hash } = installedSurface(db);
    const answer = CheckAnswer.parse(composerCheck(c.file, surface));
    if (answer.passed !== true) throw new Refusal(400, answer.refusals?.[0]?.reason ?? "the strategy file failed its check");
    program = { file: c.file, surface, surface_hash };
  }
  return db.transaction(() => {
    const deployment = db
      .query(
        `INSERT INTO deployments (sector_id, orb_id, version_id, trade, interval, state, sources, fitted, file, surface, surface_hash, command_id, command_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
      )
      .get(orb.sector_id, c.orb_id, c.version_id, trade ? JSON.stringify(trade.json) : null, interval ?? null, fitting ? "fitting" : "awaiting_approval", JSON.stringify(sources), fitted ? JSON.stringify(fitted) : null, program?.file ?? null, program?.surface ?? null, program?.surface_hash ?? null, c.command_id, hash, Date.now()) as Record<string, unknown>;
    if (fitting) {
      // Your words first: the first entry of an ask-created deployment is the ask itself.
      if (opts.ask) append(db, { sector_id: orb.sector_id, mission_id: null, deployment_id: deployment.id as number, type: "chat", by: { kind: "user" }, content: { text: opts.ask } });
      append(db, { sector_id: orb.sector_id, mission_id: null, deployment_id: deployment.id as number, type: "deployment.fitting", by: { kind: "host" }, content: { missing: [asked === undefined ? "trade" : null, interval === undefined ? "interval" : null].filter((m) => m) } });
    }
    return { created: true, deployment: deploymentView(DeploymentRow.parse(deployment)) };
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

/** The one-trade template, made once and reused by every ask. */
function oneTradeTemplate(db: Database) {
  const t = createTemplate(db, { command_id: "one-trade-7.2a-v1", name: "one-trade", blocks: ONE_TRADE_BLOCKS });
  return t.template;
}

/**
 * A trade you ask for, in your own words. One trade, with no trade or interval stated for you: the
 * deployment enters fitting and the scout proposes them. With no model set, it is refused by name.
 */
export function createFromAsk(db: Database, c: { command_id: string; orb_id: number; ask: string }, opts: { modelReady?: boolean } = {}) {
  if (!opts.modelReady) throw new Refusal(400, "the template doesn't state trade, interval, so give them");
  const t = oneTradeTemplate(db);
  return createDeployment(db, { command_id: c.command_id, version_id: t.version_id, orb_id: c.orb_id }, null, { modelReady: true, ask: c.ask });
}

export async function proposeDeploy(
  db: Database,
  cel: Pick<Cel, "checked" | "checkedEntry">,
  c: { deployment_id: number; trade?: unknown; interval?: string; values?: Values; reason: string }
) {
  const d = getDeployment(db, c.deployment_id);
  if (d.state !== "fitting") throw new Refusal(409, `deployment ${c.deployment_id} is ${d.state}; say what to change in a chat instead`);
  const version = readVersion(db, d.version_id)!;
  const values = { ...fittedOf(d).values, ...c.values };
  const fitted = await fitDeployment(db, cel, { version_id: d.version_id, orb_id: d.orb_id, values });
  const one = c.trade !== undefined ? openable(c.trade) : null;
  if (one && version.defaults.assets && !version.defaults.assets.some((a) => sameAssets(a, one.ticket.assets))) throw new Refusal(400, `the template trades only ${version.defaults.assets.map(assetsText).join(", ")}`);
  const interval = c.interval ?? d.interval ?? undefined;
  if (interval !== undefined) checkInterval(interval);
  const missing = [one || d.trade ? null : "trade", interval ? null : "interval"].filter((m) => m);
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
export function stopFittingIfTimedOut(db: Database, id: number, nowMs: number, timeoutMs: number = FITTING_MS) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state !== "fitting") return false;
    const since = fittingSinceMs(db, id);
    if (since === null || nowMs - since < timeoutMs) return false;
    const missing = [d.trade ? null : "trade", d.interval ? null : "interval"].filter((m) => m);
    append(db, { sector_id: d.sector_id, mission_id: null, deployment_id: d.id, type: "deployment.refused", by: { kind: "host" }, content: { missing, reason: `no proposal in ${Math.round(timeoutMs / 1000)} seconds` } });
    move(db, deploymentMachine, "deployments", d.id, "fitting", "stopped");
    return true;
  }).immediate();
}

/** The host's stop-out for a fitting that failed for another reason: refused, naming what's missing. */
export function refuseFitting(db: Database, id: number, reason: string) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state !== "fitting") return false;
    const missing = [d.trade ? null : "trade", d.interval ? null : "interval"].filter((m) => m);
    append(db, { sector_id: d.sector_id, mission_id: null, deployment_id: d.id, type: "deployment.refused", by: { kind: "host" }, content: { missing, reason } });
    move(db, deploymentMachine, "deployments", d.id, "fitting", "stopped");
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
function saveStrategyVersionNow(db: Database, templateId: number, file: string) {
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
    const hash = canonicalHash({ version_id: target.id, file: target.hash, values: fittedOf(d).values, orb_id: d.orb_id, trade: d.trade, interval: d.interval });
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
    const seq = append(db, { sector_id: c.sector_id, mission_id: null, type: "chat", by: { kind: "user" }, content: { text: c.text } });
    return { seq };
  }).immediate();
}

/** One strategy file the tradespace knows, whatever sector it was made in (9.2e): `file` is the deployment's
 * stored strategy file, `hash` its canonical hash and `sectors` where a deployment of it runs. `pairs` are
 * the file's trade connections' lists, the ones a reader asks the instruments of. */
export interface TemplateFileEntry {
  name: string;
  hash: string;
  file: unknown;
  sectors: number[];
  created_at: number;
  orb_id: number;
  pairs: { via: string; assets: string[]; mode: string }[];
}
export function listTemplateFiles(db: Database, opts: { sectorId?: number } = {}): TemplateFileEntry[] {
  const rows = z
    .array(z.object({ file: z.string(), sector_id: z.number().int(), orb_id: z.number().int(), created_at: z.number() }))
    .parse(
      db
        .query(
          `SELECT file, sector_id, orb_id, created_at FROM deployments
          WHERE file IS NOT NULL AND file <> '' ORDER BY created_at, id`,
        )
        .all(),
    );
  const byHash = new Map<
    string,
    { file: unknown; name: string; sectors: Set<number>; created_at: number; orb_id: number; pairs: { via: string; assets: string[]; mode: string }[] }
  >();
  for (const r of rows) {
    let file: unknown;
    try {
      file = JSON.parse(r.file);
    } catch {
      continue; // unreadable bytes are not a template; nothing writes one
    }
    const hash = canonicalHash(file);
    const entry = byHash.get(hash) ?? { file, name: "", sectors: new Set<number>(), created_at: r.created_at, orb_id: r.orb_id, pairs: [] };
    if (entry.name === "") entry.name = typeof (file as { name?: unknown })?.name === "string" ? (file as { name: string }).name : "";
    entry.sectors.add(r.sector_id);
    if (r.created_at < entry.created_at) {
      entry.created_at = r.created_at;
      entry.orb_id = r.orb_id;
    }
    if (!entry.pairs.length) entry.pairs = tradePairsOf(file);
    byHash.set(hash, entry);
  }
  const entries = [...byHash.entries()].map(([hash, e]) => ({ name: e.name, hash, file: e.file, sectors: [...e.sectors].sort((a, b) => a - b), created_at: e.created_at, orb_id: e.orb_id, pairs: e.pairs }));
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
