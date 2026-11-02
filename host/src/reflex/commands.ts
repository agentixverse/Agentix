import type { Database } from "bun:sqlite";
import { canonicalHash } from "../infrastructure/canonical";
import type { MoneyWire } from "../units/money";
import { installedRelease } from "../threads/releases";
import { Refusal } from "../tradespace/errors";
import { storeBlock, type Block } from "./blocks";
import { versionHash, type Deployment } from "./reflex";
import type { TestSetup } from "./studio";
import { intervalMs } from "./tape";

/** A template must yield an entry and an exit, or there is nothing safe to run. */
export function createTemplate(db: Database, dataDir: string, c: { command_id: string; name: string; blocks: { kind: Block["kind"]; name: string; code: string }[] }) {
  const hash = canonicalHash({ name: c.name, blocks: c.blocks });
  const seen = db.query("SELECT id, command_hash FROM templates WHERE command_id = ?").get(c.command_id) as { id: number; command_hash: string } | null;
  if (seen) {
    if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different template`);
    const v = db.query("SELECT id, hash FROM template_versions WHERE template_id = ? ORDER BY id DESC LIMIT 1").get(seen.id) as { id: number; hash: string };
    return { created: false, template: { id: seen.id, version_id: v.id, hash: v.hash } };
  }
  if (!c.blocks.some((b) => b.kind === "probe")) throw new Refusal(400, "a template needs an entry: a probe block");
  if (!c.blocks.some((b) => b.kind === "auto_exit")) throw new Refusal(400, "a template needs an exit: an auto_exit block");
  const blocks: Block[] = c.blocks.map((b) => ({ ...b, hash: storeBlock(dataDir, b.name, b.code) }));
  return db.transaction(() => {
    const t = db.query("INSERT INTO templates (command_id, command_hash, name, created_at) VALUES (?, ?, ?, ?) RETURNING id").get(c.command_id, hash, c.name, Date.now()) as { id: number };
    const vh = versionHash(blocks);
    const v = db.query("INSERT INTO template_versions (template_id, hash, blocks, created_at) VALUES (?, ?, ?, ?) RETURNING id").get(t.id, vh, JSON.stringify(blocks), Date.now()) as { id: number };
    return { created: true, template: { id: t.id, version_id: v.id, hash: vh } };
  }).immediate();
}

export function createDeployment(db: Database, c: { command_id: string; version_id: number; orb_id: number; pair: string; interval: string; qty: MoneyWire }) {
  const hash = canonicalHash(c);
  const seen = db.query("SELECT * FROM deployments WHERE command_id = ?").get(c.command_id) as (Deployment & { command_hash: string }) | null;
  if (seen) {
    if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different deployment`);
    return { created: false, deployment: seen };
  }
  if (!db.query("SELECT 1 FROM template_versions WHERE id = ?").get(c.version_id)) throw new Refusal(404, `no template version ${c.version_id}`);
  const orb = db.query("SELECT sector_id, state FROM orbs WHERE id = ?").get(c.orb_id) as { sector_id: number; state: string } | null;
  if (!orb) throw new Refusal(404, `no orb ${c.orb_id}`);
  if (orb.state !== "connected") throw new Refusal(409, `orb ${c.orb_id} is ${orb.state}`);
  try {
    intervalMs(c.interval);
  } catch (error) {
    throw new Refusal(400, (error as Error).message);
  }
  const deployment = db
    .query(
      `INSERT INTO deployments (sector_id, orb_id, version_id, pair, interval, qty, state, command_id, command_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'deployed', ?, ?, ?) RETURNING *`
    )
    .get(orb.sector_id, c.orb_id, c.version_id, c.pair, c.interval, JSON.stringify(c.qty), c.command_id, hash, Date.now()) as Deployment;
  return { created: true, deployment };
}

export function createTest(
  db: Database,
  c: { command_id: string; version_id: number; thread: string; pair: string; interval: string; from: number; to: number; qty: MoneyWire; fee_bps?: number; slippage_bps?: number }
) {
  const { command_id, version_id, ...rest } = c;
  const hash = canonicalHash(c);
  const seen = db.query("SELECT id, command_hash FROM tests WHERE command_id = ?").get(command_id) as { id: number; command_hash: string } | null;
  if (seen) {
    if (seen.command_hash !== hash) throw new Refusal(409, `command ${command_id} already made a different test`);
    return { created: false, id: seen.id };
  }
  if (!db.query("SELECT 1 FROM template_versions WHERE id = ?").get(version_id)) throw new Refusal(404, `no template version ${version_id}`);
  const release = installedRelease(db, c.thread);
  if (!release) throw new Refusal(400, `no installed thread called ${c.thread}`);
  if (c.to <= c.from) throw new Refusal(400, "to must be after from");
  // A test replays bars that closed. Past now, there are none a real venue could have sent.
  if (c.to > Date.now()) throw new Refusal(400, "to is in the future, and a test only runs over bars that have closed");
  const setup: TestSetup = { ...rest, release_hash: release.hash, fee_bps: c.fee_bps ?? 10, slippage_bps: c.slippage_bps ?? 5 };
  const row = db
    .query("INSERT INTO tests (version_id, setup, state, command_id, command_hash, created_at) VALUES (?, ?, 'queued', ?, ?, ?) RETURNING id")
    .get(version_id, JSON.stringify(setup), command_id, hash, Date.now()) as { id: number };
  return { created: true, id: row.id };
}
