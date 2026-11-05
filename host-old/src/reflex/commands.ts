import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, type MoneyWire, move, rows, sqlList, stateSchema } from "@agentix/kernel";
import { DEPLOYMENT_WINDABLE, deploymentMachine } from "../lifecycle/machines";
import { Refusal } from "../tradespace/errors";
import { storeBlock, type Block } from "./blocks";
import { versionHash, type Defaults, type Deployment } from "./reflex";
import { intervalMs } from "./bars";

/** A template must yield an entry and an exit, or there is nothing safe to run. */
export function createTemplate(db: Database, dataDir: string, c: { command_id: string; name: string; blocks: { kind: Block["kind"]; name: string; code: string }[]; values?: Defaults }) {
  const defaults = c.values ?? {};
  const hash = canonicalHash({ name: c.name, blocks: c.blocks, defaults });
  const seen = db.query("SELECT id, command_hash FROM templates WHERE command_id = ?").get(c.command_id) as { id: number; command_hash: string } | null;
  if (seen) {
    if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different template`);
    const v = db.query("SELECT id, hash FROM template_versions WHERE template_id = ? ORDER BY id DESC LIMIT 1").get(seen.id) as { id: number; hash: string };
    return { created: false, template: { id: seen.id, version_id: v.id, hash: v.hash } };
  }
  if (!c.blocks.some((b) => b.kind === "probe")) throw new Refusal(400, "a template needs an entry: a probe block");
  if (!c.blocks.some((b) => b.kind === "auto_exit")) throw new Refusal(400, "a template needs an exit: an auto_exit block");
  if (defaults.interval) checkInterval(defaults.interval);
  const blocks: Block[] = c.blocks.map((b) => ({ ...b, hash: storeBlock(dataDir, b.name, b.code) }));
  return db.transaction(() => {
    const t = db.query("INSERT INTO templates (command_id, command_hash, name, created_at) VALUES (?, ?, ?, ?) RETURNING id").get(c.command_id, hash, c.name, Date.now()) as { id: number };
    const vh = versionHash(blocks, defaults);
    const v = db
      .query("INSERT INTO template_versions (template_id, hash, blocks, defaults, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id")
      .get(t.id, vh, JSON.stringify(blocks), JSON.stringify(defaults), Date.now()) as { id: number };
    return { created: true, template: { id: t.id, version_id: v.id, hash: vh } };
  }).immediate();
}

/** A deployment is a standing intent to trade on its orb. When the orb goes with nothing open, it winds down at once. */
export function stopDeployments(db: Database, orbId: number) {
  const windable = rows(z.object({ id: z.number(), state: stateSchema(deploymentMachine) }), db.query(`SELECT id, state FROM deployments WHERE orb_id = ? AND state IN ${sqlList(DEPLOYMENT_WINDABLE)}`).all(orbId));
  for (const d of windable) {
    move(db, deploymentMachine, "deployments", d.id, d.state, "winding_down");
  }
  for (const { id } of db.query("SELECT id FROM deployments WHERE orb_id = ? AND state = 'winding_down'").all(orbId) as { id: number }[]) {
    move(db, deploymentMachine, "deployments", id, "winding_down", "stopped");
  }
  // One still waiting for you will never be approved now.
  for (const { id } of db.query("SELECT id FROM deployments WHERE orb_id = ? AND state = 'awaiting_approval'").all(orbId) as { id: number }[]) {
    move(db, deploymentMachine, "deployments", id, "awaiting_approval", "stopped");
  }
}

function checkInterval(interval: string) {
  try {
    intervalMs(interval);
  } catch (error) {
    throw new Refusal(400, (error as Error).message);
  }
}

type Source = "you" | "template";
/** What you approve: the values, nothing else. If they change, so does this, and the approval is refused. */
const valuesHash = (d: Deployment) => canonicalHash({ version_id: d.version_id, orb_id: d.orb_id, pair: d.pair, interval: d.interval, qty: JSON.parse(d.qty) });
export const deploymentView = (d: Deployment) => ({ ...d, from: JSON.parse(d.sources) as Record<string, Source>, values_hash: valuesHash(d) });

function getDeployment(db: Database, id: number): Deployment {
  const d = db.query("SELECT * FROM deployments WHERE id = ?").get(id) as Deployment | null;
  if (!d) throw new Refusal(404, `no deployment ${id}`);
  return d;
}
export const readDeployment = (db: Database, id: number) => deploymentView(getDeployment(db, id));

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

export function declineDeployment(db: Database, id: number) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "stopped") return deploymentView(d);
    if (d.state !== "awaiting_approval") throw new Refusal(409, `deployment ${id} is ${d.state}; undeploy it instead`);
    move(db, deploymentMachine, "deployments", id, "awaiting_approval", "stopped");
    return readDeployment(db, id);
  }).immediate();
}

/**
 * Each value comes from the first place that has it: what you said, then what the template
 * states. One nobody gave is refused, by name. The deployment then waits for you to approve it.
 */
export function createDeployment(db: Database, c: { command_id: string; version_id: number; orb_id: number; pair?: string; interval?: string; qty?: MoneyWire }) {
  const hash = canonicalHash(c);
  const seen = db.query("SELECT * FROM deployments WHERE command_id = ?").get(c.command_id) as (Deployment & { command_hash: string }) | null;
  if (seen) {
    if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different deployment`);
    return { created: false, deployment: deploymentView(seen) };
  }
  const version = db.query("SELECT defaults FROM template_versions WHERE id = ?").get(c.version_id) as { defaults: string } | null;
  if (!version) throw new Refusal(404, `no template version ${c.version_id}`);
  const defaults = JSON.parse(version.defaults) as Defaults;
  if (c.pair && defaults.pairs && !defaults.pairs.includes(c.pair)) throw new Refusal(400, `the template trades only ${defaults.pairs.join(", ")}`);
  const sources: Record<string, Source> = {};
  const pick = <T>(name: string, yours: T | undefined, template: T | undefined): T | undefined => {
    if (yours !== undefined) sources[name] = "you";
    else if (template !== undefined) sources[name] = "template";
    return yours ?? template;
  };
  const pair = pick("pair", c.pair, defaults.pairs?.length === 1 ? defaults.pairs[0] : undefined);
  const interval = pick("interval", c.interval, defaults.interval);
  const qty = pick("qty", c.qty, defaults.qty);
  if (pair === undefined || interval === undefined || qty === undefined) {
    const missing = [
      pair === undefined && (defaults.pairs ? `pair (one of ${defaults.pairs.join(", ")})` : "pair"),
      interval === undefined && "interval",
      qty === undefined && "qty",
    ].filter(Boolean);
    throw new Refusal(400, `the template doesn't state ${missing.join(", ")}, so give ${missing.length > 1 ? "them" : "it"}`);
  }
  const orb = db.query("SELECT sector_id, state FROM orbs WHERE id = ?").get(c.orb_id) as { sector_id: number; state: string } | null;
  if (!orb) throw new Refusal(404, `no orb ${c.orb_id}`);
  if (orb.state !== "connected") throw new Refusal(409, `orb ${c.orb_id} is ${orb.state}`);
  checkInterval(interval);
  const deployment = db
    .query(
      `INSERT INTO deployments (sector_id, orb_id, version_id, pair, interval, qty, state, sources, command_id, command_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'awaiting_approval', ?, ?, ?, ?) RETURNING *`
    )
    .get(orb.sector_id, c.orb_id, c.version_id, pair, interval, JSON.stringify(qty), JSON.stringify(sources), c.command_id, hash, Date.now()) as Deployment;
  return { created: true, deployment: deploymentView(deployment) };
}
