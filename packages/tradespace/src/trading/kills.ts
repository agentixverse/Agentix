import type { Database } from "bun:sqlite";
import { z } from "zod";
import { rows } from "@agentix/kernel";
import { BY_KINDS } from "@agentix/spec";
import { append, KILL_LEVELS, KillEntry, KillScope, type By } from "../activity/journal";
import type { Level } from "./engine";
import { closeExploration, homeOrbOf } from "./positions";

export const LEVELS = KILL_LEVELS;
export { refusal, type Act, type Level } from "./engine";
const STRENGTH: Record<Level, number> = { reduce: 1, flatten: 2, freeze: 3 };

export type KillScope = z.infer<typeof KillScope>;
type ScopeKind = KillScope["kind"];

type Lifter = "you" | "condition" | "final";
type Reason = { raisedBy: readonly By["kind"][]; scopes: readonly ScopeKind[]; levels: readonly Level[]; lifter: Lifter };

export const REASONS = {
  pressed: { raisedBy: ["user"], scopes: ["sector", "orb", "release", "strategy", "mission"], levels: LEVELS, lifter: "you" },
  threshold_reduce: { raisedBy: ["host"], scopes: ["sector", "tradespace"], levels: ["reduce"], lifter: "condition" },
  threshold_flatten: { raisedBy: ["host"], scopes: ["sector", "tradespace"], levels: ["flatten"], lifter: "you" },
  position_disputed: { raisedBy: ["host"], scopes: ["mission"], levels: ["freeze"], lifter: "condition" },
  no_statement: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  foreign_position: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  unexplained_money: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  finding: { raisedBy: ["compliance"], scopes: ["orb", "sector"], levels: ["reduce", "freeze"], lifter: "you" },
  unanswering: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  login_refused: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  unresolved_at_boot: { raisedBy: ["host"], scopes: ["orb"], levels: ["freeze"], lifter: "condition" },
  keeps_lying: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  fill_for_final: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "you" },
  mission_aborted: { raisedBy: ["host"], scopes: ["mission"], levels: ["flatten"], lifter: "condition" },
  close_failed: { raisedBy: ["host"], scopes: ["mission"], levels: ["reduce"], lifter: "you" },
  wound_down: { raisedBy: ["user"], scopes: ["strategy"], levels: ["reduce", "flatten"], lifter: "condition" },
  trust_revoked: { raisedBy: ["user"], scopes: ["release"], levels: ["reduce", "flatten"], lifter: "condition" },
} as const satisfies Record<string, Reason>;

export type ReasonName = keyof typeof REASONS;
export const ReasonName = z.custom<ReasonName>((v) => typeof v === "string" && Object.hasOwn(REASONS, v));

const KillSchema = KillEntry.extend({ reason: ReasonName });
export type Kill = z.infer<typeof KillSchema> & { by: By["kind"]; lifter: Lifter };

export class KillRefused extends Error {}

const AGENTS: readonly By["kind"][] = ["scout", "compliance"];
const scopeKey = (s: KillScope) => (s.kind === "tradespace" ? "tradespace" : s.kind === "release" ? `release-${s.hash}` : `${s.kind}-${s.id}`);

export function standingKills(db: Database, sectorId: number): Kill[] {
  const me = db.query("SELECT mode, state FROM sectors WHERE id = ?").get(sectorId) as { mode: string; state: string } | null;
  const fold = me?.mode === "live" && me?.state === "active";
  const ids = fold
    ? [
        sectorId,
        ...(db.query("SELECT id FROM sectors WHERE mode = 'live' AND state = 'active'").all() as { id: number }[])
          .map((r) => r.id)
          .filter((id) => id !== sectorId),
      ]
    : [sectorId];
  const entries = rows(
    z.object({ id: z.number(), sector_id: z.number(), type: z.enum(["kill", "kill.lifted"]), by_kind: z.enum(BY_KINDS), content: z.string() }),
    db.query(`SELECT id, sector_id, type, by_kind, content FROM journal WHERE sector_id IN (${ids.map(() => "?").join(",")}) AND type IN ('kill', 'kill.lifted') ORDER BY id`).all(...ids),
  );
  const open = new Map<string, Kill>();
  for (const e of entries) {
    const c: unknown = JSON.parse(e.content);
    if (e.type === "kill") {
      const k = KillSchema.parse(c);
      if (e.sector_id !== sectorId && k.scope.kind !== "tradespace") continue;
      open.set(k.id, { ...k, by: e.by_kind, lifter: REASONS[k.reason].lifter });
    } else {
      const { id } = z.object({ id: z.string() }).parse(c);
      if (e.sector_id !== sectorId) {
        const standing = open.get(id);
        if (!standing || standing.scope.kind !== "tradespace") continue;
      }
      open.delete(id);
    }
  }
  return [...open.values()];
}

export function raiseKill(
  db: Database,
  sectorId: number,
  k: { reason: ReasonName; scope: KillScope; level?: Level; detail?: string; why: string },
  by: By,
): Kill {
  const r: Reason = REASONS[k.reason];
  const level = k.level ?? r.levels[0]!;
  if (!r.raisedBy.includes(by.kind)) throw new KillRefused(`${by.kind} can't raise a ${k.reason} kill`);
  if (!r.scopes.includes(k.scope.kind)) throw new KillRefused(`a ${k.reason} kill can't cover a ${k.scope.kind}`);
  if (!r.levels.includes(level)) throw new KillRefused(`a ${k.reason} kill can't be ${level}`);
  if (AGENTS.includes(by.kind) && level === "flatten") throw new KillRefused("an agent can't raise flatten: closing everything isn't a model's call");
  const id = [k.reason, scopeKey(k.scope), ...(k.detail ? [k.detail] : [])].join(":");
  const standing = standingKills(db, sectorId).find((x) => x.id === id);
  const kill = { id, reason: k.reason, scope: k.scope, level, why: k.why };
  if (!standing) append(db, { sector_id: sectorId, mission_id: k.scope.kind === "mission" ? k.scope.id : null, type: "kill", by, content: kill });
  const scope = standing?.scope ?? k.scope;
  for (const sid of sectorsBound(db, sectorId, scope)) {
    for (const m of rows(ExploringRow, db.query("SELECT id, sector_id, deployment_id FROM missions WHERE sector_id = ? AND state = 'exploring'").all(sid))) {
      if (!explorationCovered(db, m, scope)) continue;
      try {
        db.transaction(() => closeExploration(db, m.id, { kind: "policy" }))();
      } catch {
        // Leave for next closer
      }
    }
  }
  return standing ?? { ...kill, by: by.kind, lifter: r.lifter };
}

export const sectorsBound = (db: Database, sectorId: number, scope: KillScope): number[] =>
  scope.kind === "tradespace"
    ? rows(z.object({ id: z.number() }), db.query("SELECT id FROM sectors WHERE mode = 'live' AND state = 'active'").all()).map((r) => r.id)
    : [sectorId];

const ExploringRow = z.object({ id: z.number(), sector_id: z.number(), deployment_id: z.number().nullable() });

export function explorationCovered(db: Database, m: { id: number; sector_id: number; deployment_id: number | null }, scope: KillScope): boolean {
  const lanes =
    m.deployment_id === null
      ? []
      : rows(
          z.object({ orb_id: z.number() }),
          db
            .query(
              `SELECT DISTINCT o.id AS orb_id FROM deployment_bindings b
               JOIN orbs o ON o.instance_id = b.instance_id
               WHERE b.deployment_id = ? AND b.stopped_at IS NULL`,
            )
            .all(m.deployment_id),
        ).map((l) => l.orb_id);
  return lanes.length
    ? lanes.every((orb) => covers(scope, missionTarget(db, m, orb)))
    : covers(scope, { sectorId: m.sector_id, missionId: m.id, strategyId: m.deployment_id });
}

export function liftKill(db: Database, sectorId: number, id: string, why: string, by: By, how: "asLifter" | "conditionMet"): boolean {
  const k = standingKills(db, sectorId).find((x) => x.id === id);
  if (!k) return false;
  const reason: Reason = REASONS[k.reason];
  const lifter = reason.lifter;
  if (AGENTS.includes(by.kind)) throw new KillRefused("an agent can stop things, never start them again");
  if (lifter === "final") throw new KillRefused(`a ${k.reason} kill is final`);
  if (how === "asLifter" && (lifter !== "you" || by.kind !== "user")) {
    throw new KillRefused(`this one ends on its own: ${k.why}. Lifting it by hand would bring it straight back, or be unsafe`);
  }
  if (how === "conditionMet" && lifter !== "condition") throw new KillRefused(`a ${k.reason} kill is lifted by you`);
  let closedOk = false;
  if (k.scope.kind === "mission") {
    const m = db.query("SELECT state FROM missions WHERE id = ?").get(k.scope.id) as { state: string } | null;
    closedOk = m?.state === "closed";
  }
  append(db, {
    sector_id: sectorId,
    mission_id: closedOk ? null : k.scope.kind === "mission" ? k.scope.id : null,
    type: "kill.lifted",
    by,
    content: { id, why },
  });
  return true;
}

export type Target = { sectorId: number; orbId?: number; missionId?: number; strategyId?: number | null; releases?: readonly string[] };

export const covers = (s: KillScope, t: Target): boolean =>
  s.kind === "tradespace" ||
  s.kind === "sector" ||
  (s.kind === "orb" && s.id === t.orbId) ||
  (s.kind === "mission" && s.id === t.missionId) ||
  (s.kind === "strategy" && s.id === t.strategyId) ||
  (s.kind === "release" && (t.releases ?? []).includes(s.hash));

export const killsOver = (db: Database, t: Target): Kill[] => {
  const kills = standingKills(db, t.sectorId);
  if (t.orbId === undefined) return kills.filter((k) => covers(k.scope, t));
  const disputed = (k: { id: string; scope: KillScope }): number | null => {
    const suffix = Number(k.id.match(/:orb-(\d+)$/)?.[1]);
    if (Number.isFinite(suffix) && suffix) return suffix;
    if (k.scope.kind === "mission") return homeOrbOf(db, k.scope.id) ?? null;
    return null;
  };
  return kills.filter((k) => {
    if (k.reason === "position_disputed" && k.scope.kind === "mission") {
      if (!covers(k.scope, t)) return false;
      const orb = disputed(k);
      return orb === null || orb === t.orbId;
    }
    return covers(k.scope, t);
  });
};

export const levelOf = (kills: readonly Kill[]): Level | null =>
  kills.reduce<Level | null>((top, k) => (top === null || STRENGTH[k.level] > STRENGTH[top] ? k.level : top), null);

export function missionTarget(db: Database, m: { id: number; sector_id: number; deployment_id: number | null }, orbId?: number): Target {
  const orb = orbId ?? homeOrbOf(db, m.id);
  return {
    sectorId: m.sector_id,
    ...(orb !== undefined ? { orbId: orb, releases: releasesOn(db, orb) } : {}),
    missionId: m.id,
    strategyId: m.deployment_id,
  };
}

export const orbTarget = (db: Database, sectorId: number, orbId: number): Target => ({ sectorId, orbId, releases: releasesOn(db, orbId) });

const releasesOn = (db: Database, orbId: number) =>
  rows(
    z.object({ release_hash: z.string() }),
    db.query("SELECT i.release_hash FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.id = ? AND i.state = 'attached'").all(orbId),
  ).map((r) => r.release_hash);
