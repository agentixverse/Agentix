import type { Database } from "bun:sqlite";
import { z } from "zod";
import { AssetList, fromKey } from "../modes/assets";
import { Amounts, isOneOf, Money, MoneyWire, move, newActionId, row, rows, sqlList } from "@agentix/kernel";
import { MISSION_CLOSABLE, MISSION_HOLDING, missionMachine } from "../lifecycle/machines";
import { parseStored } from "../threads/manifest";
import { asJson, declaresOrder, type OrderType, type ReadTrade, simulatesOrder } from "../modes";
import type { Instrument } from "../threads/market";
import { onPaper } from "../threads/paper";
import { byHash } from "../threads/releases";
import { append, type By } from "./journal";
import { decideClose, decideEntry, decideStart, decideStop, type Kills, type MissionView, type OrbView, Refused, type Refusal, type UsdMeasure } from "./engine";
import { killsOver, levelOf, missionTarget, orbTarget, type Target } from "./kills";
import { type Action, ActionRow, actionsOf, askedOf, closableOf, filledOf, getMission, isInFlight, type Mission, openingOf, positionOf } from "./positions";

// The only place an action is created. It checks and creates in one transaction, so two
// requests can't both spend the same room. Everything is rebuilt from the database; nothing a
// caller says about scope is believed.

export { Refused };

// A policy limit is in USD, whole at 8 places: one unit measures every trade (docs/concepts/policy.mdx).
const Limit = z.strictObject({ asset: z.literal("fiat:usd", { error: "a policy limit is in fiat:usd: one unit measures every trade" }), amount: z.string().regex(/^\d+$/) });
export const OrbPolicy = z.strictObject({
  // The lists this orb may open, if you limit it.
  assets: z.array(AssetList).optional(),
  max_per_trade: Limit.optional(),
  max_position: Limit.optional(),
  max_trades_per_day: z.number().int().min(0).optional(),
  max_out_per_day: Limit.optional(),
});
export const SectorPolicy = z.strictObject({
  max_open_missions: z.number().int().min(0).optional(),
  max_trades_per_run: z.number().int().min(0).optional(),
  max_trades_per_day: z.number().int().min(0).optional(),
  max_out_per_day: Limit.optional(),
  // Your mandate: the modes this sector may open. Unset, any built mode the thread declares.
  // Shorting is a mode of its own, so this is also where a short is allowed.
  modes: z.array(z.string().min(1)).min(1).optional(),
  // Enforced by the reflex, on each close and fill. `code` runs in its own sandbox. The effect is the
  // level of the kill a breach raises.
  thresholds: z.array(z.strictObject({ id: z.string().min(1), code: z.string().min(1), effect: z.enum(["reduce", "flatten"]) })).optional(),
  // What posts without you, in USD at 8 places. Unset, everything comes to you.
  auto_approve_usd: z.string().regex(/^\d+$/).optional(),
  // A difference this small is posted and blocks nothing. Unset, any difference goes to suspense.
  dust_usd: z.string().regex(/^\d+$/).optional(),
});

type OrbRow = { id: number; sector_id: number; state: string; policy: string };

export function requireOrb(db: Database, orbId: number): OrbRow & { sector_state: string; sector_policy: string } {
  const orb = db
    .query(
      `SELECT o.id, o.sector_id, o.state, o.policy, s.state AS sector_state, s.policy AS sector_policy
       FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?`
    )
    .get(orbId) as (OrbRow & { sector_state: string; sector_policy: string }) | null;
  if (!orb) throw new Refused("scope", `no orb ${orbId}`);
  if (orb.state !== "connected") throw new Refused("scope", `orb ${orbId} is ${orb.state}, so it can't act`);
  if (orb.sector_state !== "active") throw new Refused("scope", `sector ${orb.sector_id} is archived`);
  return orb;
}

/** The attached thread on this orb that declared this kind. It is config, never the asker's choice. */
export function threadFor(db: Database, orbId: number, kind: string): { id: number; release_hash: string; name: string } {
  const found = declaring(db, orbId, kind);
  if (!found.length) throw new Refused("kind", `no thread on orb ${orbId} declares ${kind}`);
  if (found.length > 1) throw new Refused("kind", `more than one thread on orb ${orbId} declares ${kind}`);
  return found[0]!;
}

/** The attached threads on an orb whose manifests declare this kind. */
function declaring(db: Database, orbId: number, kind: string) {
  const attached = rows(
    z.object({ id: z.number(), release_hash: z.string(), name: z.string(), manifest: z.string() }),
    db.query(
      `SELECT t.id, t.release_hash, t.name, r.manifest FROM threads t
       JOIN thread_registry r ON r.hash = t.release_hash WHERE t.orb_id = ? AND t.state = 'attached'`
    ).all(orbId)
  );
  return attached
    .filter((r) => {
      const c = parseStored(JSON.parse(r.manifest)).capabilities;
      return kind === "transfer" ? !!c.transfer : !!c.trade;
    })
    .map(({ manifest: _, ...thread }) => thread);
}

/** Only what the thread declared gets through. A close is never asked: it must always be able to go. */
export function requireDeclared(db: Database, threadId: number, ask: { type?: OrderType; mode?: string } = {}) {
  const r = row(z.object({ name: z.string(), orb_id: z.number(), manifest: z.string() }), db.query("SELECT t.name, t.orb_id, r.manifest FROM threads t JOIN thread_registry r ON r.hash = t.release_hash WHERE t.id = ?").get(threadId));
  if (!r) throw new Refused("kind", `no thread ${threadId}`);
  const trade = parseStored(JSON.parse(r.manifest)).capabilities.trade;
  if (!trade) throw new Refused("kind", `${r.name} doesn't declare trade`);
  if (ask.mode !== undefined && !trade[ask.mode]) throw new Refused("kind", `${r.name} doesn't declare ${ask.mode}`);
  if (!ask.type) return;
  // On paper an order must be one that can be simulated, and one the real thread declares.
  if (onPaper(db, r.orb_id) && !simulatesOrder(trade, ask.type)) throw new Refused("kind", `paper doesn't simulate ${ask.type} orders`);
  if (!declaresOrder(trade, ask.type)) throw new Refused("kind", `${r.name} doesn't declare ${ask.type} orders`);
}

/** What each open mission on an orb has committed: its position, and what its entry could still add. */
export function committedByMission(db: Database, orbId: number) {
  const missions = rows(z.object({ id: z.number(), assets: z.string().transform(fromKey), thread_id: z.number() }), db.query("SELECT id, assets, thread_id FROM missions WHERE orb_id = ? AND state != 'closed'").all(orbId));
  return missions.flatMap((m) => {
    const entry = actionsOf(db, m.id).find((a) => a.effect === "open");
    if (!entry) return [];
    const amount = positionOf(db, m.id) + (isInFlight(entry) ? askedOf(entry) - filledOf(db, entry.id) : 0n);
    const { mode, ticket } = openingOf(db, m.id)!;
    return [{ ...m, held: { ...mode.moves(ticket), amount: String(amount) } satisfies MoneyWire }];
  });
}

/** The sector's facts, as a threshold reads them. */
export function sectorFacts(d: Database, sectorId: number) {
  const realized = new Amounts();
  const fills = rows(z.object({ content: z.string() }), d.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'fill'").all(sectorId));
  for (const r of fills) {
    const pnl = z.object({ pnl: MoneyWire.optional() }).parse(JSON.parse(r.content)).pnl;
    if (pnl) realized.add(Money.from(pnl));
  }
  const open = row(z.object({ n: z.number() }), d.query(`SELECT COUNT(*) AS n FROM missions WHERE sector_id = ? AND state IN ${sqlList(MISSION_HOLDING)}`).get(sectorId))?.n ?? 0;
  return { open_missions: open, realized: realized.toRecord(), fills: fills.length };
}


// The door reads what the engine needs from the database, asks the engine, and writes what it
// decides. Every check lives in the engine once; a studio test asks the same functions.

const killsOn = (db: Database, t: Target): Kills => {
  const kills = killsOver(db, t);
  return { level: levelOf(kills), why: kills.map((k) => k.why), closesByYouOnly: kills.some((k) => k.reason === "no_statement") };
};

/** The orb as the engine sees it, or null when there is no such orb. */
export function orbView(db: Database, orbId: number): OrbView | null {
  const orb = row(
    z.object({ id: z.number(), sector_id: z.number(), state: z.string(), policy: z.string(), sector_state: z.string(), sector_policy: z.string() }),
    db.query(
      `SELECT o.id, o.sector_id, o.state, o.policy, s.state AS sector_state, s.policy AS sector_policy
       FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?`
    ).get(orbId)
  );
  if (!orb) return null;
  let rules: OrbView["rules"];
  try {
    rules = { orb: OrbPolicy.parse(JSON.parse(orb.policy)), sector: SectorPolicy.parse(JSON.parse(orb.sector_policy)) };
  } catch (error) {
    rules = { unreadable: (error as Error).message };
  }
  const open = rows(z.object({ assets: z.string() }), db.query("SELECT assets FROM missions WHERE orb_id = ? AND state != 'closed'").all(orbId));
  const openMissions = row(z.object({ n: z.number() }), db.query(`SELECT COUNT(*) AS n FROM missions WHERE sector_id = ? AND state IN ${sqlList(MISSION_HOLDING)}`).get(orb.sector_id))?.n ?? 0;
  const utcDayStart = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const orbToday = row(z.object({ n: z.number(), usd: z.number() }), db.query("SELECT COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd FROM actions WHERE orb_id = ? AND effect = 'open' AND state != 'failed' AND created_at >= ?").get(orbId, utcDayStart)) ?? { n: 0, usd: 0 };
  const sectorToday = row(z.object({ n: z.number(), usd: z.number() }), db.query("SELECT COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd FROM actions WHERE sector_id = ? AND effect = 'open' AND state != 'failed' AND created_at >= ?").get(orb.sector_id, utcDayStart)) ?? { n: 0, usd: 0 };
  return {
    id: orb.id,
    sectorId: orb.sector_id,
    state: orb.state,
    sectorActive: orb.sector_state === "active",
    traders: declaring(db, orbId, "trade").length,
    busy: new Set(open.map((m) => m.assets)),
    openMissions,
    orbTradesToday: orbToday.n,
    sectorTradesToday: sectorToday.n,
    orbOutTodayUsd: BigInt(Math.round(orbToday.usd)),
    sectorOutTodayUsd: BigInt(Math.round(sectorToday.usd)),
    rules,
    kills: killsOn(db, orbTarget(db, orb.sector_id, orb.id)),
  };
}

/** A mission as the engine sees it. */
export function missionView(db: Database, m: Mission): MissionView {
  const stop = activeStop(db, m);
  const tradesInMission = row(z.object({ n: z.number() }), db.query("SELECT COUNT(*) AS n FROM actions WHERE mission_id = ? AND effect = 'open' AND state != 'failed'").get(m.id))?.n ?? 0;
  return {
    id: m.id,
    assets: m.assets,
    state: m.state,
    position: positionOf(db, m.id),
    closable: closableOf(db, m.id),
    stop: stop ? { id: stop.id, cancelAsked: actionsOf(db, m.id).some((a) => a.effect === "cancel" && a.target_id === stop.id && a.state !== "failed") } : null,
    kills: killsOn(db, missionTarget(db, m)),
    tradesInMission,
  };
}

const refuse = (r: Refusal | null) => {
  if (r) throw new Refused(r.step, r.reason);
};

/** The pre-check and start_mission's guard: the same question, creating nothing. */
export function checkStart(db: Database, c: { orb_id: number; assets: AssetList; mode: string }, usd?: UsdMeasure) {
  const o = orbView(db, c.orb_id);
  if (!o) throw new Refused("scope", `no orb ${c.orb_id}`);
  refuse(decideStart({ ...o, usd }, c));
  requireDeclared(db, threadFor(db, c.orb_id, "trade").id, { mode: c.mode });
  return requireOrb(db, c.orb_id);
}

function mint(db: Database, a: Omit<Action, "id" | "state" | "mismatches" | "reason" | "created_at">, usd = 0n): Action {
  const id = newActionId();
  db.query(
    `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, target_id, trade, usd, state, started_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?)`
  ).run(id, a.sector_id, a.orb_id, a.mission_id, a.thread_id, a.kind, a.effect, a.target_id, a.trade === null ? null : JSON.stringify(a.trade), Number(usd), a.started_by, Date.now());
  return row(ActionRow, db.query("SELECT * FROM actions WHERE id = ?").get(id))!;
}

function requireOpen(db: Database, missionId: number): Mission {
  const m = getMission(db, missionId);
  if (!m) throw new Refused("mission", `no mission ${missionId}`);
  if (m.state === "closed") throw new Refused("mission", `mission ${missionId} is closed`);
  return m;
}

const activeStop = (db: Database, m: Mission) => actionsOf(db, m.id).find((a) => a.effect === "stop" && isInFlight(a));

/** The entry. Checks everything again: the answer the pre-check gave may be stale. */
export function admitEntry(db: Database, missionId: number, trade: ReadTrade, by: By, usd?: UsdMeasure): Action {
  const m = requireOpen(db, missionId);
  refuse(decideEntry({ ...orbView(db, m.orb_id)!, usd }, missionView(db, m), trade.mode.name, by.kind));
  requireDeclared(db, m.thread_id, { mode: trade.mode.name });
  return mint(db, {
    sector_id: m.sector_id, orb_id: m.orb_id, mission_id: m.id, thread_id: m.thread_id, kind: "trade", effect: "open",
    target_id: null, trade: trade.json, started_by: by.kind,
  }, usd?.trade ?? 0n);
}

/**
 * Closes pass `reduce` and risk limits, but only as far as what is left: the position minus closes
 * in flight, so two closes can't flip it short. A resting stop is cancelled first, or both
 * would fire. Returns what to send; null means there's nothing to do until something settles.
 */
export function admitClose(db: Database, missionId: number, by: By, partial?: bigint, cap?: bigint): Action | null {
  const m = requireOpen(db, missionId);
  const orb = row(z.object({ id: z.number(), state: z.string() }), db.query("SELECT id, state FROM orbs WHERE id = ?").get(m.orb_id))!;
  // Never more than the venue holds: a sell sized to a position that's gone could open a short.
  const view = missionView(db, m);
  const d = decideClose(orb, cap !== undefined && cap < view.closable ? { ...view, closable: cap } : view, by.kind, partial);
  if ("refusal" in d) throw new Refused(d.refusal.step, d.refusal.reason);
  if (d.closing && isOneOf(MISSION_CLOSABLE, m.state)) {
    move(db, missionMachine, "missions", m.id, m.state, "closing");
    const closingBy = by.kind === "composer" ? "block" : by.kind === "scout" ? "scout" : by.kind === "policy" ? "kill" : "user";
    append(db, { sector_id: m.sector_id, mission_id: m.id, type: "mission.closing", by, cause: String(m.id), content: { by: closingBy } });
  }
  if (!d.send) return null;
  if ("cancel" in d.send) {
    return mint(db, {
      sector_id: m.sector_id, orb_id: m.orb_id, mission_id: m.id, thread_id: m.thread_id, kind: "cancel", effect: "cancel",
      target_id: d.send.cancel, trade: null, started_by: by.kind,
    });
  }
  return mintClose(db, m, d.send.close, by);
}

/** What closes a mission: its mode's close of the trade it opened with, for this much of it. */
function closingTrade(db: Database, m: Mission, amount: bigint, trigger?: { price: string; instrument: Instrument | null }) {
  const { mode, ticket } = openingOf(db, m.id)!;
  const held = { ...mode.moves(ticket), amount: String(amount) };
  const close = mode.close(ticket, held, trigger?.price);
  return asJson(mode, trigger?.instrument ? mode.fit(close, trigger.instrument, null, "stop") : close);
}

function mintClose(db: Database, m: Mission, qty: bigint, by: By): Action {
  return mint(db, {
    sector_id: m.sector_id, orb_id: m.orb_id, mission_id: m.id, thread_id: m.thread_id, kind: "trade", effect: "close",
    target_id: null, trade: closingTrade(db, m, qty), started_by: by.kind,
  });
}

/** A stop that rests at the venue, so it holds while Agentix is offline. On the tick when the venue says it. */
export function admitStop(db: Database, missionId: number, triggerPrice: string, by: By, instrument: Instrument | null = null): Action {
  const m = requireOpen(db, missionId);
  const d = decideStop(orbView(db, m.orb_id)!, missionView(db, m), by.kind);
  if ("refusal" in d) throw new Refused(d.refusal.step, d.refusal.reason);
  requireDeclared(db, m.thread_id, { type: "stop_loss" });
  return mint(db, {
    sector_id: m.sector_id, orb_id: m.orb_id, mission_id: m.id, thread_id: m.thread_id, kind: "trade", effect: "stop",
    target_id: null, trade: closingTrade(db, m, d.qty, { price: triggerPrice, instrument }), started_by: by.kind,
  });
}

export function journalRefusal(db: Database, sectorId: number, missionId: number | null, effect: string, r: Refused) {
  append(db, { sector_id: sectorId, mission_id: missionId, type: "refused", by: { kind: "door" }, cause: missionId === null ? null : String(missionId), content: { mission_id: missionId, effect, step: r.step, reason: r.message } });
}
