import type { Database } from "bun:sqlite";
import { z } from "zod";
import { OrbPolicy, SectorPolicy, TradespacePolicy } from "@agentix/spec";
import { AssetList, assetsKey, sameAssets } from "../modes/assets";
import { Amounts, isOneOf, Money, MoneyWire, move, newActionId, row, rows, sqlList } from "@agentix/kernel";
import { MISSION_CLOSABLE, MISSION_HOLDING, missionMachine } from "../lifecycle/machines";
import { parseStored } from "../threads/manifest";
import { asJson, type Asked, baseOf, declaresOrder, type Exit, type OrderType, type ReadTrade, simulatesOrder } from "../modes";
import { places, scaled, type Instrument } from "../threads/market";
import { onPaper } from "../threads/paper";
import { byHash } from "../threads/releases";
import { append, type By } from "./journal";
import { decideClose, decideEntry, decideStart, decideStop, type Kills, type MissionView, type OrbView, Refused, type Refusal, type UsdMeasure } from "./engine";
import { killsOver, levelOf, missionTarget, orbTarget, type Target } from "./kills";
import { type Action, ActionRow, actionsOf, askedOf, closableOf, closableOfTrade, filledOf, getAction, getMission, heldOfTrade, isEntry, isInFlight, type Mission, orbsOf, positionOf, positionsOf, quoteSpentOf, tradeOf, tradesOf } from "./positions";

// The only place an action is created. It checks and creates in one transaction, so two
// requests can't both spend the same room. Everything is rebuilt from the database; nothing a
// caller says about scope is believed.

export { Refused };

/** Thrown when AGENTIX_DEMO_MAX_TRADES is reached; carries HTTP 403 while remaining a Refused for door/trading journaling. */
export class DemoTradeLimitRefused extends Refused {
  readonly status = 403 as const;
  constructor(message: string) {
    super("policy", message);
  }
}

let configuredDemoMaxTrades: number | null = null;
export function setDemoMaxTrades(limit: number | null) {
  configuredDemoMaxTrades = limit;
}

export { OrbPolicy, SectorPolicy, TradespacePolicy };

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

/** The orb's network thread, when it declares this kind. An orb has one thread, so this is config, never the asker's choice. */
export function threadFor(db: Database, orbId: number, kind: "trade" | "transfer"): { id: number; release_hash: string; name: string } {
  const t = row(
    z.object({ id: z.number(), release_hash: z.string(), name: z.string(), manifest: z.string() }),
    db.query(
      `SELECT i.id, i.release_hash, i.thread AS name, r.manifest FROM orbs o
       JOIN instances i ON i.id = o.instance_id
       JOIN thread_registry r ON r.hash = i.release_hash
       WHERE o.id = ? AND i.state = 'attached'`
    ).get(orbId)
  );
  const c = t && parseStored(JSON.parse(t.manifest)).capabilities;
  if (!t || !(kind === "transfer" ? c?.transfer : c?.trade)) throw new Refused("kind", `no thread on orb ${orbId} declares ${kind}`);
  return { id: t.id, release_hash: t.release_hash, name: t.name };
}

export function requireDeclared(db: Database, threadId: number, ask: { type?: OrderType; mode?: string; brackets?: boolean } = {}) {
  const r = row(
    z.object({ name: z.string(), orb_id: z.number().nullable(), manifest: z.string() }),
    db
      .query(
        `SELECT i.thread AS name, o.id AS orb_id, r.manifest FROM instances i
         JOIN thread_registry r ON r.hash = i.release_hash
         LEFT JOIN orbs o ON o.instance_id = i.id
         WHERE i.id = ?`,
      )
      .get(threadId),
  );
  if (!r) throw new Refused("kind", `no thread ${threadId}`);
  const trade = parseStored(JSON.parse(r.manifest)).capabilities.trade;
  if (!trade) throw new Refused("kind", `${r.name} doesn't declare trade`);
  if (ask.mode !== undefined && !trade[ask.mode]) throw new Refused("kind", `${r.name} doesn't declare ${ask.mode}`);
  if (ask.brackets) {
    const setting = ask.mode !== undefined ? trade[ask.mode] : Object.values(trade).find((s) => s.brackets);
    if (!setting?.brackets) throw new Refused("kind", `${r.name} doesn't declare brackets`);
  }
  if (!ask.type) return;
  const effectiveType: OrderType = ask.type === ("close" as OrderType) ? "market" : ask.type;
  if (r.orb_id !== null && onPaper(db, r.orb_id) && !simulatesOrder(trade, effectiveType)) throw new Refused("kind", `paper doesn't simulate ${ask.type} orders`);
  if (!declaresOrder(trade, effectiveType)) throw new Refused("kind", `${r.name} doesn't declare ${ask.type} orders`);
}

/** What each open mission's trades on an orb have committed: its position, and what its entries could still add. */
export function committedByMission(db: Database, orbId: number) {
  const entries = rows(
    z.object({ id: z.number(), thread_id: z.number() }),
    db.query("SELECT DISTINCT a.mission_id AS id, a.thread_id FROM actions a JOIN missions m ON m.id = a.mission_id WHERE a.orb_id = ? AND m.state != 'closed'").all(orbId)
  );
  return entries.flatMap((m) =>
    tradesOf(db, m.id)
      .filter((entry) => entry.orb_id === orbId && entry.thread_id === m.thread_id)
      .flatMap((entry) => {
        const { mode, ticket } = tradeOf(entry);
        const size = mode.moves(ticket);
        // An in-flight spend commits what its fills already hold, and the spend that hasn't filled yet: beside each other, never clobbered. The spend remainder never goes below zero.
        if (size.kind === "spend" && isInFlight(entry)) {
          const heldBase = heldOfTrade(db, entry.id);
          const remaining = BigInt(size.spend.amount) - quoteSpentOf(db, entry.id);
          return [...(heldBase > 0n ? [{ ...baseOf(size), amount: String(heldBase) }] : []), ...(remaining > 0n ? [{ ...size.spend, amount: String(remaining) }] : [])].map((held) => ({ ...m, assets: ticket.assets, held }));
        }
        const held = { ...baseOf(size), amount: String(heldOfTrade(db, entry.id) + (size.kind === "spend" ? 0n : (isInFlight(entry) ? askedOf(entry) - filledOf(db, entry.id) : 0n))) };
        return [{ ...m, assets: ticket.assets, held }];
      })
  );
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

/** Every active live sector's facts, summed: what a tradespace threshold reads. Paper never counts. */
export function tradespaceFacts(d: Database) {
  const ids = (d.query("SELECT id FROM sectors WHERE mode = 'live' AND state = 'active'").all() as { id: number }[]).map((r) => r.id);
  const realized = new Amounts();
  let open = 0;
  let fills = 0;
  for (const id of ids) {
    for (const r of rows(z.object({ content: z.string() }), d.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'fill'").all(id))) {
      const pnl = z.object({ pnl: MoneyWire.optional() }).parse(JSON.parse(r.content)).pnl;
      if (pnl) realized.add(Money.from(pnl));
      fills++;
    }
    open += row(z.object({ n: z.number() }), d.query(`SELECT COUNT(*) AS n FROM missions WHERE sector_id = ? AND state IN ${sqlList(MISSION_HOLDING)}`).get(id))?.n ?? 0;
  }
  return { open_missions: open, realized: realized.toRecord(), fills };
}


// The door reads what the engine needs from the database, asks the engine, and writes what it
// decides. Every check lives in the engine once; a studio test asks the same functions.

const killsOn = (db: Database, t: Target): Kills => {
  const kills = killsOver(db, t);
  return { level: levelOf(kills), why: kills.map((k) => k.why), closesByYouOnly: kills.some((k) => k.reason === "no_statement") };
};

/** The tradespace's own policy: the first layer (build plan 8.1b). The table arrives with migration 0040; an older database simply doesn't have the layer. */
export function tradespacePolicy(db: Database): { thresholds: { id: string; code: string; effect: "reduce" | "flatten" }[]; max_at_risk_usd?: { asset: "fiat:usd"; amount: string } } {
  const row = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tradespace_policy'").get();
  if (!row) return { thresholds: [] };
  const text = db.query("SELECT policy FROM tradespace_policy WHERE id = 1").get() as { policy: string } | null;
  if (!text) return { thresholds: [] };
  const parsed = TradespacePolicy.parse(JSON.parse(text.policy));
  return { thresholds: parsed.thresholds ?? [], ...(parsed.max_at_risk_usd ? { max_at_risk_usd: parsed.max_at_risk_usd } : {}) };
}
/** The orb as the engine sees it, or null when there is no such orb. Pass `strategyId` to include strategy-scoped kills. */
export function orbView(db: Database, orbId: number, strategyId?: number): OrbView | null {
  const orb = row(
    z.object({ id: z.number(), sector_id: z.number(), sector_mode: z.string(), state: z.string(), policy: z.string(), sector_state: z.string(), sector_policy: z.string() }),
    db.query(
      `SELECT o.id, o.sector_id, s.mode AS sector_mode, o.state, o.policy, s.state AS sector_state, s.policy AS sector_policy
       FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?`
    ).get(orbId)
  );
  if (!orb) return null;
  let rules: OrbView["rules"];
  try {
    const tradePolicy = tradespacePolicy(db);
    // The tradespace layer applies over live sectors only; a paper sector's trades are not measured.
    const tAttach = tradePolicy.max_at_risk_usd && orb.sector_mode === "live" ? { tradespace: { max_at_risk_usd: tradePolicy.max_at_risk_usd } } : {};
    rules = { orb: OrbPolicy.parse(JSON.parse(orb.policy)), sector: SectorPolicy.parse(JSON.parse(orb.sector_policy)), ...tAttach };
  } catch (error) {
    rules = { unreadable: (error as Error).message };
  }
  const openMissions = row(z.object({ n: z.number() }), db.query(`SELECT COUNT(*) AS n FROM missions WHERE sector_id = ? AND state IN ${sqlList(MISSION_HOLDING)}`).get(orb.sector_id))?.n ?? 0;
  const utcDayStart = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const orbToday = row(z.object({ n: z.number(), usd: z.number() }), db.query("SELECT COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd FROM actions WHERE orb_id = ? AND trade_id = id AND kind = 'trade' AND state != 'failed' AND created_at >= ?").get(orbId, utcDayStart)) ?? { n: 0, usd: 0 };
  const sectorToday = row(z.object({ n: z.number(), usd: z.number() }), db.query("SELECT COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd FROM actions WHERE sector_id = ? AND trade_id = id AND kind = 'trade' AND state != 'failed' AND created_at >= ?").get(orb.sector_id, utcDayStart)) ?? { n: 0, usd: 0 };
  return {
    id: orb.id,
    sectorId: orb.sector_id,
    state: orb.state,
    sectorActive: orb.sector_state === "active",
    trades: (() => {
      try {
        return !!threadFor(db, orbId, "trade");
      } catch {
        return false;
      }
    })(),
    openMissions,
    orbTradesToday: orbToday.n,
    sectorTradesToday: sectorToday.n,
    orbOutTodayUsd: BigInt(Math.round(orbToday.usd)),
    sectorOutTodayUsd: BigInt(Math.round(sectorToday.usd)),
    rules,
    kills: killsOn(db, { ...orbTarget(db, orb.sector_id, orb.id), ...(strategyId === undefined ? {} : { strategyId }) }),
  };
}

/** A mission as the engine sees it, on one orb and for one coin (the asked trade's coin when there is one). */
export function missionView(db: Database, m: Mission, orbId: number, assets?: AssetList): MissionView {
  const trades = tradesOf(db, m.id).filter((a) => a.orb_id === orbId);
  const tradeAssets = assets ?? (trades[0] ? tradeOf(trades[0]).ticket.assets : []);
  const first = trades.find((a) => sameAssets(tradeOf(a).ticket.assets, tradeAssets)) ?? trades[0];
  const coin = first ? baseOf(tradeOf(first).mode.moves(tradeOf(first).ticket)).asset : undefined;
  const stop = activeStop(db, m, coin, orbId);
  const unknownOpen = coin !== undefined && trades.some((a) => a.state === "unknown" && baseOf(tradeOf(a).mode.moves(tradeOf(a).ticket)).asset === coin);
  return {
    id: m.id,
    assets: tradeAssets,
    state: m.state,
    position: coin === undefined ? 0n : positionOf(db, m.id, coin, orbId),
    closable: coin === undefined ? 0n : closableOf(db, m.id, coin, orbId),
    stop: stop ? { id: stop.id, cancelAsked: actionsOf(db, m.id).some((a) => a.kind === "cancel" && a.target_id === stop.id && a.state !== "failed"), triggerPrice: stopTriggerOf(tradeOf(stop).ticket) } : null,
    kills: killsOn(db, missionTarget(db, m, orbId)),
    tradesInMission: tradesOf(db, m.id).length,
    unknownOpen,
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

function mint(db: Database, a: Omit<Action, "id" | "state" | "mismatches" | "reason" | "created_at" | "trade_id" | "decided_price" | "expect" | "ask_block" | "resting_at"> & { trade_id?: string }, usd = 0n): Action {
  const id = newActionId();
  const tradeId = a.trade_id ?? id;
  db.query(
    `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, decided_price, expect, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, NULL, NULL, ?)`
  ).run(id, a.sector_id, a.orb_id, a.mission_id, a.thread_id, a.kind, a.target_id, a.trade === null ? null : JSON.stringify(a.trade), Number(usd), tradeId, a.started_by, Date.now());
  return row(ActionRow, db.query("SELECT * FROM actions WHERE id = ?").get(id))!;
}

/** An adopted position's opening (reconciliation.mdx, adopting): the door records it as done, from the statement, and
 * sends nothing. Only the door creates an action (door rule 1). The caller holds the transaction. */
export function recordAdopted(db: Database, a: { sector_id: number; orb_id: number; mission_id: number; thread_id: number; trade: unknown }, at: number): string {
  const id = newActionId();
  db.query(
    `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, created_at)
     VALUES (?, ?, ?, ?, ?, 'trade', NULL, ?, 0, ?, 'done', 'user', ?)`
  ).run(id, a.sector_id, a.orb_id, a.mission_id, a.thread_id, JSON.stringify(a.trade), id, at);
  return id;
}

function requireOpen(db: Database, missionId: number): Mission {
  const m = getMission(db, missionId);
  if (!m) throw new Refused("mission", `no mission ${missionId}`);
  if (m.state === "closed") throw new Refused("mission", `mission ${missionId} is closed`);
  return m;
}

/** The trigger price of a resting stop or oco's stop leg (overview rule 12, 9.4f). */
export const stopTriggerOf = (ticket: { type?: string; trigger_price?: string; stop_loss?: { trigger_price?: string } }): string | undefined =>
  ticket.type === "oco" ? ticket.stop_loss?.trigger_price : ticket.trigger_price;

export const activeStop = (db: Database, m: Mission, coin?: string, orbId?: number) => actionsOf(db, m.id).find((a) => {
  if (a.kind !== "trade" || a.trade === null || isEntry(a) || !isInFlight(a)) return false;
  if (orbId !== undefined && a.orb_id !== orbId) return false;
  const t = tradeOf(a);
  return (t.ticket.type === "stop_loss" || t.ticket.type === "stop_loss_limit" || t.ticket.type === "oco") && (coin === undefined || baseOf(t.mode.moves(t.ticket)).asset === coin);
});

export function admitEntry(db: Database, missionId: number, orbId: number, trade: ReadTrade, by: By, usd?: UsdMeasure, demoMaxTrades?: number | null): Action {
  const caller = by;
  const m = requireOpen(db, missionId);
  const o = orbView(db, orbId);
  if (!o) throw new Refused("scope", `no orb ${orbId}`);
  const cap = demoMaxTrades !== undefined ? demoMaxTrades : configuredDemoMaxTrades;
  if (cap !== null) {
    const count = row(z.object({ n: z.number() }), db.query("SELECT COUNT(*) AS n FROM actions WHERE trade_id = id AND kind = 'trade' AND state != 'failed'").get())?.n ?? 0;
    if (count >= cap) {
      throw new DemoTradeLimitRefused(`demo trade limit reached (${cap} trades max per workspace); you can still close open positions`);
    }
  }
  // Mode shape rules come before thread declarations and paper simulation (spot overview "Refused when", D5).
  const openWhy = trade.mode.openProblem(trade.ticket);
  if (openWhy) throw new Refused("kind", openWhy);
  refuse(decideEntry({ ...o, usd }, missionView(db, m, orbId, trade.ticket.assets), trade.mode.name, caller.kind));
  const thread = threadFor(db, orbId, "trade");
  requireDeclared(db, thread.id, { mode: trade.mode.name, type: trade.ticket.type, brackets: !!(trade.ticket.stop_loss || trade.ticket.take_profit) });
  return mint(db, {
    sector_id: m.sector_id, orb_id: orbId, mission_id: m.id, thread_id: thread.id, kind: "trade",
    target_id: null, trade: trade.json, started_by: caller.kind,
  }, usd?.trade ?? 0n);
}

/**
 * Closes pass `reduce` and risk limits, but only as far as what is left: the position minus closes
 * in flight, so two closes can't flip it short. A resting stop is cancelled first, or both
 * would fire. With no trade named, a sell is split first-in, first-out over the mission's trades.
 * A mission that holds several coins is walked coin by coin, oldest first.
 * Returns what to send; null means there's nothing to do until something settles.

 */
/** An amount on its venue's lot step, floored down in ticket units: never above the request. */
function floorLot(amount: bigint, i: Instrument, decimals: number): bigint {
  if (amount <= 0n) return amount;
  const at = Math.max(18, decimals, places(i.lot_step), places(i.min_qty ?? "0"));
  const unit = 10n ** BigInt(at - decimals);
  const step = scaled(i.lot_step, at);
  if (step <= 0n) return amount;
  // An amount is on the grid iff amount × unit ≡ 0 (mod step). With
  // unit' = unit/g, step' = step/g coprime, that's iff amount ≡ 0 (mod step')
  // in ticket units. Scaling down from at-units first can produce 1.98 → 1.
  let gcd = step;
  let rest = unit;
  while (rest !== 0n) { const t = gcd % rest; gcd = rest; rest = t; }
  const stepUnits = step / gcd;
  return amount - (amount % stepUnits);
}

export function admitClose(db: Database, missionId: number, by: By, partial?: bigint, cap?: bigint, tradeId?: string, placed?: Placed, orbId?: number, lots?: ReadonlyMap<string, Instrument>): Action[] | null {
  const m = requireOpen(db, missionId);
  let trades = tradesOf(db, m.id);
  if (tradeId !== undefined) {
    const target = getAction(db, tradeId);
    if (!target || target.mission_id !== m.id || !isEntry(target)) throw new Refused("mission", `trade ${tradeId} is not a trade of mission ${m.id}`);
    trades = [target];
  } else if (orbId !== undefined) {
    trades = trades.filter((a) => a.orb_id === orbId);
  }
  if (!trades.length) throw new Refused("mission", `mission ${m.id} has no trade to close`);
  const keyOf = (a: Action) => { const t = tradeOf(a); return `${a.orb_id}:${assetsKey(t.ticket.assets)} ${t.mode.heldAs(t.ticket)}`; };
  const groups = new Map<string, Action[]>();
  for (const entry of trades) {
    const group = groups.get(keyOf(entry));
    if (group) group.push(entry); else groups.set(keyOf(entry), [entry]);
  }
  const out: Action[] = [];
  let closingRecorded = false;
  for (const group of groups.values()) {
    const first = group[0]!;
    // An exit of another type than market is the thread's to serve (order rule 1), as an entry's is.
    if (placed && placed.exit.type !== "market") requireDeclared(db, first.thread_id, { type: placed.exit.type });
    const orb = row(z.object({ id: z.number(), state: z.string() }), db.query("SELECT id, state FROM orbs WHERE id = ?").get(first.orb_id))!;
    const assets = tradeOf(first).ticket.assets;
    const view = missionView(db, m, first.orb_id, assets);
    // A sell sized `"held"` (door rule 29) is one trade's unlocked closable, worked out here, inside the transaction,
    // as an unsized stop is (admitStopInner), and never more than the venue says it holds (the cap, rules 13 to 15);
    // the fit puts it on the lot step and refuses nothing.
    let groupPartial = partial;
    if (placed?.asked === "held") {
      const holding = tradesOf(db, m.id).filter((a) => keyOf(a) === keyOf(first) && closableOfTrade(db, a.id) > 0n);
      if (holding.length > 1) throw new Refused("policy", `a sell sized "held" is of one trade, and mission ${m.id} holds this coin in ${holding.length}`);
      // Pick the holding trade inside this group when tradeId wasn't pinned; if this single-trade call targets
      // a sold-out trade while another holds it, skip it so the holding trade's own call sizes it.
      const holder = holding.length === 1 ? group.find((a) => a.id === holding[0]!.id) : first;
      if (!holder) continue;
      const own = closableOfTrade(db, holder.id);
      const least = [view.closable, own, ...(cap !== undefined ? [cap] : [])].reduce((a, b) => (b < a ? b : a));
      if (least <= 0n) throw new Refused("policy", "nothing is held to sell");
      groupPartial = least;
    }
    const d = decideClose(orb, cap !== undefined && cap < view.closable ? { ...view, closable: cap } : view, by.kind, groupPartial);
    if ("refusal" in d) throw new Refused(d.refusal.step, d.refusal.reason);
    // The flipped `closing` intent is mission-wide: the sweep would take every lane flat. The guard is per-orb:
    // uncovered lanes holding a nonzero position count as holdings even before they would fill, in-flight
    // entries without booked holdings count too (they fill on the venue's say-so), and opposite-signed
    // balances on uncovered orbs never net to zero, they just must each be separately allowed.
    const exposedElsewhere = orbsOf(db, m.id).filter((o) => o !== first.orb_id).some((other) => [...positionsOf(db, m.id, other).values()].some((n) => n !== 0n) || actionsOf(db, m.id).some((a) => a.orb_id === other && isInFlight(a) && isEntry(a)));
    if (d.closing && !closingRecorded && isOneOf(MISSION_CLOSABLE, m.state) && !exposedElsewhere) {
      move(db, missionMachine, "missions", m.id, m.state, "closing");
      const closingBy = by.kind === "composer" ? "block" : by.kind === "scout" ? "scout" : by.kind === "policy" ? "kill" : "user";
      append(db, { sector_id: m.sector_id, mission_id: m.id, type: "mission.closing", by, cause: String(m.id), content: { by: closingBy } });
      closingRecorded = true;
    }
    if (!d.send) continue;
    if ("cancel" in d.send) {
      const stop = getAction(db, d.send.cancel);
      if (!stop || stop.mission_id !== m.id) throw new Refused("mission", `cancel target ${d.send.cancel} is not an action of mission ${m.id}`);
      return [mint(db, {
        sector_id: m.sector_id, orb_id: stop.orb_id, mission_id: m.id, thread_id: stop.thread_id, kind: "cancel",
        target_id: d.send.cancel, trade: null, trade_id: stop.trade_id, started_by: by.kind,
      })];
    }
    let amount = d.send.close;
    let capLeft = cap;
    const closeQty = (qty: bigint) => (capLeft === undefined ? qty : qty < capLeft ? qty : capLeft);
    for (const entry of group) {
      if (amount <= 0n) break;
      let qty = closeQty(amount < closableOfTrade(db, entry.id) ? amount : closableOfTrade(db, entry.id));
      // The final order is on its venue's lot step (door rule 13), floored after
      // both clamps and before minting. A result under one lot is skipped: no
      // budget is consumed, and the FIFO remainder is debited by what was
      // actually minted (the bookkeeping below subtracts the floored `qty`).
      const lot = lots?.get(keyOf(entry));
      if (lot !== undefined && qty > 0n) qty = floorLot(qty, lot, baseOf(tradeOf(entry).mode.moves(tradeOf(entry).ticket)).decimals);
      if (qty <= 0n) continue;
      out.push(mintClose(db, m, entry, qty, by, placed));
      amount -= qty;
      if (capLeft !== undefined) capLeft -= qty;
    }
  }
  return out.length ? out : null;
}

/** A branch close reuses `admitClose` once per trade it holds: no second close path. */
export function admitBranchClose(db: Database, missionId: number, by: By, tradeIds: string[], cap?: bigint): Action[] {
  const m = requireOpen(db, missionId);
  if (!tradeIds.length) throw new Refused("mission", `branch close names no trade of mission ${m.id}`);
  const out: Action[] = [];
  let capLeft = cap;
  for (const tradeId of tradeIds) {
    const target = getAction(db, tradeId);
    if (!target || target.mission_id !== m.id || !isEntry(target)) throw new Refused("mission", `trade ${tradeId} is not a trade of mission ${m.id}`);
    const made = admitClose(db, missionId, by, undefined, capLeft, tradeId) ?? [];
    out.push(...made);
    if (made.some((a) => a.kind === "cancel")) return out;
    if (capLeft !== undefined) capLeft -= made.reduce((n, a) => n + askedOf(a), 0n);
  }
  return out;
}

/** How an exit is placed, and the venue's rules to put it on: the asker's prices are refused off the tick, never moved. */
export type Placed = { exit: Exit; instrument: Instrument | null; asked?: Asked };
const STOPS: readonly OrderType[] = ["stop_loss", "stop_loss_limit"];

/**
 * What closes one trade: its mode's close, for this much of it, placed as asked (at market when nothing is). The one
 * close path: a sell at market, a resting exit of any type, and a stop all come through here.
 */
function closingTrade(db: Database, m: Mission, tradeId: string, amount: bigint, placed?: Placed) {
  const entry = getAction(db, tradeId);
  if (!entry || entry.mission_id !== m.id || !isEntry(entry)) throw new Refused("mission", `trade ${tradeId} is not a trade of mission ${m.id}`);
  const { mode, ticket } = tradeOf(entry);
  const held = { ...baseOf(mode.moves(ticket)), amount: String(amount) };
  const close = mode.close(ticket, held, placed?.exit);
  if (!placed?.instrument) return asJson(mode, close);
  return asJson(mode, mode.fit(close, placed.instrument, null, STOPS.includes(placed.exit.type) ? "stop" : "close", placed.asked ?? false));
}
function mintClose(db: Database, m: Mission, entry: Action, qty: bigint, by: By, placed?: Placed): Action {
  return mint(db, {
    sector_id: m.sector_id, orb_id: entry.orb_id, mission_id: m.id, thread_id: entry.thread_id, kind: "trade", trade_id: entry.id,
    target_id: null, trade: closingTrade(db, m, entry.id, qty, placed), started_by: by.kind,
  });
}

/** A stop that rests at the venue, so it holds while Agentix is offline. On the tick when the venue says it. */
export function admitStop(db: Database, missionId: number, triggerPrice: string, by: By, instrument: Instrument | null = null, requested?: bigint | "held", tradeId?: string, price?: string, coin?: AssetList, orbId?: number): Action {
  return admitStopInner(db, missionId, triggerPrice, by, instrument, requested, tradeId, price, coin, orbId);
}

/** The move's first half (door rule 27): the cancel of the resting stop, decided by decideStop with the
 * move's prices. Validates declaration, single-trade coverage, and `mode.fit` for the replacement stop
 * BEFORE minting the cancel so an invalid move refuses without disarming the resting stop. */
export function admitStopMove(db: Database, missionId: number, triggerPrice: string, by: By, resting: Action, move: { restingTrigger: string; currentPrice?: string | null; restingQty: bigint }, instrument: Instrument | null = null, asked?: bigint | "held", tradeId?: string, price?: string, coin?: AssetList, orbId?: number): Action {
  // `"held"` (spot rule 8) is what an unsized stop locks, put on the lot step by the fit below.
  const requested = asked === "held" ? undefined : asked;
  const m = requireOpen(db, missionId);
  if (!isInFlight(resting)) throw new Refused("mission", `stop ${resting.id} is no longer resting`);
  if (actionsOf(db, m.id).some((a) => a.kind === "cancel" && a.target_id === resting.id && a.state !== "failed")) throw new Refused("mission", "a stop is already being cancelled");
  let trades = tradesOf(db, m.id);
  if (coin !== undefined) trades = trades.filter((a) => sameAssets(tradeOf(a).ticket.assets, coin));
  if (tradeId !== undefined) {
    const target = getAction(db, tradeId);
    if (!target || target.mission_id !== m.id || !isEntry(target) || target.state === "failed") throw new Refused("mission", `trade ${tradeId} is not a trade of mission ${m.id}`);
    if (coin !== undefined && !sameAssets(tradeOf(target).ticket.assets, coin)) throw new Refused("mission", `trade ${tradeId} is not a trade of mission ${m.id}`);
    trades = [target];
  } else {
    const targetOrb = orbId ?? resting.orb_id;
    trades = trades.filter((a) => a.orb_id === targetOrb);
    const coins = new Set(trades.map((entry) => { const t = tradeOf(entry); return `${entry.orb_id}:${assetsKey(t.ticket.assets)} ${t.mode.heldAs(t.ticket)}`; }));
    if (coins.size > 1) throw new Refused("mission", `stop names no trade: mission ${m.id} holds ${[...coins].join(", ")}`);
  }
  if (!trades.length) throw new Refused("mission", `mission ${m.id} has no trade to stop`);
  const assets = tradeOf(resting).ticket.assets;
  const view = missionView(db, m, resting.orb_id, assets);
  const d = decideStop(orbView(db, resting.orb_id)!, view, by.kind, requested, { triggerPrice, restingTrigger: move.restingTrigger, currentPrice: move.currentPrice ?? null, restingQty: move.restingQty });
  if ("refusal" in d) throw new Refused(d.refusal.step, d.refusal.reason);
  const exit: Exit = price === undefined ? { type: "stop_loss", trigger_price: triggerPrice } : { type: "stop_loss_limit", trigger_price: triggerPrice, price };
  const roomOf = (entry: Action) => closableOfTrade(db, entry.id) + (entry.id === resting.trade_id ? move.restingQty : 0n);
  // A stop that names its trade is that trade's, capped to it below (rule 13); one that doesn't needs a trade that holds it.
  const target = trades.find((entry) => roomOf(entry) >= d.qty) ?? (tradeId !== undefined && roomOf(trades[0]!) > 0n ? trades[0] : undefined);
  if (!target) throw new Refused("policy", `no single trade holds ${d.qty}; the largest holds ${trades.reduce((n, entry) => { const v = roomOf(entry); return v > n ? v : n; }, 0n)}`);
  requireDeclared(db, target.thread_id, { type: exit.type });
  // Never more than its own trade can lock (door rule 13), whether the size was asked or worked out (rule 29).
  const qty = d.qty > roomOf(target) ? roomOf(target) : d.qty;
  // Validate the replacement stop ticket (including mode.fit tick/lot checks) before minting the cancel.
  closingTrade(db, m, target.id, qty, { exit, instrument, asked: asked === "held" ? "held" : true });
  return mint(db, {
    sector_id: m.sector_id, orb_id: resting.orb_id, mission_id: m.id, thread_id: resting.thread_id, kind: "cancel",
    target_id: resting.id, trade: null, trade_id: resting.trade_id, started_by: by.kind,
  });
}

function admitStopInner(db: Database, missionId: number, triggerPrice: string, by: By, instrument: Instrument | null = null, asked?: bigint | "held", tradeId?: string, price?: string, coin?: AssetList, orbId?: number): Action {
  // `"held"` (spot rule 8): the trade's unlocked closable, the same single-trade amount an unsized stop locks, floored
  // onto the lot step by the fit (decision 42) while its trigger stays strictly on the tick. Worked out once, here.
  const requested = asked === "held" ? undefined : asked;
  const m = requireOpen(db, missionId);
  let trades = tradesOf(db, m.id);
  if (coin !== undefined) trades = trades.filter((a) => sameAssets(tradeOf(a).ticket.assets, coin));
  if (tradeId !== undefined) {
    const target = getAction(db, tradeId);
    if (!target || target.mission_id !== m.id || !isEntry(target) || target.state === "failed") throw new Refused("mission", `trade ${tradeId} is not a trade of mission ${m.id}`);
    if (coin !== undefined && !sameAssets(tradeOf(target).ticket.assets, coin)) throw new Refused("mission", `trade ${tradeId} is not a trade of mission ${m.id}`);
    trades = [target];
  } else {
    if (orbId !== undefined) trades = trades.filter((a) => a.orb_id === orbId);
    const coins = new Set(trades.map((entry) => { const t = tradeOf(entry); return `${entry.orb_id}:${assetsKey(t.ticket.assets)} ${t.mode.heldAs(t.ticket)}`; }));
    if (coins.size > 1) throw new Refused("mission", `stop names no trade: mission ${m.id} holds ${[...coins].join(", ")}`);
  }
  if (!trades.length) throw new Refused("mission", `mission ${m.id} has no trade to stop`);
  const first = trades[0]!;
  const assets = tradeOf(first).ticket.assets;
  const view = missionView(db, m, first.orb_id, assets);
  const d = decideStop(orbView(db, first.orb_id)!, view, by.kind, requested);
  if ("refusal" in d) throw new Refused(d.refusal.step, d.refusal.reason);
  const exit: Exit = price === undefined ? { type: "stop_loss", trigger_price: triggerPrice } : { type: "stop_loss_limit", trigger_price: triggerPrice, price };
  // A stop that names its trade is that trade's, capped to it below (rule 13); one that doesn't needs a trade that holds it.
  const target = trades.find((entry) => closableOfTrade(db, entry.id) >= d.qty) ?? (tradeId !== undefined && closableOfTrade(db, trades[0]!.id) > 0n ? trades[0] : undefined);
  if (!target) throw new Refused("policy", `no single trade holds ${d.qty}; the largest holds ${trades.reduce((n, entry) => { const v = closableOfTrade(db, entry.id); return v > n ? v : n; }, 0n)}`);
  requireDeclared(db, target.thread_id, { type: exit.type });
  // Never more than its own trade holds unlocked (door rule 13), whether the size was asked or worked out (rule 29).
  const qty = d.qty > closableOfTrade(db, target.id) ? closableOfTrade(db, target.id) : d.qty;
  return mint(db, {
    sector_id: m.sector_id, orb_id: target.orb_id, mission_id: m.id, thread_id: target.thread_id, kind: "trade", trade_id: target.id,
    target_id: null, trade: closingTrade(db, m, target.id, qty, { exit, instrument, asked: asked === "held" ? "held" : true }), started_by: by.kind,
  });
}

/** The door's recorded refusal of one ask on a mission, if it refused it (runtime rule 8: a replay is answered from the record). */
export function refusalOfAsk(db: Database, missionId: number, askId: string): Refused | null {
  const r = db.query("SELECT content FROM journal WHERE type = 'refused' AND cause = ? AND (mission_id = ? OR mission_id IS NULL) AND json_extract(content, '$.mission_id') = ? ORDER BY seq LIMIT 1").get(askId, missionId, missionId) as { content: string } | null;
  if (!r) return null;
  const c = JSON.parse(r.content) as { step: Refused["step"]; reason: string };
  return new Refused(c.step, c.reason);
}

export function journalRefusal(db: Database, sectorId: number, missionId: number | null, side: string, r: Refused, cause?: string) {
  // A closed mission takes no entry (journal law): its refusal goes on the sector, naming the mission (D6).
  const closed = missionId !== null && (db.query("SELECT state FROM missions WHERE id = ?").get(missionId) as { state: string } | null)?.state === "closed";
  append(db, { sector_id: sectorId, mission_id: closed ? null : missionId, type: "refused", by: { kind: "door" }, cause: cause ?? (missionId === null ? null : String(missionId)), content: { mission_id: missionId, side, step: r.step, reason: r.message } });
}
