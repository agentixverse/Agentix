import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row, rows } from "@agentix/kernel";
import type { Level } from "./engine";
import { BY_KINDS } from "@agentix/spec";
import { append, type By, KILL_LEVELS, KillEntry, KillScope } from "./journal";
import { closeExploration, homeOrbOf } from "./positions";

// The kill switch (docs/reference/laws/kill-switch.mdx). One way to stop, for every reason: a kill has a
// scope, a level, a registered reason and the lifter that reason fixes. Kills are journal entries,
// so they survive a restart, and they are a set: many stand at once and the strongest wins.

export const LEVELS = KILL_LEVELS;
export { type Act, type Level, refusal } from "./engine";
const STRENGTH: Record<Level, number> = { reduce: 1, flatten: 2, freeze: 3 };

export type KillScope = z.infer<typeof KillScope>;
type ScopeKind = KillScope["kind"];

/** Who ends a kill: you; its own condition being met, which only code can say; or nobody. */
type Lifter = "you" | "condition" | "final";
type Reason = { raisedBy: readonly By["kind"][]; scopes: readonly ScopeKind[]; levels: readonly Level[]; lifter: Lifter };

// The registry. A reason that isn't here can't be raised. The reasons the spec lists that nothing
// raises yet (the host stopping) arrive with the step that raises them.
export const REASONS = {
  /** You press it. */
  pressed: { raisedBy: ["user"], scopes: ["sector", "orb", "release", "strategy", "mission"], levels: LEVELS, lifter: "you" },
  /** A threshold with effect `reduce`: it lifts when the threshold clears. */
  threshold_reduce: { raisedBy: ["host"], scopes: ["sector", "tradespace"], levels: ["reduce"], lifter: "condition" },
  /** A threshold with effect `flatten`: closing everything was its call; reopening is yours. */
  threshold_flatten: { raisedBy: ["host"], scopes: ["sector", "tradespace"], levels: ["flatten"], lifter: "you" },
  /** A trade's position the venue doesn't agree with: its automatic actions freeze until the venue or you settle it. */
  position_disputed: { raisedBy: ["host"], scopes: ["mission"], levels: ["freeze"], lifter: "condition" },
  /** No statement from the platform: no new risk, and only closes you start. A statement arriving lifts it. */
  no_statement: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  /** A position Agentix never opened: never adopted. It lifts when it is gone, or you mark it outside Agentix's care. */
  foreign_position: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  /** Money nobody has explained, found by reconciliation: it lifts when suspense clears. */
  unexplained_money: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  /** Something the compliance officer, or an outside assistant you connected, thinks is wrong. Either can stop things, and only you lift it. */
  finding: { raisedBy: ["compliance"], scopes: ["orb", "sector"], levels: ["reduce", "freeze"], lifter: "you" },
  /** A thread not answering: it lifts when it answers, or at a restart. */
  unanswering: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  /** A thread says its login is the trouble: it lifts when a call succeeds, or at a restart. */
  login_refused: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  /** Actions unresolved at boot: it lifts when they are resolved, or you write them off. */
  unresolved_at_boot: { raisedBy: ["host"], scopes: ["orb"], levels: ["freeze"], lifter: "condition" },
  /** A thread that keeps reporting one action wrongly: it lifts on a correct answer. */
  keeps_lying: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "condition" },
  /** A fill for an action already final: money may have moved, so you look. */
  fill_for_final: { raisedBy: ["host"], scopes: ["orb"], levels: ["reduce"], lifter: "you" },
  /** A strategy hit a failure it didn't handle (a `call` without `try`): the mission is aborted, so nothing manages
   *  what it holds any more. Its resting orders are cancelled and its position closed; it lifts when the mission closes. */
  mission_aborted: { raisedBy: ["host"], scopes: ["mission"], levels: ["flatten"], lifter: "condition" },
  /** A close failed 3 times: no new risk on the mission until you look. */
  close_failed: { raisedBy: ["host"], scopes: ["mission"], levels: ["reduce"], lifter: "you" },
  /** You undeployed a strategy, or took your trust from what it reads: no new entries. It lifts when it stops. */
  wound_down: { raisedBy: ["user"], scopes: ["strategy"], levels: ["reduce", "flatten"], lifter: "condition" },
  /** You stopped trusting a release: it stays up only to close. It lifts when nothing is open on any orb that runs it. */
  trust_revoked: { raisedBy: ["user"], scopes: ["release"], levels: ["reduce", "flatten"], lifter: "condition" },
} as const satisfies Record<string, Reason>;
export type ReasonName = keyof typeof REASONS;
export const ReasonName = z.custom<ReasonName>((v) => typeof v === "string" && Object.hasOwn(REASONS, v));

const Kill = KillEntry.extend({ reason: ReasonName });
export type Kill = z.infer<typeof Kill> & { by: By["kind"]; lifter: Lifter };

export class KillRefused extends Error {}

// Agents can stop things and never start them: no flatten, and no lifting (rule 7).
const AGENTS: readonly By["kind"][] = ["scout", "compliance"];

const scopeKey = (s: KillScope) => (s.kind === "tradespace" ? "tradespace" : s.kind === "release" ? `release-${s.hash}` : `${s.kind}-${s.id}`);

/** Every kill standing in a sector, read from its journal: raised and not yet lifted.
 *
 * A tradespace-scoped kill stands in whichever live sector's journal raised it, so an active live
 * sector folds in the tradespace-scoped kills recorded across every active live sector's journal,
 * in global journal `id` order: a live sector created while a tradespace kill stands sees it, and a
 * lift recorded in any active live sector lifts it for all of them. A paper sector never folds:
 * a tradespace kill is never visible to it. */
export function standingKills(db: Database, sectorId: number): Kill[] {
  const me = db.query("SELECT mode, state FROM sectors WHERE id = ?").get(sectorId) as { mode: string; state: string } | null;
  const fold = me?.mode === "live" && me?.state === "active";
  const ids = fold ? [sectorId, ...((db.query("SELECT id FROM sectors WHERE mode = 'live' AND state = 'active'").all() as { id: number }[]).map((r) => r.id).filter((id) => id !== sectorId))] : [sectorId];
  const entries = rows(
    z.object({ id: z.number(), sector_id: z.number(), type: z.enum(["kill", "kill.lifted"]), by_kind: z.enum(BY_KINDS), content: z.string() }),
    db.query(`SELECT id, sector_id, type, by_kind, content FROM journal WHERE sector_id IN (${ids.map(() => "?").join(",")}) AND type IN ('kill', 'kill.lifted') ORDER BY id`).all(...ids)
  );
  const open = new Map<string, Kill>();
  for (const e of entries) {
    const c: unknown = JSON.parse(e.content);
    if (e.type === "kill") {
      const k = Kill.parse(c);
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

/**
 * Raises a kill, if this one isn't already standing. Raising is always allowed to whoever the
 * reason lists; anyone else, a scope or level the reason doesn't have, or an agent asking for
 * `flatten`, is refused.
 */
export function raiseKill(
  db: Database,
  sectorId: number,
  k: { reason: ReasonName; scope: KillScope; level?: Level; detail?: string; why: string },
  by: By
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
  // A kill never waits on its closes (the manager, 2026-11-22: door rule 23's safety kill outranks missions rule 9's same-commit close).
  // composer/missions.9: each exploration the kill covers, in every sector it binds, closes in its own savepoint after the kill;
  // one that fails stays exploring for the next closer (boot, a standing kill's exitScope, the next raise, even of this kill).
  const scope = standing?.scope ?? k.scope;
  for (const sid of sectorsBound(db, sectorId, scope)) {
    for (const m of rows(ExploringRow, db.query("SELECT id, sector_id, deployment_id FROM missions WHERE sector_id = ? AND state = 'exploring'").all(sid))) {
      if (!explorationCovered(db, m, scope)) continue;
      try {
        db.transaction(() => closeExploration(db, m.id, { kind: "policy" }))();
      } catch (error) {
        console.log(JSON.stringify({ at: Date.now(), event: "kill-close-failed", kill: id, mission: m.id, reason: error instanceof Error ? error.message : String(error) }));
      }
    }
  }
  return standing ?? { ...kill, by: by.kind, lifter: r.lifter };
}

/** The sectors a kill binds: a tradespace kill every active live sector, never paper (build plan 8.1b); any other, its own. */
export const sectorsBound = (db: Database, sectorId: number, scope: KillScope): number[] =>
  scope.kind === "tradespace" ? rows(z.object({ id: z.number() }), db.query("SELECT id FROM sectors WHERE mode = 'live' AND state = 'active'").all()).map((r) => r.id) : [sectorId];

const ExploringRow = z.object({ id: z.number(), sector_id: z.number(), deployment_id: z.number().nullable() });

/**
 * Whether a kill covers an exploration (D6). It has traded nowhere yet, so it has no orb of its own: it is
 * covered when the kill covers it on every lane its deployment still runs, since on any other lane it can
 * still find a trade. With no lanes, only the scopes above the orb decide: never an orb it once acted on.
 */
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
  return lanes.length ? lanes.every((orb) => covers(scope, missionTarget(db, m, orb))) : covers(scope, { sectorId: m.sector_id, missionId: m.id, strategyId: m.deployment_id });
}

/**
 * Ends one kill, and only that one. `asLifter` is you lifting it, allowed only for a kill you
 * lift; `conditionMet` is code that has seen the kill's own condition happen, allowed only for a
 * kill that ends on one. Agents never lift, and a final kill never ends.
 */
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
  // verified dispute cleanup after closure: journal replay only needs content.id, so the lift may be
  // written without a mission reference once the mission is closed.
  let closedOk = false;
  if (k.scope.kind === "mission") {
    const m = db.query("SELECT state FROM missions WHERE id = ?").get(k.scope.id) as { state: string } | null;
    closedOk = m?.state === "closed";
  }
  append(db, { sector_id: sectorId, mission_id: closedOk ? null : k.scope.kind === "mission" ? k.scope.id : null, type: "kill.lifted", by, content: { id, why } });
  return true;
}

/** What a kill can cover: a mission, and every scope above it. An orb alone leaves the mission out. */
export type Target = { sectorId: number; orbId?: number; missionId?: number; strategyId?: number | null; releases?: readonly string[] };

export const covers = (s: KillScope, t: Target) =>
  s.kind === "tradespace" ||
  s.kind === "sector" ||
  (s.kind === "orb" && s.id === t.orbId) ||
  (s.kind === "mission" && s.id === t.missionId) ||
  (s.kind === "strategy" && s.id === t.strategyId) ||
  (s.kind === "release" && (t.releases ?? []).includes(s.hash));

/** Every kill over a thing: its own, and those of every scope above it. Kills are per sector. */
export const killsOver = (db: Database, t: Target) => {
  const kills = standingKills(db, t.sectorId);
  if (t.orbId === undefined) return kills.filter((k) => covers(k.scope, t));
  // A position dispute is a statement about one orb: it freezes only that orb's lane for its mission.
  // Every other kind keeps its scope exactly as it was.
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

/** The strongest level over a thing, or null when nothing covers it: freeze over flatten over reduce. */
export const levelOf = (kills: readonly Kill[]): Level | null =>
  kills.reduce<Level | null>((top, k) => (top === null || STRENGTH[k.level] > STRENGTH[top] ? k.level : top), null);

/** The target a mission is on one orb: itself, its strategy, that orb, the releases on it, its sector. */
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


