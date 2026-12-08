import type { Database } from "bun:sqlite";
import { z } from "zod";
import { BY_KINDS, Report as SpecReport } from "@agentix/spec";
import { BrokenRule, canonicalHash, isOneOf, move, row, rows, sqlList, stopIfBroken } from "@agentix/kernel";
import { ACTION_ASKED_ABOUT, ACTION_FINAL, ACTION_UNANSWERED, actionMachine, MISSION_CLOSABLE } from "../lifecycle/machines";
import { ThreadSaysNo, ThreadUnavailable, type ErrorKind, type Sandboxes, type Scope } from "../sandbox/sandboxes";
import { Refusal } from "../tradespace/errors";
import { atRisk, assetRules, doorQuestion, withBuffer } from "./instruments";
import { asJson, baseAmountOf, baseOf, Exit, readTrade, type ReadTrade, type Ticket, TradeRefused } from "../modes";
import { AssetList, assetsKey, assetsText, sameAssets } from "../modes/assets";
import { Instrument, Quote, places, scaled } from "../threads/market";
import type { EvaluateThreshold } from "../composer/wasm";
import { refuseOverThreshold } from "../composer/wasm";
import { NoValue, valueInUsd, type Valuation } from "./valuation";
import { Money } from "@agentix/kernel";
import type { UsdMeasure } from "./engine";
import { exitSideOf, firesAtOnce, priceNowFor, ticketFiresAtOnce } from "../modes/triggers";
import { byHash } from "../threads/releases";
import { onPaper } from "../threads/paper";
import { isSimulated } from "../threads/manifest";
import { OrbPolicy, Refused, SectorPolicy, activeStop, admitBranchClose, admitClose, admitEntry, admitStop, admitStopMove, checkStart, committedByMission, journalRefusal, refusalOfAsk, stopTriggerOf, tradespacePolicy, tradespaceFacts, type Placed, sectorFacts, threadFor } from "./door";
import {
  type ChainSwapLimits,
  NATIVE_ASSET_ADDRESS,
  applyGasReserve,
  evaluateChainAdmission,
  networkFromAsset,
  networkFromAssets,
  orbGasReserveOf,
  orbWalletAccountOf,
  readActionLimits,
  resolveChainAssetAddress,
  resolveOrbChain,
} from "./chain-limits";
import { openChainIssue, resolveIssueByKey } from "../reflex/adjustments";
import { accounts } from "./books";
import { holdings } from "./figures";
import { requireEntriesOpen } from "../reflex/winding";
import { finishRevoking } from "./revoking";
import { covers, explorationCovered, type KillScope, sectorsBound, killsOver, type Level, levelOf, liftKill, missionTarget, raiseKill, standingKills } from "./kills";
import { fillLegs, post } from "./books";
import { MoneyWire, append, type By } from "./journal";
import { ActionRow, actionsOf, askedOf, closableOf, closableOfTrade, closeExploration, filledOf, getAction, getMission, isEntry, isInFlight, MissionRow, openingOf, orbsOf, positionOf, positionsOf, quoteOfPrice, quoteSpentOf, settleMission, tradesOf, tradeOf, type Action, type Mission } from "./positions";
import { measureOrderEnd, measureStopResting, sweepDailyReports, sweepTimeouts, STOP_TYPES, fillsOf } from "./expectations";
import { decMid } from "./dec-mid";

/** The door's answer before an entry: the trade fitted to the venue's rules, and what it measured. */
type Prepared = { trade: ReadTrade; usd: UsdMeasure | undefined; facts: string; instrument: Instrument; decidedPrice: string | null };

/** A trade someone asked for, read through its mode, or a 400 saying why it isn't one. */
function tradeAsked(raw: unknown): ReadTrade {
  try {
    return readTrade(raw);
  } catch (error) {
    if (error instanceof TradeRefused) throw new Refusal(400, error.message);
    throw error;
  }
}

// A venue's rules are small and cached by no one, so a slow answer isn't a stuck one.
const INSTRUMENTS_TIMEOUT_MS = 5_000;

// What a thread says about an action. Parsed, never trusted, and checked against the action. Its
// money has the journal's own shape, so nothing that passes here can fail to be written there.
// The page's report (docs/reference/threads/tools/trade.mdx), from @agentix/spec, with nothing of this host's own (build plan 6.2e).
export const Report = SpecReport.strip();
type Report = z.infer<typeof Report>;

const MISMATCHES_BEFORE_KILL = 3;
const USER: By = { kind: "user" };
const HOST: By = { kind: "host" };
const DOOR: By = { kind: "door" };

/** A kill you press names something in that sector; nothing a caller says about scope is believed. */
function requireInSector(d: Database, sectorId: number, scope: KillScope) {
  const owner = (table: "orbs" | "missions" | "deployments", id: number) => row(z.object({ sector_id: z.number() }), d.query(`SELECT sector_id FROM ${table} WHERE id = ?`).get(id));
  const ok =
    scope.kind === "sector" ? scope.id === sectorId
    : scope.kind === "orb" ? owner("orbs", scope.id)?.sector_id === sectorId
    : scope.kind === "mission" ? owner("missions", scope.id)?.sector_id === sectorId
    : scope.kind === "strategy" ? owner("deployments", scope.id)?.sector_id === sectorId
    : scope.kind === "release" ? !!d.query("SELECT 1 FROM instances WHERE release_hash = ? AND sector_id = ?").get(scope.hash, sectorId)
    : false;
  if (!ok) throw new Refusal(404, `sector ${sectorId} has no such ${scope.kind}`);
}


export function createTrading(deps: {
  db: () => Database | null;
  sandboxes: Pick<Sandboxes, "call" | "ask" | "instrument" | "statementOf" | "gateOf" | "stopFor" | "stopRelease">;
  log: (event: string, detail?: Record<string, unknown>) => void;
  callTimeoutMs?: number;
  sweepMs?: number;
  drainMs: number;
  /** Prices, from your price source. */
  valuation: Valuation;
  /** Thresholds run through the composer threshold (build plan 6.10a, decision 30). */
  evaluate: EvaluateThreshold;
  dataDir: string;
}) {
  const callTimeout = deps.callTimeoutMs ?? 10_000;
  const inFlight = new Set<Promise<unknown>>();
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  let sweeping: Promise<void> | null = null;
  let closed = false;
  /**
   * Closes waiting on cancels or a freeze, as independent intents per mission: a manual close
   * (deduped by coin) and a standing order (deduped by its kill) never merge or overwrite each
   * other, so lifting a kill can't drop a manual close and a narrower close can't narrow a broader
   * one. An intent is dropped once its kill has lifted or every lane it covers has settled flat.
   */
  type PendingIntent = { orbs: Set<number>; coin?: AssetList; killId?: string };
  const pendingClosing = new Map<number, PendingIntent[]>();
  function registerPending(missionId: number, intent: PendingIntent) {
    let list = pendingClosing.get(missionId);
    if (!list) pendingClosing.set(missionId, (list = []));
    const same = intent.killId !== undefined
      ? (i: PendingIntent) => i.killId === intent.killId
      : (i: PendingIntent) => i.killId === undefined && (i.coin === undefined ? intent.coin === undefined : intent.coin !== undefined && sameAssets(i.coin, intent.coin));
    const existing = list.find(same);
    if (existing) { for (const orbId of intent.orbs) existing.orbs.add(orbId); return; }
    list.push(intent);
  }
  /** A lane is settled once the books on it are flat: a fresh entry on it is never sold by this intent. */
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
  /** An intent whose kill has lifted is gone, and so is one whose every lane has settled flat. */
  function pruneIntents(missionId: number) {
    const list = pendingClosing.get(missionId);
    if (!list) return;
    const d = db();
    const m = getMission(d, missionId);
    const standing = m ? standingKills(d, m.sector_id) : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const intent = list[i]!;
      if (intent.killId !== undefined && !standing.some((k) => k.id === intent.killId)) { list.splice(i, 1); continue; }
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

  function scopeFor(a: Pick<Action, "thread_id" | "orb_id" | "sector_id">): Scope {
    const t = db().query("SELECT release_hash, thread FROM instances WHERE id = ?").get(a.thread_id) as { release_hash: string; thread: string };
    return { kind: "instance", instance_id: a.thread_id, release_hash: t.release_hash, thread: t.thread, orb_id: a.orb_id, sector_id: a.sector_id };
  }

  const track = <T,>(work: Promise<T>): Promise<T> => {
    inFlight.add(work);
    return work.finally(() => inFlight.delete(work));
  };

  // ── what a thread said ─────────────────────────────────────────────────────
  function notApplied(d: Database, a: Action, reason: string, said: unknown) {
    // A closed mission takes no entry (journal law), so a late fill for one goes on the sector, with its action id,
    // in the same commit as whatever kill it raises (door rule 23).
    const closed = a.mission_id !== null && getMission(d, a.mission_id)?.state === "closed";
    append(d, { sector_id: a.sector_id, mission_id: closed ? null : a.mission_id, type: "fill.not_applied", by: DOOR, cause: a.id, content: { action_id: a.id, reason, said } });
  }

  /** A fill no ask made. One mission on the coin takes it and settles; several are named, never guessed. */
  function unsolicited(d: Database, orbId: number, raw: unknown): boolean {
    const parsed = Report.safeParse(raw);
    if (!parsed.success) return false;
    const r = parsed.data;
    if (!r.filled || BigInt(r.filled.amount) <= 0n || !r.price) return false;
    const orb = row(z.object({ sector_id: z.number() }), d.query("SELECT sector_id FROM orbs WHERE id = ?").get(orbId));
    if (!orb) return false;
    const asset = r.filled.asset;
    const missions = rows(MissionRow, d.query("SELECT DISTINCT m.* FROM missions m JOIN actions a ON a.mission_id = m.id WHERE a.orb_id = ? AND m.state != 'closed'").all(orbId));
    const candidates = missions.filter((m) => positionOf(d, m.id, asset, orbId) > 0n || tradesOf(d, m.id).some((entry) => entry.orb_id === orbId && baseOf(tradeOf(entry).mode.moves(tradeOf(entry).ticket)).asset === asset));
    if (candidates.length === 1) {
      const m = candidates[0]!;
      const orbTrades = tradesOf(d, m.id).filter((entry) => entry.orb_id === orbId);
      const trade = orbTrades.find((entry) => baseOf(tradeOf(entry).mode.moves(tradeOf(entry).ticket)).asset === asset) ?? orbTrades[0];
      if (!trade) return false;
      const t = tradeOf(trade);
      d.transaction(() => {
        const seq = append(d, { sector_id: orb.sector_id, mission_id: m.id, type: "fill", by: DOOR, cause: r.action_id, at: r.at, content: { action_id: r.action_id, mission_id: m.id, assets: t.ticket.assets, trade: trade.trade!, qty: r.filled!, price: r.price!, ...(r.fee ? { fee: r.fee } : {}), ...(r.pnl ? { pnl: r.pnl } : {}), ...(r.moved ? { moved: r.moved } : {}), simulated: r.simulated === true, ...(r.basis ? { basis: r.basis } : {}), ...(r.gap ? { gap: true } : {}) } });
        post(d, { sectorId: orb.sector_id, orbId, seq, entry: `unsolicited:${r.action_id}:${seq}`, legs: fillLegs({ missionId: m.id, opens: t.mode.matches(t.ticket, { side: r.side }) === null, qty: r.filled!, fee: r.fee, moved: r.moved }) });
        settleMission(d, m.id, HOST);
      }).immediate();
      return true;
    }
    if (candidates.length > 1) {
      const names = candidates.map((m) => String(m.id)).join(", ");
      d.transaction(() => append(d, { sector_id: orb.sector_id, mission_id: null, type: "fill.not_applied", by: DOOR, cause: r.action_id, content: { action_id: r.action_id, reason: `no ask for this fill; missions ${names} hold ${asset}; not assigned to any of them`, said: raw } })).immediate();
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
    // A cancel asked for nothing, so any fill on it is outside what was asked.
    // A spend-sized fill is bounded by what it spent, not by a base amount it never named (law B (3)).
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
      // Money in different whole-units than the order's spend can't be added to it, and the fee is only taken out of what the venue's own moved legs say: a price is not a fee-inclusive amount (law B (2)).
      if (r.fee && r.fee.asset === quote && r.fee.decimals !== size.spend.decimals) return mismatch(a, `the fee is in ${r.fee.decimals} decimals, and the order was in ${size.spend.decimals}`, raw);
      if (r.moved !== undefined) {
        const bad = r.moved.find((m) => m.asset === quote && m.decimals !== size.spend.decimals);
        if (bad) return mismatch(a, `the fill spends in ${bad.decimals} decimals, and the order was in ${size.spend.decimals}`, raw);
        const reportSpent = r.moved.filter((m) => m.asset === quote).reduce((n, m) => n - BigInt(m.amount), 0n) - fee;
        if (reportSpent < 0n) return mismatch(a, `the fill spends ${reportSpent} of ${quote}, and the order was ${size.spend.amount}`, raw);
        // Partials add: what's already on the record plus this report must stay inside the spend. A replay of an already-recorded report is not a new fill, so it is not added twice.
        if (total > filledOf(d, a.id) && quoteSpentOf(d, a.id) + reportSpent > BigInt(size.spend.amount)) return mismatch(a, `the fill spends ${quoteSpentOf(d, a.id) + reportSpent} of ${quote}, and the order was ${size.spend.amount}`, raw);
      } else if (total > 0n && r.price) {
        const quoteSpent = quoteOfPrice({ ...base, amount: String(total) }, r.price, size.spend.decimals);
        if (quoteSpent > BigInt(size.spend.amount)) return mismatch(a, `the fill spends ${quoteSpent} of ${quote}, and the order was ${size.spend.amount}`, raw);
      }
    } else if (total < 0n || total > BigInt(asked.amount)) {
      return mismatch(a, `the fill of ${total} is outside what was asked`, raw);
    }
    if (total > 0n && !r.price) return mismatch(a, "a fill with no price isn't a fill", raw);
    // Fills are only ever added, so a report of less than the record holds contradicts it.
    if (total < filledOf(d, a.id)) return mismatch(a, `the report says ${total} filled, and the record holds ${filledOf(d, a.id)}`, raw);

    try {
      record(d, a, r, total, raw);
    } catch (error) {
      // Nothing a thread says may throw out of here, or an action would stay in `sent`, and the
      // same report asked about at boot would stop the host from starting. A rule of our own is another matter.
      if (error instanceof BrokenRule) throw error;
      mismatch(a, `the record can't hold this report: ${(error as Error).message.slice(0, 200)}`, raw);
    }
  }

  // Build plan 8.2a: an expectation slows nothing and breaks nothing
  // (policy rule 8). Every measurement attempt runs guarded, so a broken expectation
  // cannot take the fill (or the venue's standing) down with it.
  function safeMeasure(run: () => void, what: string): void {
    try {
      run();
    } catch (error) {
      deps.log?.("expectation-measure-failed", { what, error: String((error as Error)?.message ?? error) });
    }
  }

  function record(d: Database, a: Action, r: Report, total: bigint, raw: unknown) {
    const goneBox: { value: { missionId: number; ask: string; by_us: boolean } | null } = { value: null };
    d.transaction(() => {
      const fresh = getAction(d, a.id)!;
      if (isOneOf(ACTION_FINAL, fresh.state)) {
        // Final stays final. Money may still have moved, so it's on the record and the orb stops.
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
        // The same fill in the books, in the same transaction: the position and the orb's coins.
        post(d, { sectorId: a.sector_id, orbId: a.orb_id, seq, entry: `fill:${a.id}:${seq}`, legs: fillLegs({ missionId: a.mission_id, opens: isEntry(a), qty, fee: r.fee, moved: r.moved }) });
      }
      const to =
        r.state === "filled" || r.state === "cancelled" ? "done" : r.state === "resting" ? "resting" : "failed";
      // Overview rule 13 (9.4a Q9, 9.4f): a resting stop or oco that ended cancelled/failed/not_found
      // without filling completely (never after a sibling leg executes) is reported as `gone` to the composer;
      // `by_us` is true iff the door minted a non-failed cancel for it. A partial fill before unexpected loss
      // still reports `gone` so the composer re-places sized "held" to cover what remains.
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
      if (fresh.state !== to) move(d, actionMachine, "actions", a.id, fresh.state, to, { reason: r.reason ?? (r.state === "not_found" ? "the thread says it never arrived" : null) });
      // Build plan 8.2a (composer/expectations.1,4): every order measured. Resting stamps the clock;
      // at order end (done/failed) the measurements run off the journal. Stops off a finished entry
      // are measured retroactively; already-rested stops are measured when the stop rests.
      const at = r.at ?? Date.now();
      const stamped = getAction(d, a.id)!;
      // Build plan 8.2a (composer/expectations.7,11): the measurement chain joins the runs window
      // and the daily report under the mission's deployment (or no deployment).
      const deployment_id = a.mission_id === null ? null : row(z.object({ deployment_id: z.number().nullable() }), d.query("SELECT deployment_id FROM missions WHERE id = ?").get(a.mission_id))?.deployment_id ?? null;
      if (to === "resting") {
        // The clock starts at the FIRST resting status (rule 4): a later poll re-states it and
        // must not re-measure, or polling a stop inflates drift counts across windows.
        const wasResting = stamped.resting_at !== null;
        // An entry reporting resting BEFORE any fill (paper holds a market entry while waiting) is not
        // its attached stop resting: stamp only when there is a fill, or the trade is not an entry.
        const stampedIsEntry = isEntry(stamped);
        const stampedFills = stampedIsEntry ? fillsOf(d, a.id).length : 1;
        if (!wasResting && (!stampedIsEntry || stampedFills > 0)) safeMeasure(() => d.query("UPDATE actions SET resting_at = ? WHERE id = ?").run(at, a.id), "resting_clock");
        const t = tradeOf(stamped);
        const tradeType = (t.ticket as { type?: string }).type;
        if (!wasResting && !isEntry(stamped) && (STOP_TYPES as readonly string[]).includes(tradeType ?? "")) {
          // The stop's resting time is measured against its entry's first fill.
          const entry = actionsOf(d, stamped.mission_id ?? -1).find((x) => x.trade_id === stamped.trade_id && isEntry(x));
          if (entry) safeMeasure(() => measureStopResting(d, stamped, entry, { block: stamped.ask_block ?? (row(z.object({ ask_id: z.string().nullable() }), d.query("SELECT ask_id FROM actions WHERE id = ?").get(stamped.id))?.ask_id ?? "1"), at, by: { kind: "host" }, deployment_id }), "stop_resting_seconds");
        }
        // Attached stop (composer/expectations.4): the entry itself carries a stop_loss bracket —
        // its own resting confirms it, measured against its own first fill.
        if (!wasResting && isEntry(stamped) && !!(t.ticket as { stop_loss?: unknown }).stop_loss) {
          safeMeasure(() => measureStopResting(d, stamped, stamped, { block: stamped.ask_block ?? (row(z.object({ ask_id: z.string().nullable() }), d.query("SELECT ask_id FROM actions WHERE id = ?").get(stamped.id))?.ask_id ?? "1"), at, by: { kind: "host" }, deployment_id }), "stop_attached");
        }
      } else if (to === "done" || to === "failed") {
        // Load the row as it stood this report (post-move) and take the end measurements.
        const freshNow = getAction(d, a.id)!;
        if (freshNow.mission_id !== null) {
          safeMeasure(() => measureOrderEnd(d, freshNow, { block: freshNow.ask_block ?? (row(z.object({ ask_id: z.string().nullable() }), d.query("SELECT ask_id FROM actions WHERE id = ?").get(freshNow.id))?.ask_id ?? a.id), at, by: { kind: "host" }, deployment_id }), "order_end");
          // An entry that ends with stops already resting: measure those too.
          if (isEntry(freshNow)) {
            const stopsAlreadyRested = actionsOf(d, freshNow.mission_id).filter((x) => x.trade_id === freshNow.trade_id && x.kind === "trade" && !isEntry(x) && x.resting_at !== null && (STOP_TYPES as readonly string[]).includes(((tradeOf(x).ticket as { type?: string }).type ?? "")));
            for (const stop of stopsAlreadyRested) {
              safeMeasure(() => measureStopResting(d, stop, freshNow, { block: stop.ask_block ?? (row(z.object({ ask_id: z.string().nullable() }), d.query("SELECT ask_id FROM actions WHERE id = ?").get(stop.id))?.ask_id ?? "1"), at, by: { kind: "host" }, deployment_id }), "stop_retro");
            }
          }
        }
      }
      if (a.mission_id !== null) {
        // F9 (10.1d): only a resting order's closing fill closes as `venue_order`; a direct close fill
        // attributes to its asker (`started_by`), and a 0-fill report (e.g. a cancel) attributes to what
        // moved the mission into `closing` (or `host`), never `venue_order`.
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

  // ── composer asks ──────────────────────────────────────────────────────────
  // An action a composer ask made is answered again each time its state or fill is recorded (order rule 10: fills
  // that come later are door events). `record` is the one place that happens, so it is the one place that tells.
  type AskRef = { id: string; to: string; block?: string; expect?: unknown };
  type GoneRef = { ask: string; by_us: boolean };
  const askListeners = new Set<(missionId: number, ask: AskRef) => void>();
  const goneListeners = new Set<(missionId: number, gone: GoneRef) => void>();
  /** In-flight sells-owed-after-cancel drivers, one per (mission, ask): an ask about a still-resting
   * stop re-triggers the driver through `recorded`, and without coalescing that pings back and forth
   * forever. A second caller waits on the running driver's own promise, so `recover()` never returns
   * before the owed sell it awaits is actually minted. */
  const owingInFlight = new Map<string, Promise<void>>();
  /**
   * A sell of everything, or a branch close, that met a resting stop: what to sell once the stop is gone. It is kept on
   * the cancel (`actions.ask_sell`), written with it, so a restart before the stop settles still owes it.
   */
  const SellOwed = z.union([
    z.object({ trades: z.array(z.string()) }),
    z.object({ qty: z.string().optional(), coin: AssetList.optional(), exit: Exit.optional(), orbId: z.number().optional(), held: z.boolean().optional() }),
  ]);
  type SellOwed = z.infer<typeof SellOwed>;
  function owe(d: Database, ask: AskRef | undefined, made: readonly Action[], sell: SellOwed) {
    if (ask === undefined || !made.length || made.some((a) => a.kind !== "cancel")) return;
    for (const c of made) d.query("UPDATE actions SET ask_sell = ? WHERE id = ?").run(JSON.stringify(sell), c.id);
  }
  /** The cancels that still owe their ask's sell: one per ask, with what it owes and who asked. */
  const owing = (d: Database, where: string, ...args: (string | number)[]) =>
    rows(
      z.object({ mission_id: z.number(), ask_id: z.string(), ask_to: z.string(), started_by: z.enum(BY_KINDS), ask_sell: z.string(), ask_block: z.string().nullable(), expect: z.string().nullable() }),
      d.query(`SELECT mission_id, ask_id, ask_to, started_by, ask_sell, ask_block, expect FROM actions c WHERE kind = 'cancel' AND ask_sell IS NOT NULL AND ${where}
        AND NOT EXISTS (SELECT 1 FROM actions s WHERE s.mission_id = c.mission_id AND s.ask_id = c.ask_id AND s.kind != 'cancel') GROUP BY mission_id, ask_id`).all(...args)
    );

  function recorded(d: Database, a: Action) {
    const stamped = row(z.object({ ask_id: z.string().nullable(), ask_to: z.string().nullable() }), d.query("SELECT ask_id, ask_to FROM actions WHERE id = ?").get(a.id));
    if (a.mission_id !== null && stamped?.ask_id && stamped.ask_to) {
      for (const listen of askListeners) listen(a.mission_id, { id: stamped.ask_id, to: stamped.ask_to });
    }
    // A stop a sell's cancel was waiting on has settled: the sell goes now, under its ask.
    for (const w of owing(d, "target_id = ?", a.id)) void sellAfterCancel(w.mission_id, w.ask_id).catch((error) => deps.log("sell-after-cancel-failed", { ask: w.ask_id, reason: error instanceof Error ? error.message : String(error) }));
    for (const w of owingStops(d, "c.target_id = ?", a.id)) void stopAfterCancel(w.id).catch((error) => deps.log("stop-after-cancel-failed", { cancel: w.id, reason: error instanceof Error ? error.message : String(error) }));
    if (a.kind === "cancel") for (const w of owingStops(d, "c.id = ?", a.id)) void stopAfterCancel(w.id).catch((error) => deps.log("stop-after-cancel-failed", { cancel: w.id, reason: error instanceof Error ? error.message : String(error) }));
  }

  /**
   * The sell an ask asked for, once the stops its cancels target are gone: asked about first, through the status path
   * (the only way to learn a resting order is gone), then minted under the same ask. One function for the first call
   * and for a stop that settles later.
   */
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
    const want = { missionId, ask: { id: askId, to: owed.ask_to, block: owed.ask_block ?? undefined, expect: owed.expect == null ? undefined : JSON.parse(owed.expect) }, by: { kind: owed.started_by }, sell: SellOwed.parse(JSON.parse(owed.ask_sell)) };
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
      made = "trades" in sell
        ? admitBranchClose(d, want.missionId, want.by, [...sell.trades])
        : sendCloses(want.missionId, want.by, fits!, sell.qty === undefined ? undefined : BigInt(sell.qty), sell.coin, placed, undefined, sell.orbId);
      stamp(d, want.ask, made);
      owe(d, want.ask, made, sell);
    }).immediate();
    // Build plan 8.2a (composer/expectations.1): the deferred sell is a composer close too —
    // it gets its own fresh venue midpoint(s) under the block/expect it carried with it.
    if (want.ask.block !== undefined && made.length) await stampClosePrices(made);
    for (const action of made) await track(send(action.id));
    if (made.length && made.every((a) => a.kind === "cancel")) await sellAfterCancelOnce(missionId, askId);
  }

  /** A stop a move still owes after its cancel: what to place once the resting stop is gone (door rule 27). */
  const StopOwed = z.object({ trigger_price: z.string(), price: z.string().optional(), qty: z.string().optional(), trade: z.string().optional(), coin: AssetList.optional(), orbId: z.number().optional() });
  type StopOwed = z.infer<typeof StopOwed>;
  const owingStops = (d: Database, where: string, ...args: (string | number)[]) =>
    rows(
      z.object({ id: z.string(), mission_id: z.number(), target_id: z.string().nullable(), started_by: z.enum(BY_KINDS), ask_stop: z.string() }),
      d.query(`SELECT id, mission_id, target_id, started_by, ask_stop FROM actions c WHERE kind = 'cancel' AND ask_stop IS NOT NULL AND ${where}`).all(...args)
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
    // A stop that partly filled before it went: never drop the replacement stop; a numeric qty that no longer fits
    // is capped to what is left (refused by admitStop only if even that doesn't fit).
    if (!mission || mission.state !== "live" || !target) { clear(); return; }
    const targetTrade = tradeOf(target);
    const coin = baseOf(targetTrade.mode.moves(targetTrade.ticket)).asset;
    if (closableOf(d, owed.mission_id, coin, target.orb_id) <= 0n) { clear(); return; }
    const instrument = await instrumentOf(target.orb_id, target.thread_id, targetTrade.ticket.assets, undefined, { urgent: true }).catch((error) => { if (error instanceof Refused) return null; throw error; });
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
      if (stamped?.ask_id && stamped.ask_to) d.query("UPDATE actions SET ask_id = ?, ask_to = ?, ask_block = ?, expect = ? WHERE id = ?").run(stamped.ask_id, stamped.ask_to, stamped.ask_block, stamped.expect, holder.made!.id);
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


  // Build plan 8.2a: the decided price of a bridge close is the venue midpoint of THIS trade's
  // own orb (composer/expectations.1; a deployment may trade one coin on two lanes).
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
          quoted.set(key, null); // no quote: unmeasurable slippage for that lane (rule 3)
        }
      }
      const price = quoted.get(key)!;
      if (price !== null) try { d.query("UPDATE actions SET decided_price = ? WHERE id = ?").run(price, a.id); } catch { /* expectation-only: never strands a minted close */ }
    }
  }

  /** Reads an asset's recorded decimals from the books (`postings`), preferring the given orb (decision 55). */
  function decimalsFromBooks(d: Database, asset: string, orbId: number): number | null {
    try {
      const DecRow = z.object({ decimals: z.number() });
      const onOrb = row(DecRow, d.query("SELECT decimals FROM postings WHERE asset = ? AND orb_id = ? ORDER BY id DESC LIMIT 1").get(asset, orbId));
      if (onOrb) return onOrb.decimals;
      const anyOrb = row(DecRow, d.query("SELECT decimals FROM postings WHERE asset = ? ORDER BY id DESC LIMIT 1").get(asset));
      return anyOrb ? anyOrb.decimals : null;
    } catch {
      return null;
    }
  }

  // ── sending ────────────────────────────────────────────────────────────────
  // `sent` is written first, so a crash can never hide something that already left. After that,
  // only a report can say what happened: no reply is `unknown`, never `failed`.
  async function send(actionId: string, opts?: { skipNeedsYou?: boolean; overrideMinOut?: string; overrideMaxIn?: string }) {
    const d = db();
    const a = getAction(d, actionId)!;
    if (a.state !== "requested") return;
    // 12.3j/k: For chain orbs, derive the trade's network from the instrument's assets (P5),
    // compute & persist swap limits and evaluate admission-time "needs you" BEFORE `sent`.
    if (a.kind === "trade" && a.trade !== null) {
      const read = tradeOf(a);
      const tradeNetwork = networkFromAssets(read.ticket.assets) ?? resolveOrbChain(d, a.orb_id);
      const walletAcct = orbWalletAccountOf(d, a.orb_id, tradeNetwork);
      if (walletAcct && read.mode.swapAdmission && tradeNetwork.startsWith("eip155:")) {
        const moves = read.mode.moves(read.ticket);
        const entryAction = isEntry(a);
        const isBaseQtyBuy = entryAction && moves.kind !== "spend";
        const baseAsset = baseOf(moves).asset;
        const quoteAsset = typeof read.ticket.assets[1] === "string" ? read.ticket.assets[1] : baseAsset;
        const inAsset = entryAction ? quoteAsset : baseAsset;
        const outAsset = entryAction ? baseAsset : quoteAsset;
        const inMoney = moves.kind === "spend" ? moves.spend : baseOf(moves);
        let inDecimals: number | null = isBaseQtyBuy ? null : inMoney.decimals;
        const inAmount = isBaseQtyBuy
          ? 0n
          : moves.kind === "spend"
            ? BigInt(moves.spend.amount)
            : baseAmountOf(moves);
        const outAmount = isBaseQtyBuy ? baseAmountOf(moves) : undefined;
        let outDecimals: number | null = outAsset === baseAsset ? baseOf(moves).decimals : null;
        try {
          const inst = await instrumentOf(a.orb_id, a.thread_id, read.ticket.assets, read.mode.name, { urgent: !entryAction });
          if (inst.qty_asset === inAsset) inDecimals = inst.qty_decimals;
          else if (inst.quote === inAsset) inDecimals = inst.quote_decimals;
          if (inst.qty_asset === outAsset) outDecimals = inst.qty_decimals;
          else if (inst.quote === outAsset) outDecimals = inst.quote_decimals;
          else outDecimals = entryAction ? inst.qty_decimals : inst.quote_decimals;
        } catch {
          // Never guess decimals from the other leg; check the books (decision 55).
          if (inDecimals === null) inDecimals = decimalsFromBooks(d, inAsset, a.orb_id);
          if (outDecimals === null) outDecimals = decimalsFromBooks(d, outAsset, a.orb_id);
        }
        if (inDecimals === null) {
          move(d, actionMachine, "actions", a.id, "requested", "failed", {
            reason: `unknown_decimals:${inAsset} (instrument unavailable and asset not in books)`,
          });
          return;
        }
        if (outDecimals === null) {
          move(d, actionMachine, "actions", a.id, "requested", "failed", {
            reason: `unknown_decimals:${outAsset} (instrument unavailable and asset not in books)`,
          });
          return;
        }
        const sectorRow = row(z.object({ policy: z.string() }), d.query("SELECT policy FROM sectors WHERE id = ?").get(a.sector_id));
        const sectorPolicy = sectorRow ? SectorPolicy.parse(JSON.parse(sectorRow.policy)) : null;
        const autoApproveUsd = sectorPolicy?.auto_approve_usd !== undefined ? BigInt(sectorPolicy.auto_approve_usd) : null;
        const mode = madeUpMoney(d, a.orb_id) ? "paper" : "live";
        const orbChain = tradeNetwork;
        const admission = await evaluateChainAdmission({
          kind: entryAction ? "entry" : "close",
          chain: orbChain,
          account: walletAcct.address,
          recipient: walletAcct.address,
          inAsset,
          inDecimals,
          inAmount,
          outAsset,
          outDecimals,
          sizing: isBaseQtyBuy ? "base_qty" : "spend",
          outAmount,
          autoApproveUsd,
          getLiveQuote: async (asset) => {
            try {
              return await deps.valuation.quoteOf(asset, { mode, orbId: a.orb_id });
            } catch {
              return null;
            }
          },
          getLastKnownQuote: (asset, maxAgeMs, nowMs) => deps.valuation.lastKnownPriceOf(asset, { orbId: a.orb_id, maxAgeMs, now: nowMs }),
        });
        if (opts?.overrideMinOut !== undefined) {
          let maxInStr: string;
          if (isBaseQtyBuy) {
            const rawMaxIn = opts.overrideMaxIn?.trim();
            if (!rawMaxIn || !/^\d+$/.test(rawMaxIn) || BigInt(rawMaxIn) === 0n) {
              throw new Refusal(400, "max_in_required");
            }
            maxInStr = rawMaxIn;
          } else {
            maxInStr = inAmount.toString();
          }
          persistActionLimits(d, a.id, {
            chain: orbChain,
            account: walletAcct.address,
            recipient: walletAcct.address,
            in_asset: resolveChainAssetAddress(inAsset),
            max_in: maxInStr,
            out_asset: resolveChainAssetAddress(outAsset),
            min_out: opts.overrideMinOut,
            expiry: Math.floor((Date.now() + 120_000) / 1000),
            exact: isBaseQtyBuy ? "out" : "in",
          });
        } else if (admission.limits) {
          persistActionLimits(d, a.id, admission.limits);
        }
        if (admission.needsYou && !opts?.skipNeedsYou) {
          const reasonCode = admission.reason ?? "approval_required";
          const usdText = admission.usdSize !== null ? `$${(Number(admission.usdSize) / 1e8).toFixed(2)}` : "unpriced";
          const summary = `Action ${a.id} needs your approval (${reasonCode}, size: ${usdText})`;
          const outSymbol = outAsset.split(":").pop() ?? outAsset;
          const issuePayload = JSON.stringify({
            reason: reasonCode,
            out_asset: outAsset,
            out_symbol: outSymbol,
            out_decimals: outDecimals,
          });
          d.transaction(() => {
            d.query("UPDATE actions SET reason = ? WHERE id = ?").run(`needs_you:${reasonCode}`, a.id);
            openChainIssue(d, {
              sectorId: a.sector_id,
              orbId: a.orb_id,
              missionId: a.mission_id,
              key: `needs_you:${a.id}`,
              kind: "needs_you",
              summary,
              blocked: issuePayload,
            });
          }).immediate();
          return;
        }
        if (admission.blocked) {
          d.transaction(() => {
            move(d, actionMachine, "actions", a.id, "requested", "failed");
            d.query("UPDATE actions SET reason = ? WHERE id = ?").run(admission.issueReason, a.id);
            openChainIssue(d, {
              sectorId: a.sector_id,
              orbId: a.orb_id,
              missionId: a.mission_id,
              key: `unpriced_close:${a.id}`,
              kind: "unpriced_close",
              summary: admission.issueReason,
            });
          }).immediate();
          return;
        }
      }
    }
    move(d, actionMachine, "actions", a.id, "requested", "sent");
    try {
      const result = await deps.sandboxes.call(scopeFor(a), a.kind, toThread(a), callTimeout);
      apply(a.id, result);
      // A cancel only says the venue was told. Ask about the stop itself now, so a close waiting
      // on it can go, instead of waiting for the next sweep.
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
      if (!dd) return; // shutting down: the next boot asks about it
      // A thread that said why is promising nothing reached the venue. If it lied, the money moves
      // with no fill, and reconciliation puts it in suspense.
      if (error instanceof ThreadSaysNo) return apply(a.id, { action_id: a.id, state: "rejected", reason: error.message });
      dd.transaction(() => {
        if (getAction(dd, a.id)!.state === "sent") move(dd, actionMachine, "actions", a.id, "sent", "unknown");
      }).immediate();
      deps.log("action-unknown", { action: a.id, reason: error.message });
    }
  }

  /** What a list is and its rules, from the thread that trades it. Never kept: it can change. */
  async function instrumentOf(orbId: number, threadId: number, assets: AssetList, mode?: string, o: { urgent?: boolean } = {}): Promise<Instrument> {
    const d = db();
    const t = d.query("SELECT release_hash, thread AS name, sector_id FROM instances WHERE id = ?").get(threadId) as { release_hash: string; name: string; sector_id: number };
    let reply: unknown;
    try {
      // Its `instruments` tool lists everything it trades; this list is one of them, or none (build plan 6.2c).
      reply = await deps.sandboxes.instrument({ kind: "instance", instance_id: threadId, release_hash: t.release_hash, thread: t.name, orb_id: orbId, sector_id: t.sector_id }, assets, { timeoutMs: Math.max(callTimeout, INSTRUMENTS_TIMEOUT_MS), ...o });
    } catch (error) {
      if (!(error instanceof ThreadUnavailable)) throw error;
      throw new Refused("instrument", `${t.name} can't say what ${assetsText(assets)} is: ${error.message}`);
    }
    const answer = Instrument.nullable().safeParse(reply);
    if (!answer.success) throw new Refused("instrument", `${t.name} sent the rules for ${assetsText(assets)} in the wrong shape`);
    const c = byHash(d, t.release_hash)?.manifest.capabilities;
    return assetRules(answer.data, { thread: t.name, assets, kinds: c?.instruments?.kinds ?? [], modes: Object.keys(c?.trade ?? {}), ...(mode ? { mode } : {}), simulating: onPaper(d, orbId) });
  }

  /** A venue's own quote, when it declares them: only it knows if its market is open. */
  async function venueQuote(orbId: number, threadId: number, assets: AssetList, o: { urgent?: boolean } = {}): Promise<Quote | null> {
    const d = db();
    const t = d.query("SELECT release_hash, thread AS name, sector_id FROM instances WHERE id = ?").get(threadId) as { release_hash: string; name: string; sector_id: number };
    if (!byHash(d, t.release_hash)?.manifest.capabilities.market_data?.quotes) return null;
    try {
      const reply = await deps.sandboxes.ask({ kind: "instance", instance_id: threadId, release_hash: t.release_hash, thread: t.name, orb_id: orbId, sector_id: t.sector_id }, "quote", { assets }, { timeoutMs: Math.max(callTimeout, INSTRUMENTS_TIMEOUT_MS), ...o });
      const quote = Quote.safeParse(reply);
      if (!quote.success) throw new Refused("instrument", `${t.name} sent the quote for ${assetsText(assets)} in the wrong shape`);
      return quote.data;
    } catch (error) {
      if (!(error instanceof ThreadUnavailable)) throw error;
      throw new Refused("instrument", `${t.name} can't quote ${assetsText(assets)}: ${error.message}`);
    }
  }

  /**
   * Prices and the rules for each pair can't be read inside the door's transaction, so they are
   * read first. The quantities are read inside it, so two entries can't both spend the same room.
   */
  async function measureUsd(orbId: number, i: Instrument, held: MoneyWire, venue: Quote | null): Promise<UsdMeasure | undefined> {
    const d = db();
    const orb = d.query("SELECT o.id, o.sector_id, o.policy, s.mode, s.policy AS sector_policy FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?").get(orbId) as { id: number; sector_id: number; policy: string; mode: "paper" | "live"; sector_policy: string };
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
      // The whole at-risk universe on the sector and live tradespace, for the floor and the live-sector limit.
      const sectorOrbs = needSector ? (d.query("SELECT id FROM orbs WHERE sector_id = ? AND state != 'archived'").all(orb.sector_id) as { id: number }[]).map((r) => r.id) : [];
      const liveOrbIds = needLive ? (d.query("SELECT o.id FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE s.mode = 'live' AND s.state = 'active' AND o.state != 'archived'").all() as { id: number }[]).map((r) => r.id) : [];
      const universe = [...new Set([...sectorOrbs, ...liveOrbIds])];
      const committedEntries = universe.flatMap((id) => committedByMission(d, id).map((m) => ({ orbId: id, m })));
      for (const { orbId: id, m } of committedEntries) if (!rules.has(assetsKey(m.assets))) rules.set(assetsKey(m.assets), { i: await instrumentOf(id, m.thread_id, m.assets), venue: await venueQuote(id, m.thread_id, m.assets) });
      // The holdings' assets inside the floor's sector (asset:% only: coins, never a position).
      const holdingsAssets = new Set(needSector ? holdings(d, { sectorId: orb.sector_id }).map((h) => h.asset) : []);
      const assets = new Set([riskOf(i.assets, held).asset, ...open.map((m) => riskOf(m.assets, m.held).asset), ...committedEntries.map(({ m }) => riskOf(m.assets, m.held).asset), ...holdingsAssets]);
      // Build plan 8.2a (composer/expectations.1): the limits are priced through the configured
      // price source, so the decided price stamped for the entry is the midpoint of THAT quote
      // (for the risk asset) — the price the USD decision actually used (rule 1), not the venue's.
      const quotes = new Map(await Promise.all([...assets].map(async (asset) => [asset, await deps.valuation.quoteOf(asset, { mode: madeUpMoney(d, orbId) ? "paper" : "live", orbId })] as const)));
      const usdOf = (asset: string, m: Parameters<typeof valueInUsd>[0]) => valueInUsd(m, quotes.get(asset)!.quote, { at: Date.now(), maxAgeMs: 60_000, source: quotes.get(asset)!.source }).usd.amount;
      const prices = new Map([...quotes].map(([asset, q]) => [asset, { closed: q.quote.closed === true, usd: (m: Parameters<typeof valueInUsd>[0]) => usdOf(asset, m) }] as const));
      const risk = riskOf(i.assets, held);
      if (prices.get(risk.asset)!.closed) throw new Refused("instrument", `the market for ${risk.asset} is closed, so nothing new opens`);
      const rq = quotes.get(risk.asset)!.quote;
      const sumAtRisk = (orbIds: number[]) => orbIds.reduce((total, id) => total + committedByMission(d, id).reduce((n, m) => {
        if (!rules.has(assetsKey(m.assets))) throw new Refused("policy", `${assetsText(m.assets)} opened while this was being checked, so the door can't price it`);
        const r = riskOf(m.assets, m.held);
        const price = prices.get(r.asset);
        if (!price) throw new Refused("policy", `${r.asset} has no price yet`);
        return n + price.usd(r);
      }, 0n), 0n);
      return {
        trade: withBuffer(prices.get(risk.asset)!.usd(risk)),
        // The midpoint is the pair price only when the risk asset is the pair's base; a spend
        // sizes in the quote coin, so its risk-asset quote is the quote coin's OWN price (USDC/USD).
        // Leave it undefined there: prepare() falls back to the venue pair quote (quote coin/base).
        midpoint: risk.asset !== i.assets[1] && rq.bid !== null && rq.ask !== null ? (decMid(rq.bid, rq.ask) ?? undefined) : undefined,
        // Read inside the transaction. A mission opened since on a pair not read above can't be priced, so it refuses.
        committed: () => sumAtRisk([orbId]),
        // The floor measures inside the transaction, from the coins the last statement says, never a position.
        // A coin that arrived after the pricing was read can't be priced, so this entry refuses.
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

  /** A threshold on what is known before the trade, read as if this one had opened. A crash counts as violated. */
  async function checkThresholds(sectorId: number) {
    const d = db();
    const policy = d.query("SELECT policy FROM sectors WHERE id = ?").get(sectorId) as { policy: string };
    const parsed = SectorPolicy.safeParse(JSON.parse(policy.policy));
    const mode = d.query("SELECT mode, state FROM sectors WHERE id = ?").get(sectorId) as { mode: string; state: string };
    const liveActive = mode.mode === "live" && mode.state === "active";
    const sector = sectorFacts(d, sectorId);
    const tradespace = liveActive ? tradespaceFacts(d) : undefined;
    // The tradespace's own thresholds are the first layer (build plan 8.1b), over the tradespace's facts; the sector's own follow, over its own.
    if (liveActive) await refuseOverThreshold(tradespacePolicy(d).thresholds, tradespace!, (t, vars) => deps.evaluate({ kind: "threshold", code: t.code }, { vars }));
    await refuseOverThreshold(parsed.success ? (parsed.data.thresholds ?? []) : [], sector, (t, vars) => deps.evaluate({ kind: "threshold", code: t.code }, { vars }));
    return JSON.stringify(tradespace === undefined ? { sector } : { sector, tradespace });
  }

  /** Everything the door needs that can't be read inside its transaction, and the door's own question. It creates nothing. */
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
        // A venue that said wait gets no new entry. A close isn't asked: it must always be able to go.
        const gate = deps.sandboxes.gateOf({ thread: thread.name, orb_id: c.orb_id });
        if (gate) throw new Refused("kind", `${thread.name} is rate limited for another ${gate.left_ms} ms, so nothing new opens`);
      },
      // The composer's ask already read its instrument (door-bridge): an entry is read once, never twice.
      rules: () => (c.instrument ? Promise.resolve(c.instrument) : instrumentOf(c.orb_id, threadId, start.assets, start.mode)),
      venue: () => venueQuote(c.orb_id, threadId, start.assets),
      measure: (i, held, venue) => measureUsd(c.orb_id, i, held, venue),
      thresholds: () => checkThresholds((d.query("SELECT sector_id FROM orbs WHERE id = ?").get(c.orb_id) as { sector_id: number }).sector_id),
      after(_, usd) {
        checkStart(d, start, usd);
      },
    });
    // Build plan 8.2a (composer/expectations.1): the decided price is the price the USD decision
    // used — the midpoint of the configured price source's quote for the risk asset, which
    // measureUsd priced the limits with (answer.usd.midpoint). With no USD limits (measureUsd
    // skipped), the pair's venue quote midpoint is the door's price source (quote rule 10).
    // No quote at all: no decided price, so the order can't be slip-measured (rule 3).
    const v = answer.venue;
    const mid = v && v.bid !== null && v.ask !== null ? decMid(v.bid, v.ask) : null;
    const decidedPrice = answer.usd?.midpoint ?? mid;
    return { trade: { ...trade, ticket: answer.ticket, json: asJson(trade.mode, answer.ticket) }, usd: answer.usd, facts: answer.facts, instrument: answer.instrument, decidedPrice };
  }

  /** Only a simulated thread can price what it made up. An orb on a real thread uses your source, even on paper. */
  function madeUpMoney(d: Database, orbId: number) {
    const network = row(z.object({ release_hash: z.string() }), d.query("SELECT i.release_hash FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.id = ?").get(orbId));
    const manifest = network && byHash(d, network.release_hash)?.manifest;
    return !!manifest && isSimulated(manifest);
  }

  // The trade goes as its mode's JSON, keyed by the mode, the way the thread declared it.
  // What the thread is sent is the tool's input (tools/trade, tools/cancel): the door's own `trade_id` stays in its record.
  // For a chain orb's trade, include the door's stored swap limits so the thread never falls back to min_out = "0".
  const toThread = (a: Action) => {
    if (a.kind === "cancel") return { action_id: a.id, target: a.target_id };
    const limits = readActionLimits(db(), a.id);
    return limits ? { action_id: a.id, ...a.trade, limits } : { action_id: a.id, ...a.trade };
  };

  /** Asks about the same id. This is the only way out of `unknown`. A question a close, a cancel or a stop depends on
   * goes with it, past a shut gate (threads/errors.mdx, the gate: getting out never waits); any other waits. */
  async function ask(a: Action, timeoutMs = callTimeout, o: { urgent?: boolean } = {}) {
    const result = await deps.sandboxes.ask(scopeFor(a), "status", { action_id: a.id }, { timeoutMs, ...(o.urgent ? { urgent: true } : {}) });
    apply(a.id, result);
  }

  // ── closing ────────────────────────────────────────────────────────────────
  // A mission that is closing keeps trying, with growing gaps, until its fills are flat.
  function shouldRetryClose(d: Database, m: Mission): boolean {
    const closes = actionsOf(d, m.id).filter((a) => a.kind === "cancel" || (a.kind === "trade" && !isEntry(a)));
    const failures = closes.filter((a) => a.state === "failed").length;
    if (!failures) return true;
    const last = Math.max(...closes.map((a) => a.created_at));
    const wait = Math.min(100 * 2 ** failures, 300_000);
    return Date.now() - last >= wait;
  }

  /**
   * The most a close may sell on one coin: what the venue holds of it, on its lot step, when it says.
   * What is smaller than a lot can't be sold, so it is left in the account, and the trade ends without it.
   */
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
      const declared = onPaper(d, selected.orb_id) ? true : !!(network && byHash(d, network.release_hash)?.manifest.capabilities.statement?.positions);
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
    const mostRaw = stated !== null && stated < left ? stated : left;
    const isNative = resolveChainAssetAddress(coin.asset) === NATIVE_ASSET_ADDRESS;
    const coinNetwork = networkFromAsset(coin.asset) ?? networkFromAssets(assets) ?? undefined;
    const gasReserve = isNative ? orbGasReserveOf(d, selected.orb_id, coinNetwork) : 0n;
    const most = gasReserve > 0n ? applyGasReserve(mostRaw, gasReserve) : mostRaw;
    try {
      // The caller's read when it is this orb's and coin's (a composer exit, door-bridge), else an urgent one.
      const i = known && known.orbId === selected.orb_id && sameAssets(known.instrument.assets, assets) ? known.instrument : await instrumentOf(selected.orb_id, selected.thread_id, assets, undefined, { urgent: true });
      const fit = baseAmountOf(opened.mode.moves(opened.mode.fit(opened.mode.close(opened.ticket, { ...coin, amount: String(most) }), i, null, "close")));
      return { orbId: selected.orb_id, cap: fit, ...(fit === 0n && most > 0n && most === left ? { dust: most } : {}), asset: coin.asset, decimals: coin.decimals, assets, instrument: i };
    } catch (error) {
      if (error instanceof Refused) return stated !== null ? { orbId: selected.orb_id, cap: most, asset: coin.asset, decimals: coin.decimals, assets } : {};
      throw error;
    }
  }
  const coinKey = (entry: Action) => { const t = tradeOf(entry); return `${entry.orb_id}:${assetsKey(t.ticket.assets)} ${t.mode.heldAs(t.ticket)}`; };
  async function closeFits(m: Mission, known?: { orbId: number; instrument: Instrument }): Promise<Map<string, CoinFit>> {
    const d = db();
    const first = new Map<string, Action>();
    for (const entry of tradesOf(d, m.id)) { const key = coinKey(entry); if (!first.has(key)) first.set(key, entry); }
    const out = new Map<string, CoinFit>();
    for (const [key, entry] of first) { const fit = await closeFit(m, entry.id, known); if (fit.asset !== undefined) out.set(key, fit as CoinFit); }
    return out;
  }
  /**
   * A sell of `partial` names no trade, so it is split first-in, first-out over the trades on its coin, the oldest
   * first (door, Fields): each trade gives what it holds until the sell is used up. `coin` keeps it to one coin.
   */
  /**
   * A fraction of a cap, half-up, minimum 1 when the fraction is positive: the
   * sell left behind is what `leaveDust` keeps, never a zero fill. Exact on
   * the number's own decimal digits, so no float rounding on large amounts.
   */
  function fractionOf(part: number, cap: bigint): bigint {
    // A coin with nothing closable wants nothing, not the minimum of one.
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
    // A coin with nothing closable is skipped, but an all-empty close still
    // reaches the door: it is refused there, not a silent no-op.
    const totalCap = [...caps.values()].reduce<bigint>((sum, cap) => sum + (cap ?? 0n), 0n);
    const left = new Map<string, bigint>();
    // Each pair's fractional budget is sized once, inside this transaction:
    // that pair's current closable (its own trades), bounded by the venue cap.
    const budgets = new Map<string, bigint>();
    // The instruments that were fetched for sizing; the door floors each
    // minted order onto the venue's lot step with them (door rule 13).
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
      if (made.some((a) => a.kind === "cancel")) { if (out.length) journalRefusals(); return out; }
      const sold = made.reduce((n, a) => n + askedOf(a), 0n);
      const cap = caps.get(key);
      if (cap !== undefined) caps.set(key, cap - sold);
      if (wanted !== undefined) left.set(key, wanted - sold);
    }
    if (out.length) journalRefusals();
    else if (refusals.length) throw refusals[0]!.error;
    return out;
  }

  /** An exit placed as asked, with the rules of the coin it sells; a sell at market needs neither. */
  async function placedOf(m: Mission, exit: Exit | undefined, coin: AssetList | undefined, orbId?: number, held?: boolean, known?: Instrument): Promise<Placed | undefined> {
    if (!exit || exit.type === "market") return undefined;
    const first = tradesOf(db(), m.id).find((a) => (orbId === undefined || a.orb_id === orbId) && (!coin || sameAssets(tradeOf(a).ticket.assets, coin)));
    const assets = coin ?? (first ? tradeOf(first).ticket.assets : undefined);
    if (!assets || !first) throw new Refused("mission", `mission ${m.id} has no trade to close`);
    // Getting out never waits on a shut gate (threads/errors.mdx): the read is the caller's, or an urgent one.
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

  /** The actions a composer ask made (runtime rule 8). One ask can make several: a sell split over trades. */
  const actionsOfAsk = (d: Database, missionId: number, ask: string) =>
    rows(ActionRow, d.query("SELECT * FROM actions WHERE mission_id = ? AND ask_id = ? ORDER BY created_at, rowid").all(missionId, ask));
  /** Marks what an ask made, in the transaction that made it, so a resent ask finds them and makes none. */
  function stamp(d: Database, ask: { id: string; to: string; block?: string; expect?: unknown } | undefined, actions: readonly Action[]) {
    if (ask === undefined) return;
    for (const a of actions) d.query("UPDATE actions SET ask_id = ?, ask_to = ?, ask_block = COALESCE(?, ask_block), expect = COALESCE(?, expect) WHERE id = ?").run(ask.id, ask.to, ask.block ?? null, ask.expect == null ? null : JSON.stringify(ask.expect), a.id);
  }

  /** A remainder too small to sell stays in the account. The trade doesn't wait for it, and the record says so. */
  function leaveDust(d: Database, m: Mission, fit: CoinFit) {
    const moved = { amount: String(-fit.dust!), asset: fit.asset, decimals: fit.decimals };
    const seq = append(d, { sector_id: m.sector_id, mission_id: m.id, type: "position.dust", by: DOOR, cause: String(m.id), content: { mission_id: m.id, moved, why: "smaller than the venue's lot step, so it can't be sold" } });
    post(d, { sectorId: m.sector_id, orbId: fit.orbId, seq, entry: `dust:${m.id}:${seq}`, legs: [{ account: accounts.position(m.id), money: moved }, { account: accounts.trading(fit.asset), money: { ...moved, amount: String(fit.dust!) } }] });
    settleMission(d, m.id, HOST);
  }

  async function driveClosing(missionId: number, by: By = HOST, intent?: PendingIntent) {
    const d = db();
    const m = getMission(d, missionId);
    if (!m || m.state === "closed") return;
    if (!intent && m.state !== "closing") return;
    if (!shouldRetryClose(d, m)) return;
    // A lane whose stop is still being cancelled (or anything else in flight) waits: the sell
    // follows once it settles, under the intent whose scope its cancel covered.
    if (actionsOf(d, missionId).some(isInFlight)) return;
    const filter = intent?.orbs;
    const fits = await closeFits(m);
    let actions: Action[] = [];
    d.transaction(() => {
      try {
        const dust = [...fits.values()].filter((fit) => fit.dust && (filter === undefined || filter.has(fit.orbId)) && levelOf(killsOver(d, missionTarget(d, getMission(d, missionId)!, fit.orbId))) !== "freeze");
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

  /**
   * Closes what is open in a scope. Missions already closing are driven by the sweep. As a
   * standing order it waits quietly on a fenced orb, rather than journaling a refusal each sweep.
   */
  /** Closes every open mission a kill's scope covers. A standing order skips what is frozen: it waits. */
  async function exitScope(sectorId: number, scope: KillScope, by: By, standing = false, killId?: string) {
    const d = db();
    // F5 (10.1d): a flatten lifted mid-pass must not act on its stale scope.
    const killStands = () => killId === undefined || standingKills(d, sectorId).some((k) => k.id === killId);
    // The tradespace's kill binds every active live sector, never paper (build plan 8.1b).
    for (const sid of sectorsBound(d, sectorId, scope)) {
      if (!killStands()) return;
      const open = rows(MissionRow, d.query("SELECT * FROM missions WHERE sector_id = ? AND state != 'closed'").all(sid));
      await Promise.all(
        open.map(async (mission) => {
          // An exploration holds nothing, so there is nothing to sell: a covering kill ends it (D6), here for
          // one that started after the kill was raised (raiseKill ends those standing then).
          if (mission.state === "exploring") {
            // As in raiseKill: a failed close is logged and left for the next closer, and never holds up the exits.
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
          let actions: Action[] = [];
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
        })
      );
    }
  }

  /** Revoked releases leave the orbs with nothing open, and those workers stop. */
  async function leaveRevoked(d: Database) {
    const { left, ended } = finishRevoking(d);
    await Promise.all(left.map((l) => deps.sandboxes.stopFor(l.orbId)));
    await Promise.all(ended.map((hash) => deps.sandboxes.stopRelease(hash)));
  }

  // ── the sweep ──────────────────────────────────────────────────────────────
  async function sweep() {
    const d = deps.db();
    if (!d) return;
    const asks = rows(ActionRow, d.query(`SELECT * FROM actions WHERE state IN ${sqlList(ACTION_ASKED_ABOUT)}`).all());
    for (const a of asks) {
      try {
        await ask(a);
      } catch (error) {
        // One action's trouble is that action's: the rest of the sweep still runs.
        if (!(error instanceof ThreadUnavailable)) deps.log("sweep-ask-failed", { action: a.id, reason: (error as Error).message });
      }
      if (!deps.db()) return;
    }
    if (!deps.db()) return;
    // Intents whose kill lifted or whose every lane settled are gone; the rest keep closing.
    for (const missionId of [...pendingClosing.keys()]) {
      pruneIntents(missionId);
      for (const intent of [...(pendingClosing.get(missionId) ?? [])]) await driveClosing(missionId, HOST, intent);
      if (!deps.db()) return;
    }
    const closing = d.query("SELECT id FROM missions WHERE state = 'closing'").all() as { id: number }[];
    for (const { id } of closing) if (!pendingClosing.has(id)) await driveClosing(id);
    const sectors = d.query("SELECT id FROM sectors").all() as { id: number }[];
    // Standing orders: whatever a flatten covers keeps closing until it is lifted.
    for (const s of sectors) {
      for (const k of standingKills(d, s.id)) {
        // An aborted mission's flatten has done its work once the mission has closed.
        if (k.reason === "mission_aborted" && k.scope.kind === "mission" && (d.query("SELECT state FROM missions WHERE id = ?").get(k.scope.id) as { state: string } | null)?.state === "closed") {
          liftKill(d, s.id, k.id, "the aborted mission has closed", HOST, "conditionMet");
          continue;
        }
        if (k.level === "flatten") await exitScope(s.id, k.scope, HOST, true, k.id);
      }
    }
    if (!deps.db()) return;
    await leaveRevoked(d);
    if (!deps.db()) return;
    // A freeze from boot lifts once the thread has answered for everything.
    for (const s of sectors) {
      for (const k of standingKills(d, s.id)) {
        if (k.reason !== "unresolved_at_boot" || k.scope.kind !== "orb") continue;
        const unresolved = d.query(`SELECT 1 FROM actions WHERE orb_id = ? AND state IN ${sqlList(ACTION_UNANSWERED)} LIMIT 1`).get(k.scope.id);
        if (!unresolved) d.transaction(() => liftKill(d, s.id, k.id, "its actions are resolved", HOST, "conditionMet")).immediate();
      }
    }
    // Build plan 8.2a (composer/expectations.6,11): timeouts and the daily report, from this sweep.
    const now = Date.now();
    d.transaction(() => {
      // Build plan 8.2a: expectation sweeps (policy rule 8: they never break the door).
      try {
        sweepTimeouts(d, now);
      } catch (error) {
        deps.log?.("expectation-sweep-failed", { what: "sweepTimeouts", error: String((error as Error)?.message ?? error) });
      }
      try {
        sweepDailyReports(d, now);
      } catch (error) {
        deps.log?.("expectation-sweep-failed", { what: "sweepDailyReports", error: String((error as Error)?.message ?? error) });
      }
    }).immediate();
  }

  return {
    /** A revoke with nothing open ends now, not at the next sweep. */
    leaveRevoked: () => leaveRevoked(db()),

    /** Boot recovery. The door isn't open yet, so nothing races this. */
    async recover(beforeCloseExplorations?: () => void) {
      const d = db();
      d.transaction(() => {
        // No worker survives a restart, so no thread is unanswering now. A kill about one that is
        // gone could never lift, and it isn't yours to lift.
        for (const { id } of d.query("SELECT id FROM sectors").all() as { id: number }[]) {
          for (const k of standingKills(d, id)) {
            if (k.reason === "unanswering" || k.reason === "login_refused") liftKill(d, id, k.id, "its worker is gone: the host restarted", HOST, "conditionMet");
          }
        }
        for (const a of d.query("SELECT * FROM actions WHERE state = 'requested'").all() as Action[]) {
          // Actions waiting for human approval (`needs_you:*`) stay `requested` across restarts.
          if (a.reason?.startsWith("needs_you:")) continue;
          // `sent` is written before sending, so this one never left.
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
          // Whatever went wrong, it stops this orb, never the boot.
          const reason = (error as Error).message;
          if (!(error instanceof ThreadUnavailable)) deps.log("recover-ask-failed", { action: a.id, reason });
          if (getAction(d, a.id)!.state !== "unknown") continue;
          // One dead thread stops its own orb, not everyone else's.
          fenced.add(a.orb_id);
          d.transaction(() => raiseKill(d, a.sector_id, { reason: "unresolved_at_boot", scope: { kind: "orb", id: a.orb_id }, why: `its thread can't answer: ${reason}` }, HOST)).immediate();
          deps.log("orb-fenced", { orb: a.orb_id, reason });
        }
      }
      // A sell an ask still owes after its stop's cancel: the boot asks above may have settled the stop, so it goes now.
      for (const w of owing(d, "1 = 1")) await sellAfterCancel(w.mission_id, w.ask_id).catch((error) => deps.log("sell-after-cancel-failed", { ask: w.ask_id, reason: error instanceof Error ? error.message : String(error) }));
      for (const w of owingStops(d, "1 = 1")) await stopAfterCancel(w.id).catch((error) => deps.log("stop-after-cancel-failed", { cancel: w.id, reason: error instanceof Error ? error.message : String(error) }));
      // F12: fail open scout asks and strip quiet explorations from composer saves BEFORE closing them.
      beforeCloseExplorations?.();
      // D5 (context/reports/6.7c.md:57): close explorations with nothing in flight after the boot asks.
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

    /** From here nothing new opens. Closes, stops and asks still go: they only take risk off. */
    closeDoor() {
      closed = true;
    },

    /** Stops the sweep and lets what's in flight finish. What doesn't is asked about next boot. */
    async stop() {
      closed = true;
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = null;
      const work = [...inFlight, ...(sweeping ? [sweeping] : [])];
      await Promise.race([Promise.allSettled(work), Bun.sleep(deps.drainMs)]);
    },

    // ── commands ──────────────────────────────────────────────────────────────
    sweepOnce: () => sweep(),

    /** The pre-check: the door's whole question, creating nothing, so a doomed signal costs no model. */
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
        const facts = () => { const s = d.query("SELECT mode, state FROM sectors WHERE id = ?").get(sectorRow.sector_id) as { mode: string; state: string }; const sector = sectorFacts(d, sectorRow.sector_id); return JSON.stringify(s.mode === "live" && s.state === "active" ? { sector, tradespace: tradespaceFacts(d) } : { sector }); };
        ready = await prepare(c);
        // A fact that moved while it was being read means reading again, not trading on a stale answer.
        for (let tries = 0; ; tries++) {
          if (facts() === ready.facts || tries === 2) break;
          ready = await prepare(c);
        }
        d.transaction(() => {
          // The repeat is read again inside the transaction that inserts, so the same command twice at once makes one
          // mission, and the second answers as not created (build plan 6.8c, fault 5).
          const again = seenOf();
          if (again) {
            missionId = again.id;
            repeat = true;
            return;
          }
          if (facts() !== ready.facts) throw new Refused("policy", "the sector changed while its thresholds were being checked");
          const orb = checkStart(d, { orb_id: c.orb_id, assets, mode: asked.mode.name }, ready.usd);
          const closedTo = c.deployment_id === undefined ? null : requireEntriesOpen(d, c.deployment_id);
          if (closedTo) throw new Refused("scope", closedTo);
          const row = d
            .query(
              `INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at)
               VALUES (?, ?, ?, ?, 'exploring', ?, ?, ?) RETURNING id`
            )
            .get(orb.sector_id, c.deployment_id ?? null, c.version_id ?? null, by.kind, c.command_id, hash, Date.now()) as { id: number };
          missionId = row.id;
          append(d, { sector_id: orb.sector_id, mission_id: row.id, type: "mission.started", by, cause: c.command_id, content: { deployment_id: c.deployment_id ?? 0, version: String(c.version_id ?? "0"), lane: {} } });
        }).immediate();
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        d.transaction(() => append(d, { sector_id: sectorRow.sector_id, mission_id: null, type: "blocked", by: DOOR, cause: c.command_id, content: { orb_id: c.orb_id, assets, reason: error.message } })).immediate();
        throw new Refusal(409, error.message);
      }
      if (repeat) return { mission: getMission(d, missionId)!, created: false };

      // The door checks everything again. If it says no now, the mission ends with no fills.
      let entry: Action | null = null;
      d.transaction(() => {
        try {
          entry = admitEntry(d, missionId, c.orb_id, ready.trade, by, ready.usd);
          // Build plan 8.2a (composer/expectations.1): the decided price rides on the action.
          if (ready.decidedPrice !== null) try { d.query("UPDATE actions SET decided_price = ? WHERE id = ?").run(ready.decidedPrice, entry.id); } catch { /* expectation-only: never blocks the send */ }
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          journalRefusal(d, sectorRow.sector_id, missionId, ready.trade.ticket.side ?? "", error);
          settleMission(d, missionId, by);
        }
      }).immediate();
      if (entry) await track(send((entry as Action).id));
      return { mission: getMission(d, missionId)!, created: true };
    },

    /**
     * The rules of a list on the orb's trade thread, with the decimals it counts in (instruments rule 6). Where the
     * orb's books already hold its coin or its quote at other decimals, the order is refused here, naming both, so
     * no fill is ever posted in two scales.
     */
    /** `urgent` for an exit or a stop, which never waits on a shut gate (threads/errors.mdx); an entry's read does. */
    async instrumentFor(orbId: number, assets: AssetList, mode?: string, o: { urgent?: boolean } = {}): Promise<Instrument> {
      const d = db();
      const i = await instrumentOf(orbId, threadFor(d, orbId, "trade").id, assets, mode, o);
      for (const [asset, decimals] of [[i.qty_asset, i.qty_decimals], [i.quote, i.quote_decimals]] as const) {
        const held = rows(z.object({ decimals: z.number() }), d.query("SELECT DISTINCT decimals FROM postings WHERE orb_id = ? AND asset = ?").all(orbId, asset));
        const other = held.find((h) => h.decimals !== decimals);
        if (other) throw new Refused("instrument", `${i.display} counts ${asset} in ${decimals} decimals, and the books hold it in ${other.decimals}`);
      }
      return i;
    },

    /** The actions a composer ask made, in the order made: empty until it is sent (runtime rule 8). */
    actionsOfAsk: (missionId: number, ask: string) => actionsOfAsk(db(), missionId, ask),

    /** Told each time an action a composer ask made is recorded: a new state or a fill (order rule 10). */
    onAsk(listen: (missionId: number, ask: AskRef) => void) {
      askListeners.add(listen);
      return () => void askListeners.delete(listen);
    },

    /** Told when a resting stop ends cancelled or failed with nothing filled (overview rule 13, 9.4a Q9). */
    onGone(listen: (missionId: number, gone: GoneRef) => void) {
      goneListeners.add(listen);
      return () => void goneListeners.delete(listen);
    },

    /**
     * Admits and sends a new entry trade into an existing `exploring` or `live` mission (6.8a Q1 / 6.8b). With `ask`,
     * an ask already sent makes nothing new: its actions are returned.
     */
    async enter(missionId: number, orbId: number, rawTrade: unknown, by: By = USER, ask?: AskRef, instrument?: Instrument) {
      const d = db();
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      if (ask !== undefined && actionsOfAsk(d, missionId, ask.id).length) return actionsOfAsk(d, missionId, ask.id);
      // An ask the door already refused is answered from its record, never journaled or admitted again (runtime rule 8).
      const before = ask === undefined ? null : refusalOfAsk(d, missionId, ask.id);
      if (before) throw before;
      // The door's question refuses before the transaction too: that refusal is on the record as well.
      let ready: Prepared;
      try {
        ready = await prepare({ orb_id: orbId, trade: rawTrade, instrument });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        let side = "";
        try { side = tradeAsked(rawTrade).ticket.side ?? ""; } catch { /* a trade the door can't read has no side */ }
        d.transaction(() => { if (ask === undefined || !refusalOfAsk(d, missionId, ask.id)) journalRefusal(d, m.sector_id, missionId, side, error, ask?.id); }).immediate();
        throw error;
      }
      let made: Action[] = [];
      // A refusal is journaled and committed, then thrown: a throw inside the transaction would roll its
      // own record back (concepts/policy; build plan 10.1d R3-2). Its cause is the ask that made it, when there is one.
      let refusal: Refused | null = null;
      d.transaction(() => {
        if (ask !== undefined && actionsOfAsk(d, missionId, ask.id).length) return;
        if (ask !== undefined && (refusal = refusalOfAsk(d, missionId, ask.id))) return;
        try {
          made = [admitEntry(d, missionId, orbId, ready.trade, by, ready.usd)];
          // Build plan 8.2a (composer/expectations.1): the decided price rides on the action.
          if (ready.decidedPrice !== null) try { d.query("UPDATE actions SET decided_price = ? WHERE id = ?").run(ready.decidedPrice, made[0]!.id); } catch { /* expectation-only: never blocks the send */ }
          stamp(d, ask, made);
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          journalRefusal(d, m.sector_id, missionId, ready.trade.ticket.side ?? "", error, ask?.id);
          refusal = error;
        }
      }).immediate();
      if (refusal) throw refusal;
      for (const action of made) await track(send(action.id));
      return ask !== undefined ? actionsOfAsk(d, missionId, ask.id) : made.map((a) => getAction(d, a.id)!);
    },

    /**
     * Admits and sends one close per trade id for a branch close (`admitBranchClose`, 6.8a/6.8b). A resting stop in the
     * way is cancelled first, and the sells follow under the same ask once it is gone (`sellAfterCancel`).
     */
    async closeBranch(missionId: number, tradeIds: readonly string[], by: By = USER, ask?: AskRef) {
      const d = db();
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      if (ask !== undefined && actionsOfAsk(d, missionId, ask.id).length) {
        await sellAfterCancel(missionId, ask.id);
        return actionsOfAsk(d, missionId, ask.id);
      }
      let actions: Action[] = [];
      d.transaction(() => {
        if (ask !== undefined && actionsOfAsk(d, missionId, ask.id).length) return;
        actions = admitBranchClose(d, missionId, by, [...tradeIds]);
        stamp(d, ask, actions);
        owe(d, ask, actions, { trades: [...tradeIds] });
      }).immediate();
      for (const action of actions) await track(send(action.id));
      if (ask !== undefined) await sellAfterCancel(missionId, ask.id);
      return ask !== undefined ? actionsOfAsk(d, missionId, ask.id) : actions.map((a) => getAction(d, a.id)!);
    },

    /**
     * A sell that names no trade: first-in, first-out over the mission's trades, on `o.coin` when given. A resting
     * stop in the way is cancelled first; the sell follows under the same ask once it is gone (`sellAfterCancel`), so
     * the ask is answered by the sell and never by the cancel.
     */
    async close(missionId: number, qty?: string, by: By = USER, o: { ask?: AskRef; coin?: AssetList; exit?: Exit; orbId?: number; part?: number; held?: boolean; instrument?: Instrument } = {}) {
      const d = db();
      // Amount shapes are exclusive: the bridge/scout sell an absolute qty,
      // the route sells a fraction. Both at once is a caller bug, refused here.
      if (qty !== undefined && o.part !== undefined) throw new Refused("mission", "a close takes a qty or a part, not both");
      if (o.part !== undefined && !(o.part > 0 && o.part <= 1)) throw new Refused("mission", "part runs from 0 to 1");
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      const ask = o.ask;
      if (ask !== undefined && actionsOfAsk(d, missionId, ask.id).length) {
        await sellAfterCancel(missionId, ask.id);
        return getMission(d, missionId)!;
      }
      let actions: Action[] = [];
      const known = o.instrument && o.orbId !== undefined ? { orbId: o.orbId, instrument: o.instrument } : undefined;
      const fits = await closeFits(m, known);
      const placed = await placedOf(m, o.exit, o.coin, o.orbId, o.held, o.instrument);
      const partial = qty === undefined ? undefined : BigInt(qty);
      // `part` (screens rule 7): a fraction of what the mission holds, applied
      // per coin inside the door. 1 stays the whole-close path (no partial).
      const part = o.part;
      const fraction = part !== undefined && part < 1 ? part : undefined;
      // Build plan 8.2a (composer/expectations.1): a composer-bridge close gets FRESH venue
      // midpoints, one per produced trade, from that trade's own orb (a deployment may trade one
      // coin on two lanes — an opener picked without the orb constraint prices the wrong lane);
      // internal closes get no price, so they're never slip-measured (rule 3).
      d.transaction(() => {
        if (ask !== undefined && actionsOfAsk(d, missionId, ask.id).length) return;
        actions = sendCloses(missionId, by, fits, fraction !== undefined ? undefined : partial, o.coin, placed, fraction, o.orbId);
        stamp(d, ask, actions);
        owe(d, ask, actions, { ...(qty !== undefined ? { qty } : {}), ...(o.coin ? { coin: o.coin } : {}), ...(o.exit ? { exit: o.exit } : {}), ...(o.orbId !== undefined ? { orbId: o.orbId } : {}), ...(o.held ? { held: true } : {}) });
      }).immediate();
      if (o.ask?.block !== undefined && actions.length) await stampClosePrices(actions);
      // A whole close (the compose bridge and exits) registers its scope as a settle
      // wake-up; a fractional close leaves the rest live, so it must not (main's part).
      const intent: PendingIntent | undefined = qty === undefined && o.ask === undefined && o.part === undefined ? { orbs: new Set(o.orbId !== undefined ? [o.orbId] : orbsOf(d, missionId)), coin: o.coin } : undefined;
      if (intent) registerPending(missionId, intent);
      for (const action of actions) await track(send(action.id));
      if (ask !== undefined) await sellAfterCancel(missionId, ask.id);
      if (!actions.length) await driveClosing(missionId, by, intent);
      await driveClosing(missionId, by, intent);
      return getMission(d, missionId)!;
    },


    /** A stop resting at the venue: `o.qty` of `o.trade`, or as much as the door works out (`admitStop`). */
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
      // A stop never waits on a shut gate (threads/errors.mdx): the read is the caller's, or an urgent one.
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
      // Prices are read before the transaction (door rule 7): read the venue's quote when a resting stop exists.
      const coinAsset = first ? baseOf(tradeOf(first).mode.moves(tradeOf(first).ticket)).asset : undefined;
      const preResting = activeStop(d, m, coinAsset, o.orbId);
      const moveQuote = preResting ? await venueQuote(preResting.orb_id, preResting.thread_id, tradeOf(preResting).ticket.assets, { urgent: true }) : null;
      // A stop (first arm, move, or second stop) on the wrong side of the price now would fire at once: refused, by name (stop-loss "Refused when").
      // Reuses `moveQuote` when a resting stop already read it; a venue with no quotes leaves it to the venue.
      if (first) {
        const side = exitSideOf(tradeOf(first).ticket.side);
        const q = moveQuote ?? await venueQuote(first.orb_id, first.thread_id, assets, { urgent: true }).catch((error) => { if (error instanceof Refused) return null; throw error; });
        const price = q ? priceNowFor(side, q) : null;
        const why = price ? firesAtOnce("stop", side, triggerPrice, price) : null;
        if (why) throw new Refused("policy", why);
      }
      let action: Action | null = null;
      let didMove = false;
      d.transaction(() => {
        if (o.ask !== undefined && actionsOfAsk(d, missionId, o.ask.id).length) return;
        // Re-read activeStop inside the transaction so a stop that settled during `await venueQuote` is never treated as resting.
        const freshM = getMission(d, missionId);
        const resting = freshM ? activeStop(d, freshM, coinAsset, o.orbId) : undefined;
        const isMove = !!resting && isInFlight(resting) && (o.replace === true || o.qty === undefined || o.qty === "held" || o.qty > closableOf(d, m.id, coinAsset, resting.orb_id));
        if (isMove) {
          const moveInfo = {
            restingTrigger: stopTriggerOf(tradeOf(resting!).ticket) ?? "",
            currentPrice: moveQuote ? (moveQuote.bid ?? moveQuote.ask) : null,
            // What the resting stop still locks: its unfilled rest, as closable counts it (positions.ts closableOf).
            restingQty: askedOf(resting!) - filledOf(d, resting!.id),
          };
          action = admitStopMove(d, missionId, triggerPrice, by, resting!, moveInfo, instrument, o.qty, o.trade, o.price, o.coin, o.orbId);
          stamp(d, o.ask, [action]);
          const owed: StopOwed = { trigger_price: triggerPrice, ...(o.price ? { price: o.price } : {}), ...(o.qty !== undefined ? { qty: String(o.qty) } : {}), ...(o.trade ? { trade: o.trade } : {}), ...(o.coin ? { coin: o.coin } : {}), ...(o.orbId !== undefined ? { orbId: o.orbId } : {}) };
          d.query("UPDATE actions SET ask_stop = ? WHERE id = ?").run(JSON.stringify(owed), action.id);
          didMove = true;
        } else {
          action = admitStop(d, missionId, triggerPrice, by, instrument, o.qty, o.trade, o.price, o.coin, o.orbId);
          // Build plan 8.2a (composer/expectations.4): armStop's `resting_at` clock starts when the
          // stop rests; the stamp carries the block's expect into the row.
          stamp(d, o.ask, [action]);
        }
      }).immediate();
      if (action) await track(send((action as Action).id));
      if (didMove && action) await stopAfterCancel((action as Action).id).catch((error) => deps.log("stop-after-cancel-failed", { cancel: (action as Action).id, reason: error instanceof Error ? error.message : String(error) }));
      return getMission(d, missionId)!;
    },

    /** Cancels one in-flight action by id (idempotent: returns null if already settled/not in flight). */
    async cancelAction(actionId: string, by: By = USER, ask?: AskRef): Promise<Action | null> {
      const d = db();
      let cancelId: string | null = null;
      d.transaction(() => {
        const target = getAction(d, actionId);
        if (!target || !isInFlight(target)) return;
        const existing = target.mission_id !== null
          ? actionsOf(d, target.mission_id).find((a) => a.kind === "cancel" && a.target_id === target.id && a.state !== "failed")
          : undefined;
        if (existing) {
          cancelId = existing.id;
          return;
        }
        const id = `act_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        d.query(
          `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, decided_price, expect, created_at)
           VALUES (?, ?, ?, ?, ?, 'cancel', ?, NULL, 0, ?, 'requested', ?, NULL, NULL, ?)`
        ).run(id, target.sector_id, target.orb_id, target.mission_id, target.thread_id, target.id, target.trade_id, by.kind, Date.now());
        const minted = row(ActionRow, d.query("SELECT * FROM actions WHERE id = ?").get(id));
        if (minted) {
          cancelId = minted.id;
          if (ask) stamp(d, ask, [minted]);
        }
      }).immediate();
      if (cancelId !== null) {
        await track(send(cancelId));
        return getAction(d, cancelId);
      }
      return null;
    },

    /**
     * You press the kill switch. `flatten` is on the record before anything closes, so nothing
     * opens behind it and a crash only delays the closes.
     */
    async kill(sectorId: number, scope: KillScope, level: Level, why: string) {
      const d = db();
      requireInSector(d, sectorId, scope);
      const k = d.transaction(() => raiseKill(d, sectorId, { reason: "pressed", scope, level, detail: crypto.randomUUID(), why }, USER)).immediate();
      if (level === "flatten") await exitScope(sectorId, scope, USER, false, k.id);
      return k;
    },

    /** You lift one kill. Only a kill whose lifter is you; any other ends on its own. */
    lift(sectorId: number, id: string) {
      const d = db();
      d.transaction(() => liftKill(d, sectorId, id, "you lifted it", USER, "asLifter")).immediate();
      return standingKills(d, sectorId);
    },

    /** Closes what a kill raised in the caller's own transaction covers. */
    exitScope: (sectorId: number, scope: KillScope, by: By, standing?: boolean, killId?: string) => exitScope(sectorId, scope, by, standing ?? false, killId),
    /** Asks about one action, when reconciliation sees it has moved at the venue. */
    askAbout: async (actionId: string) => {
      const a = getAction(db(), actionId);
      if (a && isInFlight(a)) await ask(a);
    },

    /** You, on the record. For a thread that will never answer again. */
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

    healthChanged(s: Scope, unhealthy: boolean) {
      const d = deps.db();
      if (!d || s.kind === "public" || s.orb_id === null) return;
      const orbId = s.orb_id;
      d.transaction(() => {
        if (unhealthy) raiseKill(d, s.sector_id, { reason: "unanswering", scope: { kind: "orb", id: orbId }, detail: s.thread, why: `${s.thread} isn't answering` }, HOST);
        else liftKill(d, s.sector_id, `unanswering:orb-${orbId}:${s.thread}`, `${s.thread} is answering again`, HOST, "conditionMet");
      }).immediate();
    },

    /** A thread said its login or its venue is the trouble, or a call has since succeeded. */
    threadSaid(s: Scope, kind: Extract<ErrorKind, "unauthorized" | "venue_down">, standing: boolean) {
      const d = deps.db();
      if (!d || s.kind === "public" || s.orb_id === null) return;
      const orbId = s.orb_id;
      const reason = kind === "unauthorized" ? "login_refused" : "unanswering";
      d.transaction(() => {
        if (standing) {
          // Never raise `login_refused` on an orb that is still in `created` state (credentials not configured yet).
          if (kind === "unauthorized" && orbId > 0) {
            const orb = row(z.object({ state: z.string() }), d.query("SELECT state FROM orbs WHERE id = ?").get(orbId));
            if (orb && orb.state === "created") return;
          }
          raiseKill(d, s.sector_id, { reason, scope: { kind: "orb", id: orbId }, detail: s.thread, why: `${s.thread}: ${kind === "unauthorized" ? "its login is missing, wrong or expired" : "its venue isn't answering"}` }, HOST);
        } else {
          liftKill(d, s.sector_id, `${reason}:orb-${orbId}:${s.thread}`, `${s.thread} is answering again`, HOST, "conditionMet");
        }
      }).immediate();
    },

    /** Approve a `needs_you:*` action, skipping only the "needs you" decision and sending it. */
    async approveAction(actionId: string, opts?: { min_out?: string; max_in?: string }) {
      const d = db();
      const a = getAction(d, actionId);
      if (!a) throw new Refusal(404, `no action ${actionId}`);
      if (a.state !== "requested" || !a.reason?.startsWith("needs_you:")) {
        throw new Refusal(409, `action ${actionId} is not waiting for approval`);
      }
      let overrideMinOut: string | undefined;
      let overrideMaxIn: string | undefined;
      if (a.reason === "needs_you:unpriced_token") {
        const raw = opts?.min_out?.trim();
        if (!raw) throw new Refusal(400, "min_out_required");
        if (!/^\d+$/.test(raw)) throw new Refusal(400, "min_out must be a base-unit integer string");
        if (BigInt(raw) === 0n) throw new Refusal(400, "min_out_zero");
        overrideMinOut = raw;
        if (opts?.max_in !== undefined) {
          const rawMaxIn = opts.max_in.trim();
          if (!/^\d+$/.test(rawMaxIn) || BigInt(rawMaxIn) === 0n) {
            throw new Refusal(400, "max_in must be a positive base-unit integer string");
          }
          overrideMaxIn = rawMaxIn;
        }
      }
      d.transaction(() => {
        resolveIssueByKey(d, `needs_you:${actionId}`);
      }).immediate();
      await send(actionId, { skipNeedsYou: true, overrideMinOut, overrideMaxIn });
      return getAction(d, actionId)!;
    },

    /** Decline a `needs_you:*` action, failing it with your reason and resolving its issue. */
    declineAction(actionId: string, reason?: string) {
      const d = db();
      const a = getAction(d, actionId);
      if (!a) throw new Refusal(404, `no action ${actionId}`);
      if (a.state !== "requested" || !a.reason?.startsWith("needs_you:")) {
        throw new Refusal(409, `action ${actionId} is not waiting for approval`);
      }
      const why = reason?.trim() ? `declined: ${reason.trim()}` : "declined by user";
      d.transaction(() => {
        move(d, actionMachine, "actions", a.id, "requested", "failed", { reason: why });
        resolveIssueByKey(d, `needs_you:${actionId}`);
      }).immediate();
      return getAction(d, actionId)!;
    },

    view(m: Mission) {
      const d = db();
      const opened = openingOf(d, m.id);
      const assets = opened?.ticket.assets ?? [];
      const orbs = orbsOf(d, m.id);
      return {
        id: m.id, sector_id: m.sector_id, orbs, assets, trade: opened?.json ?? null, state: m.state, started_by: m.started_by,
        positions: [...positionsOf(d, m.id)].map(([asset, amount]) => ({ asset, position: String(amount), closable: String(closableOf(d, m.id, asset)) })),
        position: String(positionOf(d, m.id)),
        closable: String(closableOf(d, m.id)),
        pending: actionsOf(d, m.id).some(isInFlight),
        actions: actionsOf(d, m.id).map((a) => ({ id: a.id, orb_id: a.orb_id, kind: a.kind, trade_id: a.trade_id, state: a.state, trade: a.trade, started_by: a.started_by, reason: a.reason, filled: String(filledOf(d, a.id)) })),
      };
    },
  };
}
/** Safely persists serialized `ChainSwapLimits` onto `actions.limits` (owned by trading/actions). */
export function persistActionLimits(db: Database, actionId: string, limits: ChainSwapLimits): void {
  try {
    db.query("UPDATE actions SET limits = ? WHERE id = ?").run(JSON.stringify(limits), actionId);
  } catch {
    // Column may not exist in older unit-test fixtures before migration runs.
  }
}

export type Trading = ReturnType<typeof createTrading>;
export { Refused };
