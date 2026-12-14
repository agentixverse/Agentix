import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  canonicalHash,
  DEPLOYMENT_RUNNING,
  DEPLOYMENT_WINDABLE,
  deploymentMachine,
  isOneOf,
  move,
  Refusal,
  row,
  rows,
} from "@agentix/kernel";
import { readTrade, TradeRefused, type ReadTrade } from "@agentix/modes";
import { installedReleases } from "../ports";
import { closeExploration } from "../trading/positions";
import { isHostHandle, requireInstalledIn, sectorDataInstanceId, threadsOfFile } from "../user/sector-threads";
import { intervalMs } from "./bars";
import { installedSurface } from "./composer/surface";
import { CheckAnswer, composerCheck } from "./composer/wasm";
import { activeLanesOf, bindingMap, bindingsOf, laneMap, lanesOf, meetsRooms, resolveLanes, tradeConnectionsOf } from "./lanes";
import { DeploymentRow, type Deployment, type Values } from "./thresholds";
import { finishWindDown, openMissionsOf, windDown } from "./winding";

const VersionRow = z.object({ id: z.number(), template_id: z.number(), hash: z.string(), file: z.string().nullable() });

export function readVersion(db: Database, id: number) {
  return row(VersionRow, db.query("SELECT id, template_id, hash, file FROM template_versions WHERE id = ?").get(id));
}

export function fileOfVersion(db: Database, id: number): string | null {
  return readVersion(db, id)?.file ?? null;
}

export const installedThreads = (db: Database) => installedReleases(db);

export function createTemplateFile(db: Database, c: { command_id: string; name: string; file: string }) {
  const fileHash = canonicalHash(JSON.parse(c.file));
  const hash = canonicalHash({ name: c.name, file: fileHash });
  return db.transaction(() => {
    const seen = row(z.object({ id: z.number(), command_hash: z.string(), name: z.string() }), db.query("SELECT id, command_hash, name FROM templates WHERE command_id = ?").get(c.command_id));
    if (seen) {
      if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different template`);
      const v = row(z.object({ id: z.number(), hash: z.string() }), db.query("SELECT id, hash FROM template_versions WHERE template_id = ? ORDER BY id DESC LIMIT 1").get(seen.id))!;
      return { created: false, template: { id: seen.id, name: seen.name, version_id: v.id, hash: v.hash } };
    }
    const now = Date.now();
    const t = db
      .query("INSERT INTO templates (command_id, command_hash, name, created_at) VALUES (?, ?, ?, ?) RETURNING id, name")
      .get(c.command_id, hash, c.name, now) as { id: number; name: string };
    const v = db
      .query("INSERT INTO template_versions (template_id, hash, file, created_at) VALUES (?, ?, ?, ?) RETURNING id, hash")
      .get(t.id, fileHash, c.file, now) as { id: number; hash: string };
    return { created: true, template: { id: t.id, name: t.name, version_id: v.id, hash: v.hash } };
  }).immediate();
}

export function addTemplateVersion(db: Database, templateId: number, file: string) {
  const t = db.query("SELECT id FROM templates WHERE id = ? AND deleted_at IS NULL").get(templateId) as { id: number } | null;
  if (!t) throw new Refusal(404, `no template ${templateId}`);
  const fileHash = canonicalHash(JSON.parse(file));
  const v = db
    .query("INSERT INTO template_versions (template_id, hash, file, created_at) VALUES (?, ?, ?, ?) RETURNING id, hash")
    .get(templateId, fileHash, file, Date.now()) as { id: number; hash: string };
  return { template_id: templateId, version_id: v.id, hash: v.hash };
}

export function listTemplates(db: Database) {
  return rows(
    z.object({ id: z.number(), name: z.string(), created_at: z.number() }),
    db.query("SELECT id, name, created_at FROM templates WHERE deleted_at IS NULL ORDER BY id DESC").all(),
  ).map((t) => {
    const latest = row(z.object({ id: z.number(), hash: z.string(), file: z.string().nullable(), created_at: z.number() }), db.query("SELECT id, hash, file, created_at FROM template_versions WHERE template_id = ? ORDER BY id DESC LIMIT 1").get(t.id));
    const countRow = row(z.object({ n: z.number() }), db.query("SELECT COUNT(*) AS n FROM template_versions WHERE template_id = ?").get(t.id));
    return {
      ...t,
      version_id: latest?.id ?? null,
      hash: latest?.hash ?? null,
      file: latest?.file ?? null,
      updated_at: latest?.created_at ?? t.created_at,
      version_count: countRow?.n ?? 0,
    };
  });
}

export function listTemplateVersions(db: Database, templateId: number) {
  const t = db.query("SELECT id FROM templates WHERE id = ? AND deleted_at IS NULL").get(templateId) as { id: number } | null;
  if (!t) throw new Refusal(404, `no strategy ${templateId}`);
  return rows(
    z.object({ id: z.number(), template_id: z.number(), hash: z.string(), file: z.string().nullable(), created_at: z.number() }),
    db.query("SELECT id, template_id, hash, file, created_at FROM template_versions WHERE template_id = ? ORDER BY id DESC").all(templateId),
  );
}

export function renameTemplate(db: Database, templateId: number, name: string): void {
  const res = db.query("UPDATE templates SET name = ? WHERE id = ? AND deleted_at IS NULL").run(name, templateId);
  if (!res.changes) throw new Refusal(404, `no strategy ${templateId}`);
}

export function deleteTemplate(db: Database, templateId: number): boolean {
  const res = db.query("UPDATE templates SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").run(Date.now(), templateId);
  if (!res.changes) throw new Refusal(404, `no strategy ${templateId}`);
  return true;
}

export function stopDeployments(db: Database, orbId: number): void {
  const lanes = rows(
    z.object({ deployment_id: z.number() }),
    db.query("SELECT DISTINCT b.deployment_id FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id WHERE o.id = ?").all(orbId),
  );
  for (const { deployment_id } of lanes) {
    if (activeLanesOf(db, deployment_id).length) continue;
    const d = getDeployment(db, deployment_id);
    if (isOneOf(DEPLOYMENT_WINDABLE, d.state)) windDown(db, deployment_id, "reduce", `its last lane, on orb ${orbId}, is gone`, { kind: "user" });
    else if (d.state === "winding_down") finishWindDown(db, deployment_id);
    else if (d.state === "awaiting_approval") move(db, deploymentMachine, "deployments", deployment_id, "awaiting_approval", "stopped");
  }
}

const InputsFileShape = z.looseObject({
  inputs: z
    .record(
      z.string(),
      z.looseObject({
        schema: z.record(z.string(), z.unknown()).optional(),
        by: z.string().optional(),
        default: z.unknown().optional(),
      }),
    )
    .optional(),
});

export function openValuesOfFile(file: string): { name: string; schema: Record<string, unknown> }[] {
  try {
    const parsed = InputsFileShape.safeParse(JSON.parse(file));
    if (!parsed.success || !parsed.data.inputs) return [];
    return Object.entries(parsed.data.inputs)
      .filter(([, inp]) => inp.by === "deploy" && inp.schema !== undefined)
      .map(([name, inp]) => ({ name, schema: inp.schema! }));
  } catch {
    return [];
  }
}

export function openDefaultsOfFile(file: string): Values {
  const out: Values = {};
  try {
    const parsed = InputsFileShape.safeParse(JSON.parse(file));
    if (!parsed.success || !parsed.data.inputs) return out;
    for (const [name, inp] of Object.entries(parsed.data.inputs)) {
      if (inp.by === "deploy" && typeof inp.default === "number") out[name] = inp.default;
    }
  } catch {
    // ignore
  }
  return out;
}

export type Fitted = { values: Values; warm_up?: number; reads?: unknown[] };
const FittedShape = z.object({ values: z.record(z.string(), z.number()), warm_up: z.number().optional(), reads: z.array(z.unknown()).optional() });
export const fittedOf = (d: Pick<Deployment, "fitted">): Fitted => (d.fitted ? FittedShape.parse(JSON.parse(d.fitted)) : { values: {} });

type ValueFrom = { source: "you" | "template" | "scout" | "chosen"; reason?: string };
type ValueSources = Record<string, ValueFrom>;
const ValueFromShape = z.union([
  z.string().transform((s) => ({ source: s as "you" | "template" | "scout" | "chosen" })),
  z.object({ source: z.enum(["you", "template", "scout", "chosen"]), reason: z.string().optional() }),
]);
const SourcesShape = z.record(z.string(), ValueFromShape);
const readSources = (s: string): ValueSources => SourcesShape.parse(JSON.parse(s));

const valuesHash = (db: Database, d: Deployment) =>
  canonicalHash({
    version_id: d.version_id,
    trade: d.trade,
    interval: d.interval,
    values: fittedOf(d).values,
    sources: readSources(d.sources),
    ...(d.file == null ? {} : { file: JSON.parse(d.file), surface_hash: d.surface_hash }),
    ...(d.explore == null ? {} : { explore: JSON.parse(d.explore) }),
    lanes: laneMap(db, d.id),
    bindings: bindingMap(db, d.id),
  });

export const deploymentView = (db: Database, d: Deployment) => {
  const tv = row(z.object({ template_id: z.number() }), db.query("SELECT template_id FROM template_versions WHERE id = ?").get(d.version_id));
  const srcs = readSources(d.sources);
  const allBindings = bindingsOf(db, d.id);
  return {
    ...d,
    template_id: tv?.template_id ?? null,
    orb_id: activeLanesOf(db, d.id)[0]?.orb_id ?? lanesOf(db, d.id)[0]?.orb_id ?? 0,
    sources: srcs,
    values_hash: valuesHash(db, d),
    approved_hash: d.approved_hash ?? null,
    lanes: Object.fromEntries(lanesOf(db, d.id).map((l) => [l.connection, { orb_id: l.orb_id, source: srcs[`lane:${l.connection}`]?.source ?? "you" }])),
    bindings: Object.fromEntries(
      allBindings.map((b) => [
        b.handle,
        { instance_id: b.instance_id, thread: b.thread, orb_id: b.orb_id, source: b.orb_id !== null ? (srcs[`lane:${b.handle}`]?.source ?? "you") : "sector" },
      ]),
    ),
  };
};

export function getDeployment(db: Database, id: number): Deployment {
  const d = db.query("SELECT * FROM deployments WHERE id = ?").get(id);
  if (!d) throw new Refusal(404, `no deployment ${id}`);
  return DeploymentRow.parse(d);
}

export const readDeployment = (db: Database, id: number) => deploymentView(db, getDeployment(db, id));

export const listDeployments = (db: Database, opts: { sectorId?: number } = {}) => {
  const list = (
    opts.sectorId === undefined
      ? db.query("SELECT id FROM deployments ORDER BY id DESC").all()
      : db.query("SELECT id FROM deployments WHERE sector_id = ? ORDER BY id DESC").all(opts.sectorId)
  ) as { id: number }[];
  return list.map(({ id }) => readDeployment(db, id));
};

export function approveDeployment(db: Database, id: number, shown: string) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    const freshHash = valuesHash(db, d);
    if (freshHash !== shown) throw new Refusal(409, `deployment ${id} isn't what you were shown; look at it again before approving`);
    if (d.state === "deployed") return deploymentView(db, d);
    if (d.state !== "awaiting_approval") throw new Refusal(409, `deployment ${id} is ${d.state}, so it can't be approved`);
    const r = db.query("SELECT sector_id, file FROM deployments WHERE id = ?").get(id) as { sector_id: number; file: string | null };
    requireInstalledIn(db, r.sector_id, threadsOfFile(r.file), `deployment #${id}`);
    db.query("UPDATE deployments SET approved_hash = ? WHERE id = ?").run(shown, id);
    move(db, deploymentMachine, "deployments", id, "awaiting_approval", "deployed");
    return readDeployment(db, id);
  }).immediate();
}

export function pauseDeployment(db: Database, id: number) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "paused") return deploymentView(db, d);
    if (d.state !== "deployed") throw new Refusal(409, `deployment ${id} is ${d.state}, so it can't be paused`);
    move(db, deploymentMachine, "deployments", id, "deployed", "paused");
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

export function undeployDeployment(db: Database, id: number, close?: boolean) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "stopped") return deploymentView(db, d);
    if (!isOneOf(DEPLOYMENT_RUNNING, d.state) && d.state !== "winding_down") throw new Refusal(409, `deployment ${id} is ${d.state}; decline it instead`);
    const open = openMissionsOf(db, id);
    if (open.length && close === undefined && d.state !== "winding_down") {
      throw new Refusal(409, `deployment ${id} holds ${open.length} open mission(s). Close them now, or keep them until they exit by themselves?`);
    }
    if (d.state !== "winding_down" || close) {
      windDown(db, id, close ? "flatten" : "reduce", close ? "you undeployed it, closing what it holds" : "you undeployed it, keeping what it holds until it exits", { kind: "user" });
    }
    return readDeployment(db, id);
  }).immediate();
}

export function declineDeployment(db: Database, id: number) {
  return db.transaction(() => {
    const d = getDeployment(db, id);
    if (d.state === "stopped") return deploymentView(db, d);
    if (d.state !== "awaiting_approval") throw new Refusal(409, `deployment ${id} is ${d.state}; undeploy it instead`);
    move(db, deploymentMachine, "deployments", id, "awaiting_approval", "stopped");
    return readDeployment(db, id);
  }).immediate();
}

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

const Explore = z.union([z.literal("once"), z.strictObject({ every: z.string().regex(/^[1-9][0-9]*[smhdw]$/) })]);

export function createDeployment(
  db: Database,
  c: { command_id: string; version_id: number; sector_id?: number; orb_id?: number; lanes?: Record<string, number>; trade?: unknown; interval?: string; values?: Values; file?: string; explore?: unknown },
) {
  const explore = c.explore === undefined ? null : Explore.parse(c.explore);
  const hash = canonicalHash(c);
  const seenRow = db.query("SELECT * FROM deployments WHERE command_id = ?").get(c.command_id);
  if (seenRow) {
    if (z.object({ command_hash: z.string() }).parse(seenRow).command_hash !== hash) {
      throw new Refusal(409, `command ${c.command_id} already made a different deployment`);
    }
    return { created: false, deployment: deploymentView(db, DeploymentRow.parse(seenRow)) };
  }
  const version = readVersion(db, c.version_id);
  if (!version) throw new Refusal(404, `no template version ${c.version_id}`);
  const file = c.file ?? version.file;
  if (!file) throw new Refusal(400, "strategy file is required");
  const trade = c.trade === undefined ? null : openable(c.trade);
  if (c.interval !== undefined) intervalMs(c.interval);

  const fileValues = { ...openDefaultsOfFile(file), ...(c.values ?? {}) };
  const effectiveFitted: Fitted | null = Object.keys(fileValues).length === 0 ? null : { values: fileValues };
  const sources: ValueSources = {};
  for (const name of Object.keys(fileValues)) sources[name] = c.values?.[name] !== undefined ? { source: "you" } : { source: "template" };
  if (c.trade !== undefined) sources.trade = { source: "you" };
  if (c.interval !== undefined) sources.interval = { source: "you" };

  const orb = c.orb_id !== undefined ? (db.query("SELECT sector_id, state FROM orbs WHERE id = ?").get(c.orb_id) as { sector_id: number; state: string } | null) : null;
  if (c.orb_id !== undefined) {
    if (!orb) throw new Refusal(404, `no orb ${c.orb_id}`);
    if (orb.state !== "connected") throw new Refusal(409, `orb ${c.orb_id} is ${orb.state}`);
  }
  const sectorId = c.sector_id ?? orb?.sector_id;
  if (sectorId === undefined) throw new Refusal(400, "which orb or sector does this deployment run in?");

  const requested: Record<string, number> = { ...(c.lanes ?? {}) };
  if (c.orb_id !== undefined) {
    const names = Object.keys(tradeConnectionsOf(file));
    if (names.length === 0) requested.trade = c.orb_id;
    else for (const name of names) requested[name] = c.orb_id;
  }
  const resolved = resolveLanes(db, sectorId, file, requested);
  const laneList = Object.entries(resolved.lanes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [connection, source] of Object.entries(resolved.sources)) {
    if (c.lanes?.[connection] !== undefined || source === "chosen") sources[`lane:${connection}`] = { source };
  }

  requireInstalledIn(db, sectorId, threadsOfFile(file), "this deployment");
  const { surface, surface_hash } = installedSurface(db);
  const answer = CheckAnswer.parse(composerCheck(file, surface));
  if (answer.passed !== true) throw new Refusal(400, answer.refusals?.[0]?.reason ?? "the strategy file failed its check");
  const unmet = meetsRooms(db, file, [...new Set(laneList.map(([, id]) => id))]);
  if (unmet) throw new Refusal(400, unmet);

  return db.transaction(() => {
    const deployment = db
      .query(
        `INSERT INTO deployments (sector_id, version_id, trade, interval, state, sources, fitted, file, surface, surface_hash, explore, command_id, command_hash, created_at)
         VALUES (?, ?, ?, ?, 'awaiting_approval', ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(
        sectorId,
        c.version_id,
        trade ? JSON.stringify(trade.json) : null,
        c.interval ?? null,
        JSON.stringify(sources),
        effectiveFitted ? JSON.stringify(effectiveFitted) : null,
        file,
        surface,
        surface_hash,
        explore === null ? null : JSON.stringify(explore),
        c.command_id,
        hash,
        Date.now(),
      ) as Record<string, unknown>;
    const depId = Number(deployment.id);
    for (const [connection, orb_id] of laneList) {
      const orbInst = db.query<{ instance_id: number | null }, [number]>("SELECT instance_id FROM orbs WHERE id = ?").get(orb_id);
      if (orbInst?.instance_id == null) throw new Refusal(409, `orb ${orb_id} has no attached instance`);
      db.query("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, ?, ?)").run(depId, connection, orbInst.instance_id);
    }
    const parsed = z.looseObject({ uses: z.record(z.string(), z.looseObject({ thread: z.string().optional() })).optional() }).safeParse(JSON.parse(file));
    if (parsed.success && parsed.data.uses) {
      for (const [handle, u] of Object.entries(parsed.data.uses)) {
        if (!u.thread || isHostHandle(u.thread)) continue;
        const instId = sectorDataInstanceId(db, sectorId, u.thread);
        if (instId === null) throw new Refusal(409, `this deployment uses ${u.thread}, which has no active instance in sector ${sectorId}`);
        db.query("INSERT OR IGNORE INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, ?, ?)").run(depId, handle, instId);
      }
    }
    return { created: true, deployment: deploymentView(db, DeploymentRow.parse(deployment)) };
  })();
}
