import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  ACTION_ASKED_ABOUT,
  ACTION_FINAL,
  ACTION_UNANSWERED,
  actionMachine,
  BrokenRule,
  canonicalHash,
  isOneOf,
  MISSION_CLOSABLE,
  Money,
  move,
  Refusal,
  Refused,
  row,
  rows,
  sqlList,
  stopIfBroken,
  type MoneyWire,
} from "@agentix/kernel";
import {
  asJson,
  AssetList,
  assetsKey,
  assetsText,
  baseAmountOf,
  baseOf,
  Exit,
  exitSideOf,
  firesAtOnce,
  priceNowFor,
  readTrade,
  sameAssets,
  ticketFiresAtOnce,
  TradeRefused,
  type ReadTrade,
  type Ticket,
} from "@agentix/modes";
import { BY_KINDS, Instrument, Quote, Report as SpecReport } from "@agentix/spec";
import { append, type By } from "../activity/journal";
import {
  byHash,
  isSimulated,
  onPaper,
  ThreadSaysNo,
  ThreadUnavailable,
  type ErrorKind,
  type SandboxPort,
  type SandboxScope,
} from "../ports";
import { refuseOverThreshold, type EvaluateThreshold } from "../strategy/composer/wasm";
import { requireEntriesOpen } from "../strategy/winding";
import { accounts, fillLegs, post } from "./books";
import { decMid } from "./dec-mid";
import {
  activeStop,
  admitBranchClose,
  admitCancel,
  admitClose,
  admitEntry,
  admitStop,
  admitStopMove,
  checkStart,
  committedByMission,
  journalRefusal,
  OrbPolicy,
  refusalOfAsk,
  sectorFacts,
  SectorPolicy,
  stopTriggerOf,
  threadFor,
  tradespaceFacts,
  tradespacePolicy,
  type Placed,
} from "./door";
import type { UsdMeasure } from "./engine";
import { holdings } from "./figures";
import { assetRules, atRisk, doorQuestion, withBuffer } from "./instruments";
import {
  covers,
  explorationCovered,
  killsOver,
  levelOf,
  liftKill,
  missionTarget,
  raiseKill,
  sectorsBound,
  standingKills,
  type KillScope,
  type Level,
} from "./kills";
import {
  ActionRow,
  actionsOf,
  askedOf,
  closableOf,
  closableOfTrade,
  closeExploration,
  filledOf,
  getAction,
  getMission,
  isEntry,
  isInFlight,
  MissionRow,
  openingOf,
  orbsOf,
  positionOf,
  positionsOf,
  quoteOfPrice,
  quoteSpentOf,
  settleMission,
  tradeOf,
  tradesOf,
  type Action,
  type Mission,
} from "./positions";
import { NoValue, valueInUsd, type Valuation } from "./valuation";

export { Refused };
export const Report = SpecReport.strip();
type Report = z.infer<typeof Report>;

type Prepared = { trade: ReadTrade; usd: UsdMeasure | undefined; facts: string; instrument: Instrument; decidedPrice: string | null };

function tradeAsked(raw: unknown): ReadTrade {
  try {
    return readTrade(raw);
  } catch (error) {
    if (error instanceof TradeRefused) throw new Refusal(400, error.message);
    throw error;
  }
}

const INSTRUMENTS_TIMEOUT_MS = 5_000;
const MISMATCHES_BEFORE_KILL = 3;
const USER: By = { kind: "user" };
const HOST: By = { kind: "host" };
const DOOR: By = { kind: "door" };

function requireInSector(d: Database, sectorId: number, scope: KillScope) {
  const owner = (table: "orbs" | "missions" | "deployments", id: number) =>
    row(z.object({ sector_id: z.number() }), d.query(`SELECT sector_id FROM ${table} WHERE id = ?`).get(id));
  const ok =
    scope.kind === "sector"
      ? scope.id === sectorId
      : scope.kind === "orb"
        ? owner("orbs", scope.id)?.sector_id === sectorId
        : scope.kind === "mission"
          ? owner("missions", scope.id)?.sector_id === sectorId
          : scope.kind === "strategy"
            ? owner("deployments", scope.id)?.sector_id === sectorId
            : scope.kind === "release"
              ? !!d.query("SELECT 1 FROM instances WHERE release_hash = ? AND sector_id = ?").get(scope.hash, sectorId)
              : false;
  if (!ok) throw new Refusal(404, `sector ${sectorId} has no such ${scope.kind}`);
}

export function createTrading(deps: {
  db: () => Database | null;
  sandboxes: Pick<SandboxPort, "call" | "ask" | "instrument" | "statementOf" | "gateOf" | "stopFor" | "stopRelease">;
  log: (event: string, detail?: Record<string, unknown>) => void;
  callTimeoutMs?: number;
  sweepMs?: number;
  drainMs: number;
  valuation: Valuation;
  evaluate: EvaluateThreshold;
}) {
  const callTimeout = deps.callTimeoutMs ?? 10_000;
  const inFlight = new Set<Promise<unknown>>();
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  let sweeping: Promise<void> | null = null;
  let closed = false;

  type PendingIntent = { orbs: Set<number>; coin?: AssetList; killId?: string };
  const pendingClosing = new Map<number, PendingIntent[]>();

  function registerPending(missionId: number, intent: PendingIntent) {
    let list = pendingClosing.get(missionId);
    if (!list) pendingClosing.set(missionId, (list = []));
    const same =
      intent.killId !== undefined
        ? (i: PendingIntent) => i.killId === intent.killId
        : (i: PendingIntent) =>
            i.killId === undefined && (i.coin === undefined ? intent.coin === undefined : intent.coin !== undefined && sameAssets(i.coin, intent.coin));
    const existing = list.find(same);
    if (existing) {
      for (const orbId of intent.orbs) existing.orbs.add(orbId);
      return;
    }
    list.push(intent);
  }

  function laneSettled(d: Database, missionId: number, orbId: number, coin?: AssetList) {
    for (const a of actionsOf(d, missionId)) {
      if (a.orb_id !== orbId || !isInFlight(a) || !isEntry(a)) continue;
      if (coin !== undefined && !sameAssets(tradeOf(a).ticket.assets, coin)) continue;
      return false;
    }
    const coins = new Set<string>();
    for (const e of tradesOf(d, missionId)) {
      if (e.orb_id !== orbId) continue;
      const t = tradeOf(e);
      if (coin !== undefined && !sameAssets(t.ticket.assets, coin)) continue;
      coins.add(baseOf(t.mode.moves(t.ticket)).asset);
    }
    for (const asset of coins) if (positionOf(d, missionId, asset, orbId) !== 0n) return false;
    return true;
  }

  function pruneIntents(missionId: number) {
    const list = pendingClosing.get(missionId);
    if (!list) return;
    const d = db();
    const m = getMission(d, missionId);
    const standing = m ? standingKills(d, m.sector_id) : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const intent = list[i]!;
      if (intent.killId !== undefined && !standing.some((k) => k.id === intent.killId)) {
        list.splice(i, 1);
        continue;
      }
      for (const orbId of [...intent.orbs]) if (laneSettled(d, missionId, orbId, intent.coin)) intent.orbs.delete(orbId);
      if (!intent.orbs.size) list.splice(i, 1);
    }
    if (!list.length) pendingClosing.delete(missionId);
  }

  const db = () => {
    const d = deps.db();
    if (!d) throw new Error("the database is closed");
    return d;
  };

  function scopeFor(a: Pick<Action, "thread_id" | "orb_id" | "sector_id">): SandboxScope {
    const t = db().query("SELECT release_hash, thread FROM instances WHERE id = ?").get(a.thread_id) as { release_hash: string; thread: string };
    return { kind: "instance", instance_id: a.thread_id, release_hash: t.release_hash, thread: t.thread, orb_id: a.orb_id, sector_id: a.sector_id };
  }

  const track = <T,>(work: Promise<T>): Promise<T> => {
    inFlight.add(work);
    return work.finally(() => inFlight.delete(work));
  };

  function notApplied(d: Database, a: Action, reason: string, said: unknown) {
    const isClosed = a.mission_id !== null && getMission(d, a.mission_id)?.state === "closed";
    append(d, { sector_id: a.sector_id, mission_id: isClosed ? null : a.mission_id, type: "fill.not_applied", by: DOOR, cause: a.id, content: { action_id: a.id, reason, said } });
  }

  function unsolicited(d: Database, orbId: number, raw: unknown): boolean {
    const parsed = Report.safeParse(raw);
    if (!parsed.success) return false;
    const r = parsed.data;
    if (!r.filled || BigInt(r.filled.amount) <= 0n || !r.price) return false;
    const orb = row(z.object({ sector_id: z.number() }), d.query("SELECT sector_id FROM orbs WHERE id = ?").get(orbId));
    if (!orb) return false;
    const asset = r.filled.asset;
    const missions = rows(MissionRow, d.query("SELECT DISTINCT m.* FROM missions m JOIN actions a ON a.mission_id = m.id WHERE a.orb_id = ? AND m.state != 'closed'").all(orbId));
    const candidates = missions.filter(
      (m) => positionOf(d, m.id, asset, orbId) > 0n || tradesOf(d, m.id).some((entry) => entry.orb_id === orbId && baseOf(tradeOf(entry).mode.moves(tradeOf(entry).ticket)).asset === asset),
    );
    if (candidates.length === 1) {
      const m = candidates[0]!;
      const orbTrades = tradesOf(d, m.id).filter((entry) => entry.orb_id === orbId);
      const trade = orbTrades.find((entry) => baseOf(tradeOf(entry).mode.moves(tradeOf(entry).ticket)).asset === asset) ?? orbTrades[0];
      if (!trade) return false;
      const t = tradeOf(trade);
      d.transaction(() => {
        const seq = append(d, {
          sector_id: orb.sector_id,
          mission_id: m.id,
          type: "fill",
          by: DOOR,
          cause: r.action_id,
          at: r.at,
          content: {
            action_id: r.action_id,
            mission_id: m.id,
            assets: t.ticket.assets,
            trade: trade.trade!,
            qty: r.filled!,
            price: r.price!,
            ...(r.fee ? { fee: r.fee } : {}),
            ...(r.pnl ? { pnl: r.pnl } : {}),
            ...(r.moved ? { moved: r.moved } : {}),
            simulated: r.simulated === true,
            ...(r.basis ? { basis: r.basis } : {}),
            ...(r.gap ? { gap: true } : {}),
          },
        });
        post(d, {
          sectorId: orb.sector_id,
          orbId,
          seq,
          entry: `unsolicited:${r.action_id}:${seq}`,
          legs: fillLegs({ missionId: m.id, opens: t.mode.matches(t.ticket, { side: r.side }) === null, qty: r.filled!, fee: r.fee, moved: r.moved }),
        });
        settleMission(d, m.id, HOST);
      }).immediate();
      return true;
    }
    if (candidates.length > 1) {
      const names = candidates.map((m) => String(m.id)).join(", ");
      d.transaction(() =>
        append(d, {
          sector_id: orb.sector_id,
          mission_id: null,
          type: "fill.not_applied",
          by: DOOR,
          cause: r.action_id,
          content: { action_id: r.action_id, reason: `no ask for this fill; missions ${names} hold ${asset}; not assigned to any of them`, said: raw },
        }),
      ).immediate();
      return true;
    }
    return false;
  }

  function mismatch(a: Action, reason: string, said: unknown) {
    const d = db();
    d.transaction(() => {
      notApplied(d, a, reason, said);
      const fresh = getAction(d, a.id)!;
      d.query("UPDATE actions SET mismatches = mismatches + 1 WHERE id = ?").run(a.id);
      if (fresh.state === "sent") move(d, actionMachine, "actions", a.id, "sent", "unknown");
      if (fresh.mismatches + 1 >= MISMATCHES_BEFORE_KILL) {
        raiseKill(d, a.sector_id, { reason: "keeps_lying", scope: { kind: "orb", id: a.orb_id }, detail: a.id, why: `the thread keeps reporting ${a.id} wrongly: ${reason}` }, HOST);
      }
    }).immediate();
  }

  function apply(actionId: string, raw: unknown) {
    const d = db();
    const parsed = Report.safeParse(raw);
    const a = getAction(d, actionId)!;
    if (!parsed.success) return mismatch(a, "the report is in the wrong shape", raw);
    const r = parsed.data;
    if (r.action_id !== a.id) return mismatch(a, `the report names ${r.action_id}`, raw);
    const t = a.trade === null ? null : tradeOf(a);
    const size = t ? t.mode.moves(t.ticket) : null;
    const base = size ? baseOf(size) : { asset: "none", decimals: 0 };
    const asked = size ? { amount: baseAmountOf(size).toString(), asset: base.asset, decimals: base.decimals } : { amount: "0", asset: "none", decimals: 0 };
    if (r.assets && (!t || !sameAssets(r.assets, t.ticket.assets))) return mismatch(a, `the report names ${assetsText(r.assets)}`, raw);
    const differs = t && t.mode.matches(t.ticket, { side: r.side });
    if (differs) return mismatch(a, differs, raw);
    if (r.filled && r.filled.amount !== "0" && (r.filled.asset !== asked.asset || r.filled.decimals !== asked.decimals)) {
      return mismatch(a, `the fill is in ${r.filled.asset}, not ${asked.asset}`, raw);
    }
    const total = r.filled ? BigInt(r.filled.amount) : 0n;
    if (size?.kind === "spend") {
      const quote = size.spend.asset;
      const fee = r.fee && r.fee.asset === quote && BigInt(r.fee.amount) > 0n ? BigInt(r.fee.amount) : 0n;
      if (r.fee && r.fee.asset === quote && r.fee.decimals !== size.spend.decimals) {
        return mismatch(a, `the fee is in ${r.fee.decimals} decimals, and the order was in ${size.spend.decimals}`, raw);
      }
      if (r.moved !== undefined) {
        const bad = r.moved.find((m) => m.asset === quote && m.decimals !== size.spend.decimals);
        if (bad) return mismatch(a, `the fill spends in ${bad.decimals} decimals, and the order was in ${size.spend.decimals}`, raw);
        const reportSpent = r.moved.filter((m) => m.asset === quote).reduce((n, m) => n - BigInt(m.amount), 0n) - fee;
        if (reportSpent < 0n) return mismatch(a, `the fill spends ${reportSpent} of ${quote}, and the order was ${size.spend.amount}`, raw);
        if (total > filledOf(d, a.id) && quoteSpentOf(d, a.id) + reportSpent > BigInt(size.spend.amount)) {
          return mismatch(a, `the fill spends ${quoteSpentOf(d, a.id) + reportSpent} of ${quote}, and the order was ${size.spend.amount}`, raw);
        }
      } else if (total > 0n && r.price) {
        const quoteSpent = quoteOfPrice({ ...base, amount: String(total) }, r.price, size.spend.decimals);
        if (quoteSpent > BigInt(size.spend.amount)) return mismatch(a, `the fill spends ${quoteSpent} of ${quote}, and the order was ${size.spend.amount}`, raw);
      }
    } else if (total < 0n || total > BigInt(asked.amount)) {
      return mismatch(a, `the fill of ${total} is outside what was asked`, raw);
    }
    if (total > 0n && !r.price) return mismatch(a, "a fill with no price isn't a fill", raw);
    if (total < filledOf(d, a.id)) return mismatch(a, `the report says ${total} filled, and the record holds ${filledOf(d, a.id)}`, raw);

    try {
      record(d, a, r, total, raw);
    } catch (error) {
      if (error instanceof BrokenRule) throw error;
      mismatch(a, `the record can't hold this report: ${(error as Error).message.slice(0, 200)}`, raw);
    }
  }

  function record(d: Database, a: Action, r: Report, total: bigint, raw: unknown) {
    const goneBox: { value: { missionId: number; ask: string; by_us: boolean } | null } = { value: null };
    d.transaction(() => {
      const fresh = getAction(d, a.id)!;
      if (isOneOf(ACTION_FINAL, fresh.state)) {
        if (total > filledOf(d, a.id)) {
          notApplied(d, a, `this action is already ${fresh.state}`, raw);
          raiseKill(d, a.sector_id, { reason: "fill_for_final", scope: { kind: "orb", id: a.orb_id }, detail: a.id, why: `a fill arrived for ${a.id}, already ${fresh.state}` }, HOST);
        }
        return;
      }
      const delta = total - filledOf(d, a.id);
      if (delta > 0n && a.mission_id !== null) {
        const t = tradeOf(a);
        const qty = { ...baseOf(t.mode.moves(t.ticket)), amount: String(delta) };
        const seq = append(d, {
          sector_id: a.sector_id,
          mission_id: a.mission_id,
          type: "fill",
          by: DOOR,
          cause: a.id,
          at: r.at,
          content: {
            action_id: a.id,
            mission_id: a.mission_id,
            assets: t.ticket.assets,
            trade: a.trade!,
            qty,
            price: r.price!,
            ...(r.fee ? { fee: r.fee } : {}),
            ...(r.pnl ? { pnl: r.pnl } : {}),
            ...(r.moved ? { moved: r.moved } : {}),
            simulated: r.simulated === true,
            ...(r.basis ? { basis: r.basis } : {}),
            ...(r.gap ? { gap: true } : {}),
          },
        });
        post(d, {
          sectorId: a.sector_id,
          orbId: a.orb_id,
          seq,
          entry: `fill:${a.id}:${seq}`,
          legs: fillLegs({ missionId: a.mission_id, opens: isEntry(a), qty, fee: r.fee, moved: r.moved }),
        });
      }
      const to = r.state === "filled" || r.state === "cancelled" ? "done" : r.state === "resting" ? "resting" : "failed";
      if (fresh.state === "resting" && to !== "resting" && r.state !== "filled" && total < askedOf(a) && a.mission_id !== null && a.kind === "trade" && a.trade !== null && !isEntry(a)) {
        const t = tradeOf(a);
        if (t.ticket.type === "stop_loss" || t.ticket.type === "stop_loss_limit" || t.ticket.type === "oco") {
          const stamped = row(z.object({ ask_id: z.string().nullable() }), d.query("SELECT ask_id FROM actions WHERE id = ?").get(a.id));
          if (stamped?.ask_id) {
            const by_us = actionsOf(d, a.mission_id).some((x) => x.kind === "cancel" && x.target_id === a.id && x.state !== "failed");
            goneBox.value = { missionId: a.mission_id, ask: stamped.ask_id, by_us };
          }
        }
      }
      if (fresh.state !== to) {
        move(d, actionMachine, "actions", a.id, fresh.state, to, { reason: r.reason ?? (r.state === "not_found" ? "the thread says it never arrived" : null) });
      }
      if (to === "resting") {
        const stamped = getAction(d, a.id)!;
        if (stamped.resting_at === null) d.query("UPDATE actions SET resting_at = ? WHERE id = ?").run(r.at ?? Date.now(), a.id);
      }
      if (a.mission_id !== null) {
        const closingFill = delta > 0n && a.kind === "trade" && !isEntry(a);
        const closer: By = closingFill
          ? fresh.state === "resting"
            ? { kind: "thread", id: String(a.thread_id) }
            : { kind: a.started_by }
          : (() => {
              const last = row(
                z.object({ by_kind: z.enum(BY_KINDS) }),
                d.query("SELECT by_kind FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'mission.closing' ORDER BY seq DESC LIMIT 1").get(a.sector_id, a.mission_id),
              );
              return last ? { kind: last.by_kind } : HOST;
            })();
        settleMission(d, a.mission_id, closer, !isEntry(a));
      }
      liftResolved(d, a.sector_id, a.orb_id, a.id);
    }).immediate();
    recorded(d, a);
    if (goneBox.value) {
      for (const listen of goneListeners) listen(goneBox.value.missionId, { ask: goneBox.value.ask, by_us: goneBox.value.by_us });
    }
  }

  type AskRef = { id: string; to: string; block?: string; expect?: unknown };
  type GoneRef = { ask: string; by_us: boolean };
  const askListeners = new Set<(missionId: number, ask: AskRef) => void>();
  const goneListeners = new Set<(missionId: number, gone: GoneRef) => void>();
  const owingInFlight = new Map<string, Promise<void>>();

  const SellOwed = z.union([
    z.object({ trades: z.array(z.string()) }),
    z.object({ qty: z.string().optional(), coin: AssetList.optional(), exit: Exit.optional(), orbId: z.number().optional(), held: z.boolean().optional() }),
  ]);
  type SellOwed = z.infer<typeof SellOwed>;

  function owe(d: Database, ask: AskRef | undefined, made: readonly Action[], sell: SellOwed) {
    if (ask === undefined || !made.length || made.some((a) => a.kind !== "cancel")) return;
    for (const c of made) d.query("UPDATE actions SET ask_sell = ? WHERE id = ?").run(JSON.stringify(sell), c.id);
  }

  const owing = (d: Database, where: string, ...args: (string | number)[]) =>
    rows(
      z.object({ mission_id: z.number(), ask_id: z.string(), ask_to: z.string(), started_by: z.enum(BY_KINDS), ask_sell: z.string(), ask_block: z.string().nullable(), expect: z.string().nullable() }),
      d
        .query(
          `SELECT mission_id, ask_id, ask_to, started_by, ask_sell, ask_block, expect FROM actions c WHERE kind = 'cancel' AND ask_sell IS NOT NULL AND ${where}
           AND NOT EXISTS (SELECT 1 FROM actions s WHERE s.mission_id = c.mission_id AND s.ask_id = c.ask_id AND s.kind != 'cancel') GROUP BY mission_id, ask_id`,
        )
        .all(...args),
    );

  function recorded(d: Database, a: Action) {
    const stamped = row(z.object({ ask_id: z.string().nullable(), ask_to: z.string().nullable() }), d.query("SELECT ask_id, ask_to FROM actions WHERE id = ?").get(a.id));
    if (a.mission_id !== null && stamped?.ask_id && stamped.ask_to) {
      for (const listen of askListeners) listen(a.mission_id, { id: stamped.ask_id, to: stamped.ask_to });
    }
    for (const w of owing(d, "target_id = ?", a.id)) {
      void sellAfterCancel(w.mission_id, w.ask_id).catch((error) => deps.log("sell-after-cancel-failed", { ask: w.ask_id, reason: error instanceof Error ? error.message : String(error) }));
    }
    for (const w of owingStops(d, "c.target_id = ?", a.id)) {
      void stopAfterCancel(w.id).catch((error) => deps.log("stop-after-cancel-failed", { cancel: w.id, reason: error instanceof Error ? error.message : String(error) }));
    }
    if (a.kind === "cancel") {
      for (const w of owingStops(d, "c.id = ?", a.id)) {
        void stopAfterCancel(w.id).catch((error) => deps.log("stop-after-cancel-failed", { cancel: w.id, reason: error instanceof Error ? error.message : String(error) }));
      }
    }
  }

  async function sellAfterCancel(missionId: number, askId: string): Promise<void> {
    const key = `${missionId}:${askId}`;
    const running = owingInFlight.get(key);
    if (running) return running;
    const work = sellAfterCancelOnce(missionId, askId).finally(() => owingInFlight.delete(key));
    owingInFlight.set(key, work);
    return work;
  }

  async function sellAfterCancelOnce(missionId: number, askId: string): Promise<void> {
    const d = db();
    const owed = owing(d, "mission_id = ? AND ask_id = ?", missionId, askId)[0];
    if (!owed) return;
    const want = {
      missionId,
      ask: { id: askId, to: owed.ask_to, block: owed.ask_block ?? undefined, expect: owed.expect == null ? undefined : JSON.parse(owed.expect) },
      by: { kind: owed.started_by },
      sell: SellOwed.parse(JSON.parse(owed.ask_sell)),
    };
    const sold = () => actionsOfAsk(d, want.missionId, askId).some((a) => a.kind !== "cancel");
    const cancels = actionsOfAsk(d, want.missionId, askId).filter((a) => a.kind === "cancel");
    if (cancels.some((c) => c.state !== "done")) return;
    for (const c of cancels) {
      const stop = c.target_id === null ? null : getAction(d, c.target_id);
      if (stop && isInFlight(stop)) await ask(stop, callTimeout, { urgent: true }).catch(() => {});
    }
    if (cancels.some((c) => { const stop = c.target_id === null ? null : getAction(d, c.target_id); return !!stop && isInFlight(stop); })) return;
    if (sold()) return;
    const sell = want.sell;
    const fits = "trades" in sell ? null : await closeFits(getMission(d, want.missionId)!);
    const placed = "trades" in sell ? undefined : await placedOf(getMission(d, want.missionId)!, sell.exit, sell.coin, sell.orbId, sell.held);
    let made: Action[] = [];
    d.transaction(() => {
      if (sold()) return;
      made =
        "trades" in sell
          ? admitBranchClose(d, want.missionId, want.by, [...sell.trades])
          : sendCloses(want.missionId, want.by, fits!, sell.qty === undefined ? undefined : BigInt(sell.qty), sell.coin, placed, undefined, sell.orbId);
      stamp(d, want.ask, made);
      owe(d, want.ask, made, sell);
    }).immediate();
    if (want.ask.block !== undefined && made.length) await stampClosePrices(made);
    for (const action of made) await track(send(action.id));
    if (made.length && made.every((a) => a.kind === "cancel")) await sellAfterCancelOnce(missionId, askId);
  }

  const StopOwed = z.object({
    trigger_price: z.string(),
    price: z.string().optional(),
    qty: z.string().optional(),
    trade: z.string().optional(),
    coin: AssetList.optional(),
    orbId: z.number().optional(),
  });
  type StopOwed = z.infer<typeof StopOwed>;

  const owingStops = (d: Database, where: string, ...args: (string | number)[]) =>
    rows(
      z.object({ id: z.string(), mission_id: z.number(), target_id: z.string().nullable(), started_by: z.enum(BY_KINDS), ask_stop: z.string() }),
      d.query(`SELECT id, mission_id, target_id, started_by, ask_stop FROM actions c WHERE kind = 'cancel' AND ask_stop IS NOT NULL AND ${where}`).all(...args),
    );
  const owingStopsInFlight = new Map<string, Promise<void>>();

  async function stopAfterCancel(cancelId: string): Promise<void> {
    const running = owingStopsInFlight.get(cancelId);
    if (running) return running.then(() => stopAfterCancel(cancelId));
    const work = stopAfterCancelOnce(cancelId).finally(() => owingStopsInFlight.delete(cancelId));
    owingStopsInFlight.set(cancelId, work);
    return work;
  }

  async function stopAfterCancelOnce(cancelId: string): Promise<void> {
    const d = db();
    const owed = owingStops(d, "c.id = ?", cancelId)[0];
    if (!owed) return;
    const clear = () => d.transaction(() => d.query("UPDATE actions SET ask_stop = NULL WHERE id = ?").run(cancelId)).immediate();
    const cancel = getAction(d, cancelId)!;
    if (cancel.state === "failed") { clear(); return; }
    if (cancel.state !== "done") return;
    let target = cancel.target_id === null ? null : getAction(d, cancel.target_id);
    if (target && isInFlight(target)) { await ask(target, callTimeout, { urgent: true }).catch(() => {}); target = getAction(d, target.id); }
    if (target && isInFlight(target)) return;
    const want = StopOwed.parse(JSON.parse(owed.ask_stop));
    const mission = getMission(d, owed.mission_id);
    if (!mission || mission.state !== "live" || !target) { clear(); return; }
    const targetTrade = tradeOf(target);
    const coin = baseOf(targetTrade.mode.moves(targetTrade.ticket)).asset;
    if (closableOf(d, owed.mission_id, coin, target.orb_id) <= 0n) { clear(); return; }
    const instrument = await instrumentOf(target.orb_id, target.thread_id, targetTrade.ticket.assets, undefined, { urgent: true }).catch((error) => {
      if (error instanceof Refused) return null;
      throw error;
    });
    const holder: { made: Action | null } = { made: null };
    d.transaction(() => {
      if (!owingStops(d, "c.id = ?", cancelId)[0]) return;
      d.query("UPDATE actions SET ask_stop = NULL WHERE id = ?").run(cancelId);
      const orbId = want.orbId ?? target.orb_id;
      const left = want.trade ? closableOfTrade(d, want.trade) : closableOf(d, owed.mission_id, coin, orbId);
      if (left <= 0n) return;
      const nextQty: bigint | "held" | undefined =
        want.qty === undefined || want.qty === "held"
          ? want.qty
          : filledOf(d, target.id) > 0n && BigInt(want.qty) > left
            ? left
            : BigInt(want.qty);
      try {
        holder.made = admitStop(d, owed.mission_id, want.trigger_price, { kind: owed.started_by }, instrument, nextQty, want.trade, want.price, want.coin, orbId);
      } catch (err) {
        if (err instanceof Refused) {
          deps.log("stop-after-cancel-refused", { cancel: cancelId, reason: err.message });
          return;
        }
        throw err;
      }
      const stamped = row(z.object({ ask_id: z.string().nullable(), ask_to: z.string().nullable(), ask_block: z.string().nullable(), expect: z.string().nullable() }), d.query("SELECT ask_id, ask_to, ask_block, expect FROM actions WHERE id = ?").get(cancelId));
      if (stamped?.ask_id && stamped.ask_to) {
        d.query("UPDATE actions SET ask_id = ?, ask_to = ?, ask_block = ?, expect = ? WHERE id = ?").run(stamped.ask_id, stamped.ask_to, stamped.ask_block, stamped.expect, holder.made!.id);
      }
    }).immediate();
    if (holder.made) await track(send(holder.made.id));
    else {
      const stamped = row(z.object({ ask_id: z.string().nullable(), ask_to: z.string().nullable() }), d.query("SELECT ask_id, ask_to FROM actions WHERE id = ?").get(cancelId));
      if (stamped?.ask_id && stamped.ask_to) for (const listen of askListeners) listen(owed.mission_id, { id: stamped.ask_id, to: stamped.ask_to });
    }
  }

  function liftResolved(d: Database, sectorId: number, orbId: number, actionId: string) {
    liftKill(d, sectorId, `keeps_lying:orb-${orbId}:${actionId}`, "it answered correctly", HOST, "conditionMet");
    const unresolved = d.query(`SELECT 1 FROM actions WHERE orb_id = ? AND state IN ${sqlList(ACTION_UNANSWERED)} LIMIT 1`).get(orbId);
    if (!unresolved) liftKill(d, sectorId, `unresolved_at_boot:orb-${orbId}`, "its actions are resolved", HOST, "conditionMet");
  }

  async function stampClosePrices(actions: Action[]): Promise<void> {
    const d = db();
    const trades = actions.filter((a) => a.kind === "trade");
    if (!trades.length) return;
    const quoted = new Map<string, string | null>();
    for (const a of trades) {
      const t = tradeOf(a);
      const key = `${a.orb_id}|${a.thread_id}|${t.ticket.assets.join("|")}`;
      if (!quoted.has(key)) {
        try {
          const q = await venueQuote(a.orb_id, a.thread_id, t.ticket.assets, { urgent: true });
          const mid = q && q.bid !== null && q.ask !== null ? decMid(q.bid, q.ask) : null;
          quoted.set(key, mid === null || mid === "0" ? null : mid);
        } catch {
          quoted.set(key, null);
        }
      }
      const price = quoted.get(key)!;
      if (price !== null) try { d.query("UPDATE actions SET decided_price = ? WHERE id = ?").run(price, a.id); } catch { /* best-effort */ }
    }
  }

  async function send(actionId: string) {
    const d = db();
    const a = getAction(d, actionId)!;
    if (a.state !== "requested") return;
    move(d, actionMachine, "actions", a.id, "requested", "sent");
    try {
      const result = await deps.sandboxes.call(scopeFor(a), a.kind, toThread(a), callTimeout);
      apply(a.id, result);
      if (a.kind === "cancel" && a.target_id) {
        const target = getAction(d, a.target_id);
        if (target && isInFlight(target) && target.state !== "requested") await ask(target, callTimeout, { urgent: true });
        if (a.mission_id !== null) {
          pruneIntents(a.mission_id);
          const covering = (pendingClosing.get(a.mission_id) ?? []).filter((i) => i.orbs.has(a.orb_id));
          for (const intent of covering) await driveClosing(a.mission_id, { kind: a.started_by }, intent);
          if (!covering.length) await driveClosing(a.mission_id, { kind: a.started_by });
        }
      }
    } catch (error) {
      if (!(error instanceof ThreadUnavailable)) throw error;
      const dd = deps.db();
      if (!dd) return;
      if (error instanceof ThreadSaysNo) return apply(a.id, { action_id: a.id, state: "rejected", reason: error.message });
      dd.transaction(() => {
        if (getAction(dd, a.id)!.state === "sent") move(dd, actionMachine, "actions", a.id, "sent", "unknown");
      }).immediate();
      deps.log("action-unknown", { action: a.id, reason: error.message });
    }
  }

  async function instrumentOf(orbId: number, threadId: number, assets: AssetList, mode?: string, o: { urgent?: boolean } = {}): Promise<Instrument> {
    const d = db();
    const t = d.query("SELECT release_hash, thread AS name, sector_id FROM instances WHERE id = ?").get(threadId) as { release_hash: string; name: string; sector_id: number };
    let reply: unknown;
    try {
      reply = await deps.sandboxes.instrument(
        { kind: "instance", instance_id: threadId, release_hash: t.release_hash, thread: t.name, orb_id: orbId, sector_id: t.sector_id },
        assets,
        { timeoutMs: Math.max(callTimeout, INSTRUMENTS_TIMEOUT_MS), ...o },
      );
    } catch (error) {
      if (!(error instanceof ThreadUnavailable)) throw error;
      throw new Refused("instrument", `${t.name} can't say what ${assetsText(assets)} is: ${error.message}`);
    }
    const answer = Instrument.nullable().safeParse(reply);
    if (!answer.success) throw new Refused("instrument", `${t.name} sent the rules for ${assetsText(assets)} in the wrong shape`);
    const c = byHash(d, t.release_hash)?.manifest.capabilities;
    return assetRules(answer.data, { thread: t.name, assets, kinds: c?.instruments?.kinds ?? [], modes: Object.keys(c?.trade ?? {}), ...(mode ? { mode } : {}), simulating: onPaper(d, orbId) });
  }

  async function venueQuote(orbId: number, threadId: number, assets: AssetList, o: { urgent?: boolean } = {}): Promise<Quote | null> {
    const d = db();
    const t = d.query("SELECT release_hash, thread AS name, sector_id FROM instances WHERE id = ?").get(threadId) as { release_hash: string; name: string; sector_id: number };
    if (!byHash(d, t.release_hash)?.manifest.capabilities?.market_data?.quotes) return null;
    try {
      const reply = await deps.sandboxes.ask(
        { kind: "instance", instance_id: threadId, release_hash: t.release_hash, thread: t.name, orb_id: orbId, sector_id: t.sector_id },
        "quote",
        { assets },
        { timeoutMs: Math.max(callTimeout, INSTRUMENTS_TIMEOUT_MS), ...o },
      );
      const quote = Quote.safeParse(reply);
      if (!quote.success) throw new Refused("instrument", `${t.name} sent the quote for ${assetsText(assets)} in the wrong shape`);
      return quote.data;
    } catch (error) {
      if (!(error instanceof ThreadUnavailable)) throw error;
      throw new Refused("instrument", `${t.name} can't quote ${assetsText(assets)}: ${error.message}`);
    }
  }

  async function measureUsd(orbId: number, i: Instrument, held: MoneyWire, venue: Quote | null): Promise<UsdMeasure | undefined> {
    const d = db();
    const orb = d.query("SELECT o.id, o.sector_id, o.policy, s.mode, s.policy AS sector_policy FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?").get(orbId) as {
      id: number;
      sector_id: number;
      policy: string;
      mode: "paper" | "live";
      sector_policy: string;
    };
    const orbLimits = OrbPolicy.safeParse(JSON.parse(orb.policy));
    const sectorLimits = SectorPolicy.safeParse(JSON.parse(orb.sector_policy));
    const tradespaceLimits = tradespacePolicy(d);
    const needSector = sectorLimits.success && !!sectorLimits.data.reserve_floor_usd;
    const needLive = orb.mode === "live" && !!tradespaceLimits.max_at_risk_usd;
    const needsMeasure =
      (orbLimits.success && (orbLimits.data.max_per_trade || orbLimits.data.max_position || orbLimits.data.max_out_per_day)) ||
      (sectorLimits.success && (sectorLimits.data.reserve_floor_usd || sectorLimits.data.max_out_per_day)) ||
      needLive;
    if (!needsMeasure) return undefined;
    try {
      const open = committedByMission(d, orbId);
      const rules = new Map<string, { i: Instrument; venue: Quote | null }>([[assetsKey(i.assets), { i, venue }]]);
      for (const m of open) {
        if (!rules.has(assetsKey(m.assets))) rules.set(assetsKey(m.assets), { i: await instrumentOf(orbId, m.thread_id, m.assets), venue: await venueQuote(orbId, m.thread_id, m.assets) });
      }
      const riskOf = (list: AssetList, q: MoneyWire) => atRisk(rules.get(assetsKey(list))!.i, q, rules.get(assetsKey(list))!.venue);
      const sectorOrbs = needSector ? (d.query("SELECT id FROM orbs WHERE sector_id = ? AND state != 'archived'").all(orb.sector_id) as { id: number }[]).map((r) => r.id) : [];
      const liveOrbIds = needLive
        ? (d.query("SELECT o.id FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE s.mode = 'live' AND s.state = 'active' AND o.state != 'archived'").all() as { id: number }[]).map((r) => r.id)
        : [];
      const universe = [...new Set([...sectorOrbs, ...liveOrbIds])];
      const committedEntries = universe.flatMap((id) => committedByMission(d, id).map((m) => ({ orbId: id, m })));
      for (const { orbId: id, m } of committedEntries) {
        if (!rules.has(assetsKey(m.assets))) rules.set(assetsKey(m.assets), { i: await instrumentOf(id, m.thread_id, m.assets), venue: await venueQuote(id, m.thread_id, m.assets) });
      }
      const holdingsAssets = new Set(needSector ? holdings(d, { sectorId: orb.sector_id }).map((h) => h.asset) : []);
      const assets = new Set([riskOf(i.assets, held).asset, ...open.map((m) => riskOf(m.assets, m.held).asset), ...committedEntries.map(({ m }) => riskOf(m.assets, m.held).asset), ...holdingsAssets]);
      const quoteMode = madeUpMoney(d, orbId) ? "paper" : "live";
      const fetchFreshQuote = async (asset: string) => {
        const read = () => deps.valuation.quoteOf(asset, { mode: quoteMode, orbId });
        try {
          const first = await read();
          if (Date.now() - first.quote.as_of <= 60_000) return first;
        } catch (err) {
          if (!(err instanceof NoValue)) throw err;
        }
        await new Promise((r) => setTimeout(r, 200));
        return read();
      };
      const quotes = new Map(await Promise.all([...assets].map(async (asset) => [asset, await fetchFreshQuote(asset)] as const)));
      const usdOf = (asset: string, m: Parameters<typeof valueInUsd>[0]) =>
        valueInUsd(m, quotes.get(asset)!.quote, { at: Date.now(), maxAgeMs: 60_000, source: quotes.get(asset)!.source }).usd.amount;
      const prices = new Map([...quotes].map(([asset, q]) => [asset, { closed: q.quote.closed === true, usd: (m: Parameters<typeof valueInUsd>[0]) => usdOf(asset, m) }] as const));
      const risk = riskOf(i.assets, held);
      if (prices.get(risk.asset)!.closed) throw new Refused("instrument", `the market for ${risk.asset} is closed, so nothing new opens`);
      const rq = quotes.get(risk.asset)!.quote;
      const sumAtRisk = (orbIds: number[]) =>
        orbIds.reduce(
          (total, id) =>
            total +
            committedByMission(d, id).reduce((n, m) => {
              if (!rules.has(assetsKey(m.assets))) throw new Refused("policy", `${assetsText(m.assets)} opened while this was being checked, so the door can't price it`);
              const r = riskOf(m.assets, m.held);
              const price = prices.get(r.asset);
              if (!price) throw new Refused("policy", `${r.asset} has no price yet`);
              return n + price.usd(r);
            }, 0n),
          0n,
        );
      return {
        trade: withBuffer(prices.get(risk.asset)!.usd(risk)),
        midpoint: risk.asset !== i.assets[1] && rq.bid !== null && rq.ask !== null ? (decMid(rq.bid, rq.ask) ?? undefined) : undefined,
        committed: () => sumAtRisk([orbId]),
        free: () => {
          let money = 0n;
          for (const h of holdings(d, { sectorId: orb.sector_id })) {
            const price = prices.get(h.asset);
            if (!price) throw new Refused("policy", `${h.asset} has no price yet`);
            money += price.usd(Money.of(h.amount, h.asset, h.decimals));
          }
          return money - sumAtRisk(sectorOrbs);
        },
        tradespace: () => sumAtRisk(liveOrbIds),
      };
    } catch (error) {
      if (!(error instanceof NoValue)) throw error;
      throw new Refused("policy", `the limit is in USD and this can't be valued: ${error.message}`);
    }
  }

  async function checkThresholds(sectorId: number) {
    const d = db();
    const policy = d.query("SELECT policy FROM sectors WHERE id = ?").get(sectorId) as { policy: string };
    const parsed = SectorPolicy.safeParse(JSON.parse(policy.policy));
    const mode = d.query("SELECT mode, state FROM sectors WHERE id = ?").get(sectorId) as { mode: string; state: string };
    const liveActive = mode.mode === "live" && mode.state === "active";
    const sector = sectorFacts(d, sectorId);
    const tradespace = liveActive ? tradespaceFacts(d) : undefined;
    if (liveActive) await refuseOverThreshold(tradespacePolicy(d).thresholds, tradespace!, (t, vars) => deps.evaluate({ kind: "threshold", code: t.code }, { vars }));
    await refuseOverThreshold(parsed.success ? (parsed.data.thresholds ?? []) : [], sector, (t, vars) => deps.evaluate({ kind: "threshold", code: t.code }, { vars }));
    return JSON.stringify(tradespace === undefined ? { sector } : { sector, tradespace });
  }

  async function prepare(c: { orb_id: number; trade: unknown; instrument?: Instrument }): Promise<Prepared> {
    const d = db();
    const trade = tradeAsked(c.trade);
    const start = { orb_id: c.orb_id, assets: trade.ticket.assets, mode: trade.mode.name };
    let threadId = 0;
    const answer = await doorQuestion<UsdMeasure | undefined>({
      trade,
      now: Date.now(),
      before() {
        checkStart(d, start, { trade: 0n, committed: () => 0n, free: () => 2n ** 256n, tradespace: () => 0n });
        const thread = threadFor(d, c.orb_id, "trade");
        threadId = thread.id;
        const gate = deps.sandboxes.gateOf({ thread: thread.name, orb_id: c.orb_id });
        if (gate) throw new Refused("kind", `${thread.name} is rate limited for another ${gate.left_ms} ms, so nothing new opens`);
      },
      rules: () => (c.instrument ? Promise.resolve(c.instrument) : instrumentOf(c.orb_id, threadId, start.assets, start.mode)),
      venue: () => venueQuote(c.orb_id, threadId, start.assets),
      measure: (i, held, venue) => measureUsd(c.orb_id, i, held, venue),
      thresholds: () => checkThresholds((d.query("SELECT sector_id FROM orbs WHERE id = ?").get(c.orb_id) as { sector_id: number }).sector_id),
      after(_, usd) {
        checkStart(d, start, usd);
      },
    });
    const v = answer.venue;
    const mid = v && v.bid !== null && v.ask !== null ? decMid(v.bid, v.ask) : null;
    const decidedPrice = answer.usd?.midpoint ?? mid;
    return { trade: { ...trade, ticket: answer.ticket, json: asJson(trade.mode, answer.ticket) }, usd: answer.usd, facts: answer.facts, instrument: answer.instrument, decidedPrice };
  }

  function madeUpMoney(d: Database, orbId: number) {
    const network = row(z.object({ release_hash: z.string() }), d.query("SELECT i.release_hash FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.id = ?").get(orbId));
    const manifest = network && byHash(d, network.release_hash)?.manifest;
    return !!manifest && isSimulated(manifest);
  }

  const toThread = (a: Action) => (a.kind === "cancel" ? { action_id: a.id, target: a.target_id } : { action_id: a.id, ...a.trade });

  async function ask(a: Action, timeoutMs = callTimeout, o: { urgent?: boolean } = {}) {
    const result = await deps.sandboxes.ask(scopeFor(a), "status", { action_id: a.id }, { timeoutMs, ...(o.urgent ? { urgent: true } : {}) });
    apply(a.id, result);
  }

  function shouldRetryClose(d: Database, m: Mission): boolean {
    const closes = actionsOf(d, m.id).filter((a) => a.kind === "cancel" || (a.kind === "trade" && !isEntry(a)));
    const failures = closes.filter((a) => a.state === "failed").length;
    if (!failures) return true;
    const last = Math.max(...closes.map((a) => a.created_at));
    const wait = Math.min(100 * 2 ** failures, 300_000);
    return Date.now() - last >= wait;
  }

  type CoinFit = { orbId: number; cap?: bigint; dust?: bigint; asset: string; decimals: number; assets: AssetList; instrument?: Instrument };

  async function closeFit(m: Mission, tradeId?: string, known?: { orbId: number; instrument: Instrument }): Promise<Partial<CoinFit>> {
    const d = db();
    const selected = tradeId !== undefined ? getAction(d, tradeId) : tradesOf(d, m.id)[0];
    if (!selected || selected.mission_id !== m.id || !isEntry(selected)) return {};
    const opened = tradeOf(selected);
    const assets = opened.ticket.assets;
    const coin = baseOf(opened.mode.moves(opened.ticket));
    const left = closableOf(d, m.id, coin.asset, selected.orb_id);
    if (left <= 0n) return { orbId: selected.orb_id, cap: 0n, asset: coin.asset, decimals: coin.decimals, assets };
    const statementSays = async () => {
      const network = row(z.object({ release_hash: z.string() }), d.query("SELECT i.release_hash FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.id = ?").get(selected.orb_id));
      const declared = onPaper(d, selected.orb_id) ? true : !!(network && byHash(d, network.release_hash)?.manifest.capabilities?.statement?.positions);
      if (!declared) return null;
      try {
        const s = await deps.sandboxes.statementOf(selected.orb_id, null, { urgent: true });
        const held = s.positions?.find((p) => sameAssets(p.assets, assets) && p.side === opened.mode.heldAs(opened.ticket));
        return held ? BigInt(held.qty.amount) : 0n;
      } catch (error) {
        if (error instanceof ThreadUnavailable) return null;
        throw error;
      }
    };
    const stated = await statementSays();
    const most = stated !== null && stated < left ? stated : left;
    try {
      const i = known && known.orbId === selected.orb_id && sameAssets(known.instrument.assets, assets) ? known.instrument : await instrumentOf(selected.orb_id, selected.thread_id, assets, undefined, { urgent: true });
      const fit = baseAmountOf(opened.mode.moves(opened.mode.fit(opened.mode.close(opened.ticket, { ...coin, amount: String(most) }), i, null, "close")));
      return { orbId: selected.orb_id, cap: fit, ...(fit === 0n && most > 0n && most === left ? { dust: most } : {}), asset: coin.asset, decimals: coin.decimals, assets, instrument: i };
    } catch (error) {
      if (error instanceof Refused) return stated !== null ? { orbId: selected.orb_id, cap: most, asset: coin.asset, decimals: coin.decimals, assets } : {};
      throw error;
    }
  }

  const coinKey = (entry: Action) => {
    const t = tradeOf(entry);
    return `${entry.orb_id}:${assetsKey(t.ticket.assets)} ${t.mode.heldAs(t.ticket)}`;
  };

  async function closeFits(m: Mission, known?: { orbId: number; instrument: Instrument }): Promise<Map<string, CoinFit>> {
    const d = db();
    const first = new Map<string, Action>();
    for (const entry of tradesOf(d, m.id)) {
      const key = coinKey(entry);
      if (!first.has(key)) first.set(key, entry);
    }
    const out = new Map<string, CoinFit>();
    for (const [key, entry] of first) {
      const fit = await closeFit(m, entry.id, known);
      if (fit.asset !== undefined) out.set(key, fit as CoinFit);
    }
    return out;
  }

  function fractionOf(part: number, cap: bigint): bigint {
    if (cap <= 0n) return 0n;
    const [mantissa, expText] = String(part).toLowerCase().split("e");
    const exp = expText === undefined ? 0 : Number(expText);
    const [whole, frac = ""] = mantissa!.split(".");
    const digits = BigInt(`${whole}${frac}`);
    const scale = BigInt(frac.length - exp);
    const num = scale >= 0n ? digits : digits * 10n ** -scale;
    const den = scale >= 0n ? 10n ** scale : 1n;
    const rounded = (cap * num + den / 2n) / den;
    return rounded < 1n ? 1n : rounded;
  }

  function sendCloses(missionId: number, by: By, fits: Map<string, CoinFit>, partial?: bigint, coin?: AssetList, placed?: Placed, part?: number, orbId?: number, orbs?: Set<number>): Action[] {
    const d = db();
    const out: Action[] = [];
    const refusals: { error: Refused; entry: Action }[] = [];
    const journalRefusals = () => {
      const m = getMission(d, missionId)!;
      for (const { error, entry } of refusals) {
        const t = tradeOf(entry);
        journalRefusal(d, m.sector_id, missionId, (t.mode.close(t.ticket, { ...baseOf(t.mode.moves(t.ticket)), amount: String(baseAmountOf(t.mode.moves(t.ticket))) }) as { side?: string }).side ?? "", error);
      }
    };
    const caps = new Map([...fits].map(([key, fit]) => [key, fit.cap]));
    const totalCap = [...caps.values()].reduce<bigint>((sum, cap) => sum + (cap ?? 0n), 0n);
    const left = new Map<string, bigint>();
    const budgets = new Map<string, bigint>();
    const lots = new Map<string, Instrument>();
    for (const [key, fit] of fits) if (fit.instrument !== undefined) lots.set(key, fit.instrument);
    const pairBudget = (key: string): bigint => {
      let fresh = 0n;
      for (const a of tradesOf(d, missionId)) if (coinKey(a) === key) fresh += closableOfTrade(d, a.id);
      const cap = caps.get(key);
      return cap !== undefined && cap < fresh ? cap : fresh;
    };
    for (const entry of tradesOf(d, missionId)) {
      if (orbId !== undefined && entry.orb_id !== orbId) continue;
      if (orbs !== undefined && !orbs.has(entry.orb_id)) continue;
      const key = coinKey(entry);
      if (!fits.has(key)) continue;
      if (coin && !sameAssets(tradeOf(entry).ticket.assets, coin)) continue;
      if (part !== undefined && !budgets.has(key)) budgets.set(key, fractionOf(part, pairBudget(key)));
      const initial = part !== undefined ? budgets.get(key)! : partial;
      const wanted = initial === undefined ? undefined : (left.get(key) ?? initial);
      if (wanted !== undefined && wanted <= 0n && totalCap > 0n) continue;
      let made: Action[];
      try {
        made = admitClose(d, missionId, by, wanted, caps.get(key), entry.id, placed, orbId, part === undefined ? undefined : lots) ?? [];
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        refusals.push({ error, entry });
        continue;
      }
      out.push(...made);
      if (made.some((a) => a.kind === "cancel")) {
        if (out.length) journalRefusals();
        return out;
      }
      const sold = made.reduce((n, a) => n + askedOf(a), 0n);
      const cap = caps.get(key);
      if (cap !== undefined) caps.set(key, cap - sold);
      if (wanted !== undefined) left.set(key, wanted - sold);
    }
    if (out.length) journalRefusals();
    else if (refusals.length) throw refusals[0]!.error;
    return out;
  }

  async function placedOf(m: Mission, exit: Exit | undefined, coin: AssetList | undefined, orbId?: number, held?: boolean, known?: Instrument): Promise<Placed | undefined> {
    if (!exit || exit.type === "market") return undefined;
    const first = tradesOf(db(), m.id).find((a) => (orbId === undefined || a.orb_id === orbId) && (!coin || sameAssets(tradeOf(a).ticket.assets, coin)));
    const assets = coin ?? (first ? tradeOf(first).ticket.assets : undefined);
    if (!assets || !first) throw new Refused("mission", `mission ${m.id} has no trade to close`);
    const instrument = known ?? (await instrumentOf(first.orb_id, first.thread_id, assets, undefined, { urgent: true }));
    if (exit.type === "oco" || exit.type === "take_profit" || exit.type === "take_profit_limit") {
      const side = exitSideOf(tradeOf(first).ticket.side);
      const q = await venueQuote(first.orb_id, first.thread_id, assets, { urgent: true }).catch((error) => {
        if (error instanceof Refused) return null;
        throw error;
      });
      const price = q ? priceNowFor(side, q) : null;
      const why = price ? ticketFiresAtOnce(exit as Ticket, side, price) : null;
      if (why) throw new Refused("policy", why);
    }
    return { exit, instrument, asked: held ? "held" : true };
  }

  const actionsOfAsk = (d: Database, missionId: number, askId: string) =>
    rows(ActionRow, d.query("SELECT * FROM actions WHERE mission_id = ? AND ask_id = ? ORDER BY created_at, rowid").all(missionId, askId));

  function stamp(d: Database, askRef: { id: string; to: string; block?: string; expect?: unknown } | undefined, actions: readonly Action[]) {
    if (askRef === undefined) return;
    for (const a of actions) {
      d.query("UPDATE actions SET ask_id = ?, ask_to = ?, ask_block = COALESCE(?, ask_block), expect = COALESCE(?, expect) WHERE id = ?").run(
        askRef.id,
        askRef.to,
        askRef.block ?? null,
        askRef.expect == null ? null : JSON.stringify(askRef.expect),
        a.id,
      );
    }
  }

  function leaveDust(d: Database, m: Mission, fit: CoinFit) {
    const moved = { amount: String(-fit.dust!), asset: fit.asset, decimals: fit.decimals };
    const seq = append(d, {
      sector_id: m.sector_id,
      mission_id: m.id,
      type: "position.dust",
      by: DOOR,
      cause: String(m.id),
      content: { mission_id: m.id, moved, why: "smaller than the venue's lot step, so it can't be sold" },
    });
    post(d, {
      sectorId: m.sector_id,
      orbId: fit.orbId,
      seq,
      entry: `dust:${m.id}:${seq}`,
      legs: [
        { account: accounts.position(m.id), money: moved },
        { account: accounts.trading(fit.asset), money: { ...moved, amount: String(fit.dust!) } },
      ],
    });
    settleMission(d, m.id, HOST);
  }

  async function driveClosing(missionId: number, by: By = HOST, intent?: PendingIntent) {
    const d = db();
    const m = getMission(d, missionId);
    if (!m || m.state === "closed") return;
    if (!intent && m.state !== "closing") return;
    if (!shouldRetryClose(d, m)) return;
    if (actionsOf(d, missionId).some(isInFlight)) return;
    const filter = intent?.orbs;
    const fits = await closeFits(m);
    let actions: Action[] = [];
    d.transaction(() => {
      try {
        const dust = [...fits.values()].filter(
          (fit) => fit.dust && (filter === undefined || filter.has(fit.orbId)) && levelOf(killsOver(d, missionTarget(d, getMission(d, missionId)!, fit.orbId))) !== "freeze",
        );
        if (dust.length) {
          for (const fit of dust) leaveDust(d, getMission(d, missionId)!, fit);
          return;
        }
        actions = sendCloses(missionId, by, fits, undefined, intent?.coin, undefined, undefined, undefined, filter);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        settleMission(d, missionId, by);
      }
    }).immediate();
    for (const action of actions) await track(send(action.id));
  }

  async function exitScope(sectorId: number, scope: KillScope, by: By, standing = false, killId?: string) {
    const d = db();
    const killStands = () => killId === undefined || standingKills(d, sectorId).some((k) => k.id === killId);
    for (const sid of sectorsBound(d, sectorId, scope)) {
      if (!killStands()) return;
      const open = rows(MissionRow, d.query("SELECT * FROM missions WHERE sector_id = ? AND state != 'closed'").all(sid));
      await Promise.all(
        open.map(async (mission) => {
          if (mission.state === "exploring") {
            if (explorationCovered(d, mission, scope)) {
              try {
                d.transaction(() => {
                  if (!killStands()) return;
                  closeExploration(d, mission.id, { kind: "policy" });
                }).immediate();
              } catch (error) {
                deps.log("kill-close-failed", { mission: mission.id, reason: error instanceof Error ? error.message : String(error) });
              }
            }
            return;
          }
          const orbs = orbsOf(d, mission.id);
          const coveredOrbs = orbs.filter((orbId) => covers(scope, missionTarget(d, mission, orbId)));
          if (!coveredOrbs.length) return;
          const actions: Action[] = [];
          const fits = await closeFits(getMission(d, mission.id)!);
          let active = true;
          d.transaction(() => {
            if (!killStands()) { active = false; return; }
            const m = getMission(d, mission.id)!;
            if (!isOneOf(MISSION_CLOSABLE, m.state)) return;
            for (const orbId of coveredOrbs) {
              if (standing && levelOf(killsOver(d, missionTarget(d, m, orbId))) === "freeze") continue;
              try {
                actions.push(...sendCloses(mission.id, by, fits, undefined, undefined, undefined, undefined, orbId));
              } catch (error) {
                if (!(error instanceof Refused)) throw error;
                const o = openingOf(d, mission.id);
                const closeSide = o ? (o.mode.close(o.ticket, { ...baseOf(o.mode.moves(o.ticket)), amount: String(baseAmountOf(o.mode.moves(o.ticket))) }) as { side?: string }).side ?? "" : "";
                journalRefusal(d, sid, mission.id, closeSide, error);
              }
            }
          }).immediate();
          if (!active) return;
          const intent: PendingIntent = { orbs: new Set(coveredOrbs), killId };
          registerPending(mission.id, intent);
          for (const action of actions) await track(send(action.id));
          await driveClosing(mission.id, by, intent);
        }),
      );
    }
  }

  async function sweep() {
    const d = deps.db();
    if (!d) return;
    const asks = rows(ActionRow, d.query(`SELECT * FROM actions WHERE state IN ${sqlList(ACTION_ASKED_ABOUT)}`).all());
    for (const a of asks) {
      try {
        await ask(a);
      } catch (error) {
        if (!(error instanceof ThreadUnavailable)) deps.log("sweep-ask-failed", { action: a.id, reason: (error as Error).message });
      }
      if (!deps.db()) return;
    }
    if (!deps.db()) return;
    for (const missionId of [...pendingClosing.keys()]) {
      pruneIntents(missionId);
      for (const intent of [...(pendingClosing.get(missionId) ?? [])]) await driveClosing(missionId, HOST, intent);
      if (!deps.db()) return;
    }
    const closing = d.query("SELECT id FROM missions WHERE state = 'closing'").all() as { id: number }[];
    for (const { id } of closing) if (!pendingClosing.has(id)) await driveClosing(id);
    const sectors = d.query("SELECT id FROM sectors").all() as { id: number }[];
    for (const s of sectors) {
      for (const k of standingKills(d, s.id)) {
        if (k.reason === "mission_aborted" && k.scope.kind === "mission" && (d.query("SELECT state FROM missions WHERE id = ?").get(k.scope.id) as { state: string } | null)?.state === "closed") {
          liftKill(d, s.id, k.id, "the aborted mission has closed", HOST, "conditionMet");
          continue;
        }
        if (k.level === "flatten") await exitScope(s.id, k.scope, HOST, true, k.id);
      }
    }
    if (!deps.db()) return;
    for (const s of sectors) {
      for (const k of standingKills(d, s.id)) {
        if (k.reason !== "unresolved_at_boot" || k.scope.kind !== "orb") continue;
        const unresolved = d.query(`SELECT 1 FROM actions WHERE orb_id = ? AND state IN ${sqlList(ACTION_UNANSWERED)} LIMIT 1`).get(k.scope.id);
        if (!unresolved) d.transaction(() => liftKill(d, s.id, k.id, "its actions are resolved", HOST, "conditionMet")).immediate();
      }
    }
  }

  return {
    async recover(beforeCloseExplorations?: () => void) {
      const d = db();
      d.transaction(() => {
        for (const { id } of d.query("SELECT id FROM sectors").all() as { id: number }[]) {
          for (const k of standingKills(d, id)) {
            if (k.reason === "unanswering" || k.reason === "login_refused") liftKill(d, id, k.id, "its worker is gone: the host restarted", HOST, "conditionMet");
          }
        }
        for (const a of d.query("SELECT * FROM actions WHERE state = 'requested'").all() as Action[]) {
          move(d, actionMachine, "actions", a.id, "requested", "failed", { reason: "found at boot: it never left" });
        }
        for (const a of d.query("SELECT * FROM actions WHERE state = 'sent'").all() as Action[]) {
          move(d, actionMachine, "actions", a.id, "sent", "unknown");
        }
        for (const { id } of d.query("SELECT id FROM missions WHERE state != 'closed'").all() as { id: number }[]) settleMission(d, id, HOST);
      }).immediate();

      const fenced = new Set<number>();
      const open = rows(ActionRow, d.query(`SELECT * FROM actions WHERE state IN ${sqlList(ACTION_ASKED_ABOUT)} ORDER BY state DESC`).all());
      for (const a of open) {
        if (fenced.has(a.orb_id)) continue;
        try {
          await ask(a, Math.min(callTimeout, 3000));
        } catch (error) {
          const reason = (error as Error).message;
          if (!(error instanceof ThreadUnavailable)) deps.log("recover-ask-failed", { action: a.id, reason });
          if (getAction(d, a.id)!.state !== "unknown") continue;
          fenced.add(a.orb_id);
          d.transaction(() => raiseKill(d, a.sector_id, { reason: "unresolved_at_boot", scope: { kind: "orb", id: a.orb_id }, why: `its thread can't answer: ${reason}` }, HOST)).immediate();
        }
      }
      for (const w of owing(d, "1 = 1")) await sellAfterCancel(w.mission_id, w.ask_id).catch(() => {});
      for (const w of owingStops(d, "1 = 1")) await stopAfterCancel(w.id).catch(() => {});
      beforeCloseExplorations?.();
      d.transaction(() => {
        for (const m of rows(MissionRow, d.query("SELECT * FROM missions WHERE state = 'exploring'").all())) closeExploration(d, m.id, HOST);
      }).immediate();
    },

    startSweep(ms = deps.sweepMs ?? 5000) {
      sweepTimer = setInterval(() => {
        if (sweeping) return;
        sweeping = sweep()
          .catch((e) => {
            stopIfBroken(e);
            deps.log("sweep-failed", { reason: (e as Error).message });
          })
          .finally(() => {
            sweeping = null;
          });
      }, ms);
    },

    closeDoor() {
      closed = true;
    },

    async stop() {
      closed = true;
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = null;
      const work = [...inFlight, ...(sweeping ? [sweeping] : [])];
      await Promise.race([Promise.allSettled(work), Bun.sleep(deps.drainMs)]);
    },

    sweepOnce: () => sweep(),
    prepare,

    async startMission(c: { command_id: string; orb_id: number; trade: unknown; started_by?: By["kind"]; deployment_id?: number; version_id?: number }) {
      if (closed) throw new Refusal(503, "the host is stopping, so nothing new opens");
      const d = db();
      const by: By = { kind: c.started_by ?? "user" };
      const asked = tradeAsked(c.trade);
      const assets = asked.ticket.assets;
      const hash = canonicalHash({ orb_id: c.orb_id, trade: asked.json });
      const seenOf = () => {
        const seen = row(z.object({ id: z.number(), command_hash: z.string() }), d.query("SELECT id, command_hash FROM missions WHERE command_id = ?").get(c.command_id));
        if (seen && seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already started a different mission`);
        return seen;
      };
      const seen = seenOf();
      if (seen) return { mission: getMission(d, seen.id)!, created: false };

      const sectorRow = d.query("SELECT sector_id FROM orbs WHERE id = ?").get(c.orb_id) as { sector_id: number } | null;
      if (!sectorRow) throw new Refusal(404, `no orb ${c.orb_id}`);

      let missionId = 0;
      let repeat = false;
      let ready: Prepared;
      try {
        const facts = () => {
          const s = d.query("SELECT mode, state FROM sectors WHERE id = ?").get(sectorRow.sector_id) as { mode: string; state: string };
          const sector = sectorFacts(d, sectorRow.sector_id);
          return JSON.stringify(s.mode === "live" && s.state === "active" ? { sector, tradespace: tradespaceFacts(d) } : { sector });
        };
        ready = await prepare(c);
        for (let tries = 0; ; tries++) {
          if (facts() === ready.facts || tries === 2) break;
          ready = await prepare(c);
        }
        d.transaction(() => {
          const again = seenOf();
          if (again) { missionId = again.id; repeat = true; return; }
          if (facts() !== ready.facts) throw new Refused("policy", "the sector changed while its thresholds were being checked");
          const orb = checkStart(d, { orb_id: c.orb_id, assets, mode: asked.mode.name }, ready.usd);
          const closedTo = c.deployment_id === undefined ? null : requireEntriesOpen(d, c.deployment_id);
          if (closedTo) throw new Refused("scope", closedTo);
          const inserted = d
            .query(
              `INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at)
               VALUES (?, ?, ?, ?, 'exploring', ?, ?, ?) RETURNING id`,
            )
            .get(orb.sector_id, c.deployment_id ?? null, c.version_id ?? null, by.kind, c.command_id, hash, Date.now()) as { id: number };
          missionId = inserted.id;
          append(d, { sector_id: orb.sector_id, mission_id: inserted.id, type: "mission.started", by, cause: c.command_id, content: { deployment_id: c.deployment_id ?? 0, version: String(c.version_id ?? "0"), lane: {} } });
        }).immediate();
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        d.transaction(() => append(d, { sector_id: sectorRow.sector_id, mission_id: null, type: "blocked", by: DOOR, cause: c.command_id, content: { orb_id: c.orb_id, assets, reason: error.message } })).immediate();
        throw new Refusal(409, error.message);
      }
      if (repeat) return { mission: getMission(d, missionId)!, created: false };

      let entry: Action | null = null;
      d.transaction(() => {
        try {
          entry = admitEntry(d, missionId, c.orb_id, ready.trade, by, ready.usd);
          if (ready.decidedPrice !== null) try { d.query("UPDATE actions SET decided_price = ? WHERE id = ?").run(ready.decidedPrice, entry.id); } catch { /* best-effort */ }
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          journalRefusal(d, sectorRow.sector_id, missionId, ready.trade.ticket.side ?? "", error);
          settleMission(d, missionId, by);
        }
      }).immediate();
      if (entry) await track(send((entry as Action).id));
      return { mission: getMission(d, missionId)!, created: true };
    },

    async instrumentFor(orbId: number, assets: AssetList, mode?: string, o: { urgent?: boolean } = {}): Promise<Instrument> {
      const d = db();
      const i = await instrumentOf(orbId, threadFor(d, orbId, "trade").id, assets, mode, o);
      for (const [asset, decimals] of [
        [i.qty_asset, i.qty_decimals],
        [i.quote, i.quote_decimals],
      ] as const) {
        const held = rows(z.object({ decimals: z.number() }), d.query("SELECT DISTINCT decimals FROM postings WHERE orb_id = ? AND asset = ?").all(orbId, asset));
        const other = held.find((h) => h.decimals !== decimals);
        if (other) throw new Refused("instrument", `${i.display} counts ${asset} in ${decimals} decimals, and the books hold it in ${other.decimals}`);
      }
      return i;
    },

    actionsOfAsk: (missionId: number, askId: string) => actionsOfAsk(db(), missionId, askId),

    onAsk(listen: (missionId: number, ask: AskRef) => void) {
      askListeners.add(listen);
      return () => void askListeners.delete(listen);
    },

    onGone(listen: (missionId: number, gone: GoneRef) => void) {
      goneListeners.add(listen);
      return () => void goneListeners.delete(listen);
    },

    async enter(missionId: number, orbId: number, rawTrade: unknown, by: By = USER, askRef?: AskRef, instrument?: Instrument) {
      const d = db();
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      if (askRef !== undefined && actionsOfAsk(d, missionId, askRef.id).length) return actionsOfAsk(d, missionId, askRef.id);
      const before = askRef === undefined ? null : refusalOfAsk(d, missionId, askRef.id);
      if (before) throw before;
      let ready: Prepared;
      try {
        ready = await prepare({ orb_id: orbId, trade: rawTrade, instrument });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        let side = "";
        try { side = tradeAsked(rawTrade).ticket.side ?? ""; } catch { /* ignore */ }
        d.transaction(() => { if (askRef === undefined || !refusalOfAsk(d, missionId, askRef.id)) journalRefusal(d, m.sector_id, missionId, side, error, askRef?.id); }).immediate();
        throw error;
      }
      let made: Action[] = [];
      let refusal: Refused | null = null;
      d.transaction(() => {
        if (askRef !== undefined && actionsOfAsk(d, missionId, askRef.id).length) return;
        if (askRef !== undefined && (refusal = refusalOfAsk(d, missionId, askRef.id))) return;
        try {
          made = [admitEntry(d, missionId, orbId, ready.trade, by, ready.usd)];
          if (ready.decidedPrice !== null) try { d.query("UPDATE actions SET decided_price = ? WHERE id = ?").run(ready.decidedPrice, made[0]!.id); } catch { /* best-effort */ }
          stamp(d, askRef, made);
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          journalRefusal(d, m.sector_id, missionId, ready.trade.ticket.side ?? "", error, askRef?.id);
          refusal = error;
        }
      }).immediate();
      if (refusal) throw refusal;
      for (const action of made) await track(send(action.id));
      return askRef !== undefined ? actionsOfAsk(d, missionId, askRef.id) : made.map((a) => getAction(d, a.id)!);
    },

    async closeBranch(missionId: number, tradeIds: readonly string[], by: By = USER, askRef?: AskRef) {
      const d = db();
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      if (askRef !== undefined && actionsOfAsk(d, missionId, askRef.id).length) {
        await sellAfterCancel(missionId, askRef.id);
        return actionsOfAsk(d, missionId, askRef.id);
      }
      let actions: Action[] = [];
      d.transaction(() => {
        if (askRef !== undefined && actionsOfAsk(d, missionId, askRef.id).length) return;
        actions = admitBranchClose(d, missionId, by, [...tradeIds]);
        stamp(d, askRef, actions);
        owe(d, askRef, actions, { trades: [...tradeIds] });
      }).immediate();
      for (const action of actions) await track(send(action.id));
      if (askRef !== undefined) await sellAfterCancel(missionId, askRef.id);
      return askRef !== undefined ? actionsOfAsk(d, missionId, askRef.id) : actions.map((a) => getAction(d, a.id)!);
    },

    async close(missionId: number, qty?: string, by: By = USER, o: { ask?: AskRef; coin?: AssetList; exit?: Exit; orbId?: number; part?: number; held?: boolean; instrument?: Instrument } = {}) {
      const d = db();
      if (qty !== undefined && o.part !== undefined) throw new Refused("mission", "a close takes a qty or a part, not both");
      if (o.part !== undefined && !(o.part > 0 && o.part <= 1)) throw new Refused("mission", "part runs from 0 to 1");
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      const askRef = o.ask;
      if (askRef !== undefined && actionsOfAsk(d, missionId, askRef.id).length) {
        await sellAfterCancel(missionId, askRef.id);
        return getMission(d, missionId)!;
      }
      let actions: Action[] = [];
      const known = o.instrument && o.orbId !== undefined ? { orbId: o.orbId, instrument: o.instrument } : undefined;
      const fits = await closeFits(m, known);
      const placed = await placedOf(m, o.exit, o.coin, o.orbId, o.held, o.instrument);
      const partial = qty === undefined ? undefined : BigInt(qty);
      const fraction = o.part !== undefined && o.part < 1 ? o.part : undefined;
      d.transaction(() => {
        if (askRef !== undefined && actionsOfAsk(d, missionId, askRef.id).length) return;
        actions = sendCloses(missionId, by, fits, fraction !== undefined ? undefined : partial, o.coin, placed, fraction, o.orbId);
        stamp(d, askRef, actions);
        owe(d, askRef, actions, {
          ...(qty !== undefined ? { qty } : {}),
          ...(o.coin ? { coin: o.coin } : {}),
          ...(o.exit ? { exit: o.exit } : {}),
          ...(o.orbId !== undefined ? { orbId: o.orbId } : {}),
          ...(o.held ? { held: true } : {}),
        });
      }).immediate();
      if (o.ask?.block !== undefined && actions.length) await stampClosePrices(actions);
      const intent: PendingIntent | undefined =
        qty === undefined && o.ask === undefined && o.part === undefined ? { orbs: new Set(o.orbId !== undefined ? [o.orbId] : orbsOf(d, missionId)), coin: o.coin } : undefined;
      if (intent) registerPending(missionId, intent);
      for (const action of actions) await track(send(action.id));
      if (askRef !== undefined) await sellAfterCancel(missionId, askRef.id);
      if (!actions.length) await driveClosing(missionId, by, intent);
      await driveClosing(missionId, by, intent);
      return getMission(d, missionId)!;
    },

    async armStop(missionId: number, triggerPrice: string, by: By = USER, o: { qty?: bigint | "held"; trade?: string; ask?: AskRef; price?: string; coin?: AssetList; orbId?: number; instrument?: Instrument; replace?: boolean } = {}) {
      const d = db();
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      if (o.ask !== undefined && actionsOfAsk(d, missionId, o.ask.id).length) return getMission(d, missionId)!;
      let trades = tradesOf(d, m.id);
      if (o.trade !== undefined) trades = trades.filter((a) => a.id === o.trade);
      if (o.coin !== undefined) trades = trades.filter((a) => sameAssets(tradeOf(a).ticket.assets, o.coin!));
      if (o.orbId !== undefined) trades = trades.filter((a) => a.orb_id === o.orbId);
      const coins = new Set(trades.map((a) => coinKey(a)));
      const first = coins.size === 1 ? trades[0] : undefined;
      const assets = first ? tradeOf(first).ticket.assets : [];
      const instrument = o.instrument
        ? o.instrument
        : o.coin !== undefined
          ? await instrumentOf(first?.orb_id ?? tradesOf(d, m.id)[0]?.orb_id ?? 0, first?.thread_id ?? tradesOf(d, m.id)[0]?.thread_id ?? 0, assets, undefined, { urgent: true })
          : first
            ? await instrumentOf(first.orb_id, first.thread_id, assets, undefined, { urgent: true }).catch((error) => {
                if (error instanceof Refused) return null;
                throw error;
              })
            : null;
      const coinAsset = first ? baseOf(tradeOf(first).mode.moves(tradeOf(first).ticket)).asset : undefined;
      const preResting = activeStop(d, m, coinAsset, o.orbId);
      const moveQuote = preResting ? await venueQuote(preResting.orb_id, preResting.thread_id, tradeOf(preResting).ticket.assets, { urgent: true }) : null;
      if (first) {
        const side = exitSideOf(tradeOf(first).ticket.side);
        const q = moveQuote ?? (await venueQuote(first.orb_id, first.thread_id, assets, { urgent: true }).catch((error) => { if (error instanceof Refused) return null; throw error; }));
        const price = q ? priceNowFor(side, q) : null;
        const why = price ? firesAtOnce("stop", side, triggerPrice, price) : null;
        if (why) throw new Refused("policy", why);
      }
      let action: Action | null = null;
      let didMove = false;
      d.transaction(() => {
        if (o.ask !== undefined && actionsOfAsk(d, missionId, o.ask.id).length) return;
        const freshM = getMission(d, missionId);
        const resting = freshM ? activeStop(d, freshM, coinAsset, o.orbId) : undefined;
        const isMove = !!resting && isInFlight(resting) && (o.replace === true || o.qty === undefined || o.qty === "held" || o.qty > closableOf(d, m.id, coinAsset, resting.orb_id));
        if (isMove) {
          const moveInfo = {
            restingTrigger: stopTriggerOf(tradeOf(resting!).ticket) ?? "",
            currentPrice: moveQuote ? (moveQuote.bid ?? moveQuote.ask) : null,
            restingQty: askedOf(resting!) - filledOf(d, resting!.id),
          };
          action = admitStopMove(d, missionId, triggerPrice, by, resting!, moveInfo, instrument, o.qty, o.trade, o.price, o.coin, o.orbId);
          stamp(d, o.ask, [action]);
          const owed: StopOwed = {
            trigger_price: triggerPrice,
            ...(o.price ? { price: o.price } : {}),
            ...(o.qty !== undefined ? { qty: String(o.qty) } : {}),
            ...(o.trade ? { trade: o.trade } : {}),
            ...(o.coin ? { coin: o.coin } : {}),
            ...(o.orbId !== undefined ? { orbId: o.orbId } : {}),
          };
          d.query("UPDATE actions SET ask_stop = ? WHERE id = ?").run(JSON.stringify(owed), action.id);
          didMove = true;
        } else {
          action = admitStop(d, missionId, triggerPrice, by, instrument, o.qty, o.trade, o.price, o.coin, o.orbId);
          stamp(d, o.ask, [action]);
        }
      }).immediate();
      if (action) await track(send((action as Action).id));
      if (didMove && action) await stopAfterCancel((action as Action).id).catch(() => {});
      return getMission(d, missionId)!;
    },

    async cancelAction(actionId: string, by: By = USER, askRef?: AskRef): Promise<Action | null> {
      const d = db();
      let cancelId: string | null = null;
      d.transaction(() => {
        const minted = admitCancel(d, actionId, by);
        if (minted) {
          cancelId = minted.id;
          if (askRef) stamp(d, askRef, [minted]);
        }
      }).immediate();
      if (cancelId !== null) {
        await track(send(cancelId));
        return getAction(d, cancelId);
      }
      return null;
    },

    async kill(sectorId: number, scope: KillScope, level: Level, why: string) {
      const d = db();
      requireInSector(d, sectorId, scope);
      const k = d.transaction(() => raiseKill(d, sectorId, { reason: "pressed", scope, level, detail: crypto.randomUUID(), why }, USER)).immediate();
      if (level === "flatten") await exitScope(sectorId, scope, USER, false, k.id);
      return k;
    },

    lift(sectorId: number, id: string) {
      const d = db();
      d.transaction(() => liftKill(d, sectorId, id, "you lifted it", USER, "asLifter")).immediate();
      return standingKills(d, sectorId);
    },

    exitScope: (sectorId: number, scope: KillScope, by: By, standing?: boolean, killId?: string) => exitScope(sectorId, scope, by, standing ?? false, killId),

    askAbout: async (actionId: string) => {
      const a = getAction(db(), actionId);
      if (a && isInFlight(a)) await ask(a);
    },

    writeOff(actionId: string, note: string) {
      const d = db();
      return d.transaction(() => {
        const a = getAction(d, actionId);
        if (!a) throw new Refusal(404, `no action ${actionId}`);
        if (a.state !== "unknown") throw new Refusal(409, `${actionId} is ${a.state}; only unknown can be written off`);
        move(d, actionMachine, "actions", a.id, "unknown", "failed", { reason: `written off: ${note}` });
        append(d, { sector_id: a.sector_id, mission_id: a.mission_id, type: "action.written_off", by: USER, cause: a.id, content: { action_id: a.id, note } });
        if (a.mission_id !== null) settleMission(d, a.mission_id, USER);
        liftResolved(d, a.sector_id, a.orb_id, a.id);
        return getAction(d, a.id)!;
      }).immediate();
    },

    reported(orbId: number, raw: unknown) {
      const d = deps.db();
      if (!d) return;
      const id = z.object({ action_id: z.string() }).safeParse(raw);
      const a = id.success ? getAction(d, id.data.action_id) : null;
      if (a) {
        if (a.orb_id !== orbId) return deps.log("report-ignored", { orb: orbId, reason: "it names an action on another orb" });
        apply(a.id, raw);
        return;
      }
      if (!unsolicited(d, orbId, raw)) deps.log("report-ignored", { orb: orbId, reason: "it names no action on this orb" });
    },

    healthChanged(s: SandboxScope, unhealthy: boolean) {
      const d = deps.db();
      if (!d || s.kind === "public" || s.orb_id === null) return;
      const orbId = s.orb_id;
      d.transaction(() => {
        if (unhealthy) raiseKill(d, s.sector_id, { reason: "unanswering", scope: { kind: "orb", id: orbId }, detail: s.thread, why: `${s.thread} isn't answering` }, HOST);
        else liftKill(d, s.sector_id, `unanswering:orb-${orbId}:${s.thread}`, `${s.thread} is answering again`, HOST, "conditionMet");
      }).immediate();
    },

    threadSaid(s: SandboxScope, kind: Extract<ErrorKind, "unauthorized" | "venue_down">, standing: boolean) {
      const d = deps.db();
      if (!d || s.kind === "public" || s.orb_id === null) return;
      const orbId = s.orb_id;
      const reason = kind === "unauthorized" ? "login_refused" : "unanswering";
      d.transaction(() => {
        if (standing) {
          if (kind === "unauthorized" && orbId > 0) {
            const orb = row(z.object({ state: z.string() }), d.query("SELECT state FROM orbs WHERE id = ?").get(orbId));
            if (orb && orb.state === "created") return;
          }
          raiseKill(
            d,
            s.sector_id,
            {
              reason,
              scope: { kind: "orb", id: orbId },
              detail: s.thread,
              why: `${s.thread}: ${kind === "unauthorized" ? "its login is missing, wrong or expired" : "its venue isn't answering"}`,
            },
            HOST,
          );
        } else {
          liftKill(d, s.sector_id, `${reason}:orb-${orbId}:${s.thread}`, `${s.thread} is answering again`, HOST, "conditionMet");
        }
      }).immediate();
    },

    view(m: Mission) {
      const d = db();
      const opened = openingOf(d, m.id);
      const assets = opened?.ticket.assets ?? [];
      const orbs = orbsOf(d, m.id);
      return {
        id: m.id,
        sector_id: m.sector_id,
        orbs,
        assets,
        trade: opened?.json ?? null,
        state: m.state,
        started_by: m.started_by,
        positions: [...positionsOf(d, m.id)].map(([asset, amount]) => ({ asset, position: String(amount), closable: String(closableOf(d, m.id, asset)) })),
        position: String(positionOf(d, m.id)),
        closable: String(closableOf(d, m.id)),
        pending: actionsOf(d, m.id).some(isInFlight),
        actions: actionsOf(d, m.id).map((a) => ({
          id: a.id,
          orb_id: a.orb_id,
          kind: a.kind,
          trade_id: a.trade_id,
          state: a.state,
          trade: a.trade,
          started_by: a.started_by,
          reason: a.reason,
          filled: String(filledOf(d, a.id)),
        })),
      };
    },
  };
}

export type Trading = ReturnType<typeof createTrading>;
