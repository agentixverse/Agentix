import { parseStored } from "../threads/manifest";
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { type AssetList, assetsKey, assetsPath, assetsText, fromKey, sameAssets } from "../modes/assets";
import { asJson, baseOf, MODES } from "../modes";
import { Amounts, BrokenRule, canonicalHash, failPoint, Money, type MoneyWire, move, newActionId, row, rows, sqlList } from "@agentix/kernel";
import { ACTION_FINAL, ACTION_IN_FLIGHT, missionMachine } from "../lifecycle/machines";
import { type Sandboxes, Statement, ThreadUnavailable } from "../sandbox/sandboxes";
import { Instrument } from "../threads/market";
import { onPaper } from "../threads/paper";
import { accounts, balancesOf, fillLegs, post, type Leg } from "../trading/books";
import { recordAdopted, threadFor } from "../trading/door";
import { append, type By } from "../trading/journal";
import { liftKill, raiseKill, standingKills } from "../trading/kills";
import { Refusal } from "../tradespace/errors";
import { ActionRow, actionsOf, getMission, homeOrbOf, isEntry, type Mission, MissionRow, openingOf, positionOf, positionsOf, settleMission, tradesOf, tradeOf } from "../trading/positions";
import { setOutsideCare, statementRead } from "../tradespace/orbs";

// Reconciliation's code half (docs/reference/laws/reconciliation.mdx#the-process): the record against the
// venue's statement, in double entry. What a line explains is posted, and what nothing explains
// goes to suspense, with the orb taking no new risk until it clears. The verdict compares two
// readings, so they must be of one moment: nothing unanswered before the read, and no action
// started since. A stop still waiting at the venue is no such thing: open_orders says where it stands.

const HOST: By = { kind: "host" };
const USER: By = { kind: "user" };
// One failed read is a slow thread. Three in a row is an orb nobody can check.
const MISSES_BEFORE_UNVERIFIED = 3;
export const UNSETTLED = ACTION_IN_FLIGHT.filter((s) => s !== "resting");
// The newest journaled dispute evidence for an orb: the age-check fallback when a restart emptied
// the in-memory watermark.
export const newestOrbDisputeAsOf = (d: Database, orbId: number): number | null =>
  row(z.object({ as_of: z.number().nullable() }), d.query("SELECT MAX(json_extract(content, '$.as_of')) AS as_of FROM journal WHERE type = 'reconcile.disputed' AND json_extract(content, '$.orb_id') = ?").get(orbId))?.as_of ?? null;
export const negate = (m: MoneyWire): MoneyWire => ({ ...m, amount: String(-BigInt(m.amount)) });
/** What a platform did to you, unless you moved it yourself or between your orbs. */
const counterAccount = (kind: string) =>
  /transfer/i.test(kind)
    ? accounts.transfer
    : /deposit|withdraw/i.test(kind)
      ? accounts.external
      : accounts.platform;

const Orb = z.object({ statement_next: z.string().nullable(), outside_care: z.string().nullable() });
const orbFacts = (d: Database, orbId: number) => row(Orb, d.query("SELECT statement_next, outside_care FROM orbs WHERE id = ?").get(orbId))!;

/** What sits in suspense for an orb, coin by coin, with nothing at zero. */
export function suspenseOf(d: Database, orbId: number): MoneyWire[] {
  const legs = rows(z.object({ asset: z.string(), decimals: z.number(), amount: z.string() }), d.query("SELECT asset, decimals, amount FROM postings WHERE orb_id = ? AND account = ?").all(orbId, accounts.suspense));
  return new Amounts().addAll(legs.map((p) => Money.of(p.amount, p.asset, p.decimals))).toWire().filter((m) => BigInt(m.amount) !== 0n);
}

export function liftIfClear(d: Database, orb: { id: number; sector_id: number }, by: By) {
  if (!suspenseOf(d, orb.id).length) liftKill(d, orb.sector_id, `unexplained_money:orb-${orb.id}`, "nothing is left in suspense", by, "conditionMet");
}

// A mission holds on this orb when its ledger says so for this orb, whatever its home orb is.
const holding = (d: Database, orbId: number) => rows(MissionRow, d.query("SELECT * FROM missions WHERE state != 'closed' AND EXISTS (SELECT 1 FROM postings WHERE orb_id = ? AND account = 'position:' || missions.id)").all(orbId)).filter((m) => [...positionsOf(d, m.id, orbId).values()].some((v) => v > 0n));

function tradeOnLive(d: Database, missionId: number, asset: string, orbId?: number) {
  const onOrb = (a: { orb_id: number }) => orbId === undefined || a.orb_id === orbId;
  // `requested` proves nothing left the host: those entries opened nothing.
  const entry = tradesOf(d, missionId).find((a) => a.state !== "requested" && onOrb(a) && baseOf(tradeOf(a).mode.moves(tradeOf(a).ticket)).asset === asset);
  return entry ? tradeOf(entry) : null;
}

function tradeOn(d: Database, missionId: number, asset: string, orbId?: number) {
  // Metadata only — also reads a partially filled entry marked failed, whose trade JSON still names the
  // mode and decimals. No position or closable math may go through it.
  const onOrb = (a: { orb_id: number }) => orbId === undefined || a.orb_id === orbId;
  const entry = actionsOf(d, missionId).find((a) => isEntry(a) && onOrb(a) && baseOf(tradeOf(a).mode.moves(tradeOf(a).ticket)).asset === asset);
  return tradeOnLive(d, missionId, asset, orbId) ?? (entry ? tradeOf(entry) : null);
}


/** The asset and places a mission's position is kept in, from the trade it opened with. */
function heldIn(d: Database, missionId: number, asset?: string, orbId?: number) {
  const opened = asset === undefined
    ? orbId === undefined
      ? openingOf(d, missionId)
      : (() => { const onOrb = tradesOf(d, missionId).find((a) => a.orb_id === orbId); return onOrb ? tradeOf(onOrb) : null; })()
    : tradeOn(d, missionId, asset, orbId);
  return opened ? { ...baseOf(opened.mode.moves(opened.ticket)), amount: "0" } : null;
}

export function correctPosition(d: Database, m: z.infer<typeof MissionRow>, by_: bigint, against: string, content: object, by: By, asset: string, orbId: number) {
  // A trade that never succeeded can never raise a position: it opened nothing. Its JSON names the decimals
  // for a downward correction of fills already posted, but nothing posts a new balance from it.
  if (by_ > 0n && !tradeOnLive(d, m.id, asset, orbId)) throw new Refusal(409, `the venue holds ${asset} but every trade for it failed on this orb: we never opened it`);
  const money = { ...heldIn(d, m.id, asset, orbId)!, amount: String(by_) };
  const seq = append(d, { sector_id: m.sector_id, mission_id: m.id, type: "reconcile.position", by, cause: String(m.id), content: { mission_id: m.id, moved: money, ...content } });
  post(d, { sectorId: m.sector_id, orbId, seq, entry: `position:${m.id}:${seq}`, legs: [{ account: accounts.position(m.id), money }, { account: against, money: negate(money) }] });
  settleMission(d, m.id, by);
}

/** How a mission's position shows on a statement, in the statement's own words. */
const heldAs = (d: Database, m: Mission, asset?: string) => {
  const opened = asset === undefined ? openingOf(d, m.id)! : tradeOn(d, m.id, asset)!;
  return opened.mode.heldAs(opened.ticket);
};

/** What the venue's statement says it holds of a mission's position on one coin. */
export const stated = (d: Database, s: Statement, m: Mission, asset?: string, orbId?: number) => {
  const coin = asset ?? heldIn(d, m.id, undefined, orbId)?.asset;
  if (!coin) return 0n;
  const opened = tradeOn(d, m.id, coin, orbId);
  if (!opened) return 0n;
  const o = opened;
  const found = s.positions?.find((p) => sameAssets(p.assets, o.ticket.assets) && p.side === o.mode.heldAs(o.ticket));
  return found ? BigInt(found.qty.amount) : 0n;
};

function checkPositions(d: Database, orb: { id: number; sector_id: number }, s: Statement, explaining: readonly MoneyWire[], untouched: ReadonlySet<string> = new Set(), contradicted: boolean = false) {
  if (!s.positions) return;
  // Ties on the newest recorded dispute evidence are deferred: a conflicting snapshot at the same as_of may lift what the one before froze. A strictly newer read decides.
  const tied = new Set<number>();
  {
    const standing = standingKills(d, orb.sector_id).filter((k) => k.reason === "position_disputed" && k.scope.kind === "mission");
    for (const k of standing) {
      if (k.scope.kind !== "mission") continue;
      const mission = row(MissionRow, d.query("SELECT * FROM missions WHERE id = ?").get(k.scope.id))!;
      if (!mission) continue;
      const orbKey = Number(k.id.match(/:orb-(\d+)$/)?.[1] ?? "") || null;
      const disputedOrb = orbKey ?? homeOrbOf(d, mission.id);
      if (disputedOrb !== orb.id) continue;
      if (newestDisputeAsOf(d, mission.id, orb.id, homeOrbOf(d, mission.id) ?? orb.id) === s.as_of) tied.add(mission.id);
    }
  }
  const holders = holding(d, orb.id);
  type Holding = { mission: Mission; have: bigint };
  const perCoin = new Map<string, { coin: string; total: bigint; venue: bigint; missions: Holding[] }>();
  // A coin an unknown action touches stays out of the comparison until it is answered.
  const frozen = new Set<number>();
  for (const m of holders) {
    for (const [coin, have] of positionsOf(d, m.id, orb.id)) {
      if (have <= 0n) continue;
      if (untouched.has(coin)) {
        frozen.add(m.id);
        continue;
      }
      const opened = tradeOn(d, m.id, coin, orb.id);
      if (!opened) continue;
      const key = `${assetsKey(opened.ticket.assets)} ${opened.mode.heldAs(opened.ticket)}`;
      const group = perCoin.get(key);
      if (group) { group.total += have; group.missions.push({ mission: m, have }); }
      else perCoin.set(key, { coin, total: have, venue: 0n, missions: [{ mission: m, have }] });
    }
  }
  const ours = new Map<string, bigint>();
  const short = new Set<number>();
  const disputed = new Map<number, { have: bigint; venue: bigint; coin: string }>();
  // Explained corrections settle at the end, after every journal row that names a mission: a correction
  // may close its mission, and a journal entry for a closed mission is refused, which would roll the
  // whole statement back.
  const corrected: Array<{ mission: Mission; gone: bigint; coin: string }> = [];
  for (const [key, group] of perCoin) {
    ours.set(key, group.total);
    group.venue = stated(d, s, group.missions[0]!.mission, group.coin, orb.id);
    if (group.venue >= group.total) continue;
    const gone = group.total - group.venue;
    const asset = heldIn(d, group.missions[0]!.mission.id, group.coin, orb.id);
    const line = asset && explaining.find((x) => x.asset === asset.asset && x.amount === String(-gone));
    // One holder, and the venue said why: a liquidation, or a close on its website. The trade ends there. Not
    // when this timestamp is contradicted: neither reading of a contradicted instant may settle the books.
    if (group.missions.length === 1 && line && asset && !contradicted) {
      corrected.push({ mission: group.missions[0]!.mission, gone, coin: group.coin });
      continue;
    }
    for (const holder of group.missions) {
      short.add(holder.mission.id);
      disputed.set(holder.mission.id, { have: group.total, venue: group.venue, coin: group.coin });
    }
  }
  for (const m of holders) {
    if (frozen.has(m.id)) continue;
    if (tied.has(m.id)) continue;
    if (contradicted) continue;
    // A statement lifts only its own orb's dispute. The pre-6.9 key (no orb) stands for the home orb,
    // so it lifts only from a home-orb statement.
    // A zero-net key on this orb must also agree (stated 0) before any lift: a historical coin the venue
    // still counts disagrees — an unknown-touched key defers, matching the flat-lane loop below.
    const zeroNetGaps = [...positionsOf(d, m.id, orb.id).entries()].some(([c, n]) => n === 0n && (untouched.has(c) || stated(d, s, m, c, orb.id) !== 0n));
    if (!short.has(m.id) && !zeroNetGaps) {
      liftKill(d, orb.sector_id, `position_disputed:mission-${m.id}:orb-${orb.id}`, "the venue holds it again", HOST, "conditionMet");
      if (orb.id === homeOrbOf(d, m.id)) liftKill(d, orb.sector_id, `position_disputed:mission-${m.id}`, "the venue holds it again", HOST, "conditionMet");
    }
  }
  // A standing dispute on this orb whose holdings net to zero (flat lane) also lifts when the venue agrees:
  // holding() filters those missions out, so they never reach the loop above.
  {
    const standing = standingKills(d, orb.sector_id).filter((k) => k.reason === "position_disputed" && k.scope.kind === "mission");
    for (const k of standing) {
      const orbKey = Number(k.id.match(/:orb-(\d+)$/)?.[1] ?? "") || null;
      if (k.scope.kind !== "mission") continue;
      const mission = row(MissionRow, d.query("SELECT * FROM missions WHERE id = ?").get(k.scope.id))!;
      if (!mission) continue;
      const disputedOrb = orbKey ?? homeOrbOf(d, mission.id);
      if (disputedOrb !== orb.id) continue;
      const missionId = k.scope.id;
      if (short.has(missionId) || frozen.has(missionId) || tied.has(missionId) || contradicted) continue;
      const tracked = [...positionsOf(d, mission.id, orb.id).keys()];
      if (!tracked.length || tracked.some((c) => untouched.has(c))) continue;
      const agree = tracked.every((coin) => stated(d, s, mission, coin, orb.id) === positionOf(d, mission.id, coin, orb.id));
      if (agree) {
        liftKill(d, orb.sector_id, k.id, "the venue holds it again", HOST, "conditionMet");
      }
    }
  }

  for (const [missionId, dispute] of disputed) {
    const id = `position_disputed:mission-${missionId}:orb-${orb.id}`;
    // Every observation is on the record. Raising stays key-idempotent: the freeze is already standing.
    append(d, { sector_id: orb.sector_id, mission_id: missionId, type: "reconcile.disputed", by: HOST, cause: String(missionId), content: { mission_id: missionId, orb_id: orb.id, ours: String(dispute.have), venue: String(dispute.venue), as_of: s.as_of } });
    if (!standingKills(d, orb.sector_id).some((k) => k.id === id)) {
      raiseKill(d, orb.sector_id, { reason: "position_disputed", scope: { kind: "mission", id: missionId }, detail: `orb-${orb.id}`, why: `we hold ${dispute.have} of ${dispute.coin}, and the venue says ${dispute.venue}` }, HOST);
    }
  }
  for (const c of corrected) correctPosition(d, c.mission, -c.gone, accounts.platform, { why: "a line on the venue's statement explains it" }, HOST, c.coin, orb.id);
  // A position Agentix never opened is never adopted: no new risk, until you decide.
  const outside: string[] = JSON.parse(orbFacts(d, orb.id).outside_care ?? "[]");
  const foreign = new Set(s.positions.filter((p) => !untouched.has(p.qty.asset) && !outside.includes(assetsKey(p.assets)) && BigInt(p.qty.amount) > (ours.get(`${assetsKey(p.assets)} ${p.side}`) ?? 0n)).map((p) => assetsKey(p.assets)));
  for (const p of s.positions) {
    if (foreign.has(assetsKey(p.assets))) raiseKill(d, orb.sector_id, { reason: "foreign_position", scope: { kind: "orb", id: orb.id }, detail: assetsKey(p.assets), why: `the venue holds ${p.qty.amount} of ${assetsText(p.assets)}, and no trade here opened it` }, HOST);
  }
  for (const k of standingKills(d, orb.sector_id)) {
    const prefix = `foreign_position:orb-${orb.id}:`;
    if (k.id.startsWith(prefix) && !foreign.has(k.id.slice(prefix.length)) && !contradicted) liftKill(d, orb.sector_id, k.id, "it is gone, or outside Agentix's care", HOST, "conditionMet");
  }
}

function applyStatement(d: Database, orb: { id: number; sector_id: number }, s: Statement, untouched: ReadonlySet<string> = new Set()): readonly string[] {
  const asks: string[] = [];
  const facts = orbFacts(d, orb.id);
  const opening = facts.statement_next === null;
  const actionState = (id: string) => row(z.object({ state: z.string() }), d.query("SELECT state FROM actions WHERE id = ? AND orb_id = ?").get(id, orb.id))?.state;

  // Timing: a stop that has fired, or a line for an action not settled yet. Listed, not judged.
  const waiting = rows(z.object({ id: z.string() }), d.query("SELECT id FROM actions WHERE orb_id = ? AND state = 'resting'").all(orb.id)).map((a) => a.id);
  if (s.open_orders) asks.push(...waiting.filter((id) => !s.open_orders!.some((o) => o.client_id === id)));
  for (const line of s.lines ?? []) {
    const state = line.client_id ? actionState(line.client_id) : undefined;
    if (line.client_id && state && !ACTION_FINAL.some((f) => f === state)) asks.push(line.client_id);
  }
  // What a stuck action can touch is left out below, so it blinds nothing else. Anything else unsettled waits.
  if (asks.some((id) => actionState(id) !== "unknown")) return [...new Set(asks)];

  // The equal-as_of contradiction is detected BEFORE the statement is judged: neither balance nor
  // position settlements may proceed from either reading of a contradicted instant.
  const preEv = evidenceOf(d).get(orb.id);
  const preFp = fingerprintOf(s);
  const contradicted = (preEv?.asOf !== null && preEv?.asOf !== undefined && s.as_of === preEv.asOf && preEv.fingerprint !== null && preFp !== preEv.fingerprint) || preEv?.conflictAt === s.as_of;

  const explaining: MoneyWire[] = [];
  const baseline = row(z.object({ content: z.string() }), d.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'reconcile.baseline' AND json_extract(content, '$.orb_id') = ? ORDER BY seq LIMIT 1").get(orb.sector_id, orb.id));
  const opened = new Set<string>(baseline ? z.object({ lines: z.array(z.string()).optional() }).parse(JSON.parse(baseline.content)).lines ?? [] : []);
  if (!opening) {
    for (const line of s.lines ?? []) {
      if (contradicted) continue; // the instant is disputed: leave the line unrecorded for a newer statement
      if (line.client_id && actionState(line.client_id)) continue; // that action's fill, through the door
      if (opened.has(line.id)) continue; // the opening balance already holds it
      if (d.query("SELECT 1 FROM postings WHERE entry = ? LIMIT 1").get(`line:${orb.id}:${line.id}`)) continue; // a statement repeats its recent lines
      explaining.push(...line.moved);
      const seq = append(d, { sector_id: orb.sector_id, mission_id: null, type: "reconcile.posted", by: HOST, content: { orb_id: orb.id, line } });
      const legs: Leg[] = line.moved.flatMap((m) => [{ account: accounts.asset(m.asset), money: m }, { account: counterAccount(line.kind), money: negate(m) }]);
      post(d, { sectorId: orb.sector_id, orbId: orb.id, seq, entry: `line:${orb.id}:${line.id}`, legs });
    }
  }

  const decimals = new Map<string, number>(s.balances.map((b) => [b.asset, b.decimals]));
  const books = balancesOf(d, orb.id);
  for (const b of books.toWire()) if (!decimals.has(b.asset)) decimals.set(b.asset, b.decimals);
  const off = books.differences(new Amounts().addAll(s.balances.map(Money.from))).filter((d_) => !untouched.has(d_.asset));
  if (opening) {
    // Where the account stands when Agentix first looks. Nothing to compare it with.
    const seq = append(d, { sector_id: orb.sector_id, mission_id: null, type: "reconcile.baseline", by: HOST, content: { orb_id: orb.id, balances: s.balances, as_of: s.as_of, lines: (s.lines ?? []).map((l) => l.id) } });
    const legs: Leg[] = off.flatMap(({ asset, want, got }) => {
      const money = { amount: String(BigInt(got) - BigInt(want)), asset, decimals: decimals.get(asset)! };
      return [{ account: accounts.asset(asset), money }, { account: accounts.external, money: negate(money) }];
    });
    post(d, { sectorId: orb.sector_id, orbId: orb.id, seq, entry: `opening:${orb.id}`, legs });
  } else {
    for (const { asset, want, got } of off) {
      const money = { amount: String(BigInt(got) - BigInt(want)), asset, decimals: decimals.get(asset)! };
      if (!contradicted) {
        const seq = append(d, { sector_id: orb.sector_id, mission_id: null, type: "reconcile.unexplained", by: HOST, cause: `reconcile:${orb.id}:${asset}`, content: { orb_id: orb.id, asset, expected: String(want), reported: String(got), as_of: s.as_of } });
        post(d, { sectorId: orb.sector_id, orbId: orb.id, seq, entry: `suspense:${orb.id}:${seq}`, legs: [{ account: accounts.asset(asset), money }, { account: accounts.suspense, money: negate(money) }] });
      }
      raiseKill(d, orb.sector_id, { reason: "unexplained_money", scope: { kind: "orb", id: orb.id }, why: `${asset} is ${got}, and the record explains ${want}` }, HOST);
    }
    if (!contradicted) liftIfClear(d, orb, HOST);
  }
  checkPositions(d, orb, s, explaining, untouched, contradicted);
  // The statement for this orb is applied: record its evidence, so an in-flight acceptance can see it.
  // A fresh entry per commit: a snapshot taken before the fetch must never move with the map.
  // A conflicting statement at the recorded as_of records the conflict without overwriting the first
  // fingerprint: the venue priced the same instant two ways, and neither reading settles anything until
  // a strictly newer statement arrives.
  const ev = evidenceOf(d).get(orb.id);
  const fp = preFp;
  const tie = ev?.asOf !== null && ev?.asOf !== undefined && s.as_of === ev.asOf;
  const conflict = contradicted;
  evidenceOf(d).set(orb.id, { gen: (ev?.gen ?? 0) + 1, asOf: tie ? ev.asOf : (s.as_of > (ev?.asOf ?? -1) ? s.as_of : (ev?.asOf ?? s.as_of)), fingerprint: conflict ? ev!.fingerprint : fp, decidedAt: ev?.decidedAt ?? null, decidedFingerprint: ev?.decidedFingerprint ?? null, conflictAt: conflict ? ev!.asOf : (s.as_of > (ev?.conflictAt ?? -1) ? null : (ev?.conflictAt ?? null)) });
  statementRead(d, orb.id, s.next ?? "");
  return [...new Set(asks)];
}

// When each orb last spoke. Nothing heard since a boot counts from that boot.
const lastHeard = new WeakMap<Database, Map<number, number>>();

// Per orb, the newest statement evidence reconciliation has applied: a monotonic generation (a clock
// rollback must not let an old timestamp pass a newer application), the newest statement as_of
// seen, and the fingerprint of that statement's figures. Memory is enough: an acceptance and the
// statements racing it live in one process, so a restart discards any acceptance in flight anyway.
interface Evidence { gen: number; asOf: number | null; fingerprint: string | null; decidedAt: number | null; decidedFingerprint: string | null; conflictAt: number | null }
const appliedEvidence = new WeakMap<Database, Map<number, Evidence>>();
export const evidenceOf = (d: Database) => {
  const m = appliedEvidence.get(d) ?? new Map<number, Evidence>();
  appliedEvidence.set(d, m);
  return m;
};
// The evidence a fetched statement must not predate for an in-flight acceptance/approval to proceed.
export const evidenceAt = (d: Database, orbId: number): Evidence => evidenceOf(d).get(orbId) ?? { gen: 0, asOf: null, fingerprint: null, decidedAt: null, decidedFingerprint: null, conflictAt: null };
// An identical venue replay (Same as_of, same figures) is harmless; a conflicting equal-as_of reply
// must not settle or reverse a position decision. The market (pair) is part of the identity: the same
// quantity of ETH against a USDT quote is a different position than against USDC, and stated() matches
// on it — so the fingerprint must too, in the market's own order: sameAssets() compares ordered JSON,
// so a sorted copy would make USDC/ETH look identical to ETH/USDC while stated() reads one as empty.
// Position ROWS stay in source order for the same reason: stated() reads the first matching row, so
// reordering duplicate rows changes what the venue says and must fingerprint differently. Balances never
// determine position quantities, so they stay sorted — with exact code-unit comparison, since localeCompare
// ties Unicode-equal asset IDs at the same amount and would mint a false conflict on a balance reorder.
export const fingerprintOf = (s: Statement): string =>
  JSON.stringify([...[...(s.balances ?? []).map((m) => [m.asset, m.amount])].sort((a, b) => { const sa = JSON.stringify(a); const sb = JSON.stringify(b); return sa < sb ? -1 : sa > sb ? 1 : 0; }), ...(s.positions ?? []).map((m) => [[...m.assets], m.qty.asset, m.qty.amount, m.side])]);

// The newest statement as_of on record for this mission's disputes on this orb.
// A fetched statement older than the evidence already seen is stale.
export const newestDisputeAsOf = (d: Database, missionId: number, orbId: number, _homeOrb: number): number | null =>
  row(z.object({ as_of: z.number().nullable() }), d.query("SELECT MAX(json_extract(content, '$.as_of')) AS as_of FROM journal WHERE type = 'reconcile.disputed' AND mission_id = ? AND json_extract(content, '$.orb_id') = ?").get(missionId, orbId))?.as_of ?? null;
/** The account's own totals from the venue's newest statement (statement rule 5), per orb: shown as the venue says
 * them, never summed by Agentix (reconciliation rule 8). Only the latest is kept; the statement itself is the record. */
const venueTotals = new WeakMap<Database, Map<number, { account: NonNullable<Statement["account"]>; as_of: number }>>();
export const venueTotalsOf = (d: Database, orbId: number) => venueTotals.get(d)?.get(orbId) ?? null;
const heardMap = (d: Database) => {
  const m = lastHeard.get(d) ?? new Map<number, number>();
  lastHeard.set(d, m);
  return m;
};
export const lastMoved = (d: Database, orbId: number) =>
  row(z.object({ at: z.number().nullable() }), d.query(`SELECT MAX(at) AS at FROM (SELECT MAX(created_at) AS at FROM actions WHERE orb_id = ? UNION ALL SELECT MAX(j.visible_at) FROM journal j JOIN actions a ON a.id = j.cause WHERE j.type = 'fill' AND a.orb_id = ? UNION ALL SELECT MAX(j.visible_at) FROM journal j JOIN postings p ON p.sector_id = j.sector_id AND p.seq = j.seq AND p.orb_id = ? WHERE j.type = 'fill')`).get(orbId, orbId, orbId))?.at ?? 0;
const ErrorSaid = z.object({ error: z.object({ kind: z.string(), retry_after_ms: z.number().optional(), message: z.string().optional() }) });

/**
 * A thread broadcast its statement (docs/reference/laws/reconciliation.mdx#the-process). Anything unanswered
 * means the two readings aren't of one moment, so this one is skipped and the next one decides.
 */
export async function statementHeard(d: Database, sandboxes: Pick<Sandboxes, "statementSaid" | "instrument">, orb: { id: number; sector_id: number }, body: unknown, askAbout?: (actionId: string) => Promise<void>) {
  const said = ErrorSaid.safeParse(body);
  if (said.success) {
    sandboxes.statementSaid(orb.id, said.data.error);
    return;
  }
  const parsed = Statement.safeParse(body);
  if (!parsed.success) return; // rubbish is no statement
  const statement = parsed.data;
  // A statement the record can't hold, such as one coin in two different decimals, is no statement: decided before
  // anything here counts it as heard, so an old one can't keep a silent orb verified.
  if (!holdable(statement)) return;
  if (statement.account) {
    const m = venueTotals.get(d) ?? new Map();
    venueTotals.set(d, m);
    m.set(orb.id, { account: statement.account, as_of: statement.as_of });
  }
  // Read before our newest fill, or with something on its way, it isn't of one moment with the
  // record. The thread is alive, so this isn't silence, and the next one decides.
  const unsettled = rows(ActionRow, d.query(`SELECT * FROM actions WHERE orb_id = ? AND state IN ${sqlList(UNSETTLED)}`).all(orb.id));
  if (unsettled.some((a) => a.state !== "unknown") || statement.as_of <= lastMoved(d, orb.id)) {
    heardMap(d).set(orb.id, Date.now());
    return;
  }
  // An older statement than the newest evidence already applied must not lift or re-raise a dispute:
  // it cannot describe the record as it now stands. (Statement as_of values are venue-seconds; only
  // ordering matters here.)
  const watermark = Math.max(evidenceAt(d, orb.id).asOf ?? 0, newestOrbDisputeAsOf(d, orb.id) ?? 0);
  const evNow = evidenceAt(d, orb.id);
  const undoesUser = evNow.decidedAt === statement.as_of && evNow.decidedFingerprint !== fingerprintOf(statement);
  if (statement.as_of < watermark || undoesUser) {
    // A conflicting equal-as_of snapshot cannot reverse a decision already made at that timestamp.
    heardMap(d).set(orb.id, Date.now());
    return;
  }
  // A reply that was lost can stay unknown for as long as a venue takes to answer. It says nothing of
  // any coin but those of its own list, so the rest are still compared.
  // Captured before the first await: after it, the record may have moved and the snapshot is stale.
  const movementBefore = row(z.object({ seq: z.number().nullable() }), d.query("SELECT MAX(seq) AS seq FROM postings WHERE orb_id = ?").get(orb.id))?.seq ?? null;
  const unknownBefore = unsettled.filter((a) => a.state === "unknown").map((a) => a.id).sort();
  const untouched = new Set<string>();
  try {
    for (const a of unsettled) {
      const trade = a.trade === null ? null : tradeOf(a);
      if (trade) untouched.add(baseOf(trade.mode.moves(trade.ticket)).asset);
      const t = row(z.object({ name: z.string(), release_hash: z.string() }), d.query("SELECT thread AS name, release_hash FROM instances WHERE id = ?").get(a.thread_id));
      if (trade && t) {
        const i = Instrument.nullable().parse(await sandboxes.instrument({ kind: "instance", instance_id: a.thread_id, thread: t.name, release_hash: t.release_hash, orb_id: orb.id, sector_id: orb.sector_id }, trade.ticket.assets));
        if (i) for (const asset of [i.base, i.quote, i.settle]) untouched.add(asset);
      }
    }
  } catch (error) {
    if (error instanceof BrokenRule) throw error;
    heardMap(d).set(orb.id, Date.now());
    return; // it can't say what they touch, so nothing can be compared yet
  }
  failPoint("reconcile.statement");
  let asks: readonly string[];
  try {
    asks = d.transaction(() => {
      // While instrument metadata resolves, the record may have moved: the snapshot must still be of
      // one moment with the record, with the same unknown-action set as the gates saw.
      const laterUnsettled = rows(ActionRow, d.query(`SELECT * FROM actions WHERE orb_id = ? AND state IN ${sqlList(UNSETTLED)}`).all(orb.id));
      const laterUnknown = laterUnsettled.filter((a) => a.state === "unknown").map((a) => a.id).sort();
      const fresh = !laterUnsettled.some((a) => a.state !== "unknown") && laterUnknown.join(",") === unknownBefore.join(",") && statement.as_of > lastMoved(d, orb.id) && statement.as_of >= Math.max(evidenceAt(d, orb.id).asOf ?? 0, newestOrbDisputeAsOf(d, orb.id) ?? 0) && (row(z.object({ seq: z.number().nullable() }), d.query("SELECT MAX(seq) AS seq FROM postings WHERE orb_id = ?").get(orb.id))?.seq ?? null) === movementBefore;
      if (!fresh) return [];
      const answer = applyStatement(d, orb, statement, untouched);
      liftKill(d, orb.sector_id, `no_statement:orb-${orb.id}`, "a statement arrived", HOST, "conditionMet");
      return answer;
    }).immediate();
  } catch (error) {
    // A statement the record can't hold, such as one coin in two different decimals, is no statement.
    if (error instanceof BrokenRule) throw error;
    return;
  }
  heardMap(d).set(orb.id, Date.now());
  sandboxes.statementSaid(orb.id, null);
  for (const id of asks) await askAbout?.(id).catch(() => {});
}

/** Whether the record can hold a statement: each coin in one count of decimals across the money it posts, its balances
 * and its lines. A position's qty is the venue's own count, compared by its own decimals, and isn't posted. */
function holdable(s: Statement): boolean {
  const seen = new Map<string, number>();
  const money = [...s.balances, ...(s.lines ?? []).flatMap((l) => l.moved ?? [])];
  for (const m of money) {
    const was = seen.get(m.asset);
    if (was !== undefined && was !== m.decimals) return false;
    seen.set(m.asset, m.decimals);
  }
  return true;
}

// The host's own last tick. A gap far longer than the tick means the host itself was suspended
// (a laptop asleep): that time isn't silence, so every orb's silence clock restarts (laws/reconciliation.mdx).
const lastTick = new WeakMap<Database, number>();
export function noticeClockGap(d: Database, tickMs: number, now = Date.now()): boolean {
  const prev = lastTick.get(d);
  lastTick.set(d, now);
  if (prev === undefined || now - prev <= tickMs * 3) return false;
  const heard = heardMap(d);
  for (const id of heard.keys()) heard.set(id, now);
  return true;
}

/** On the clock: an orb that has said nothing for too long is unverified. A wait isn't silence, until it has gone on so long that nobody can check it. */
export function noticeSilence(d: Database, sandboxes: Pick<Sandboxes, "statementGateSince" | "gateMaxMs">, orb: { id: number; sector_id: number }, dueMs: number, now = Date.now()) {
  const heard = heardMap(d);
  if (!heard.has(orb.id)) heard.set(orb.id, now);
  const since = sandboxes.statementGateSince(orb.id);
  // A wait isn't silence, and the clock starts again when it ends.
  if (since !== null && now - since <= sandboxes.gateMaxMs) heard.set(orb.id, now);
  // At the limit counts as silent: 60 seconds is 60 seconds (laws/reconciliation.mdx).
  const quiet = since !== null ? now - since > sandboxes.gateMaxMs : now - heard.get(orb.id)! >= dueMs;
  if (!quiet) return;
  d.transaction(() => raiseKill(d, orb.sector_id, { reason: "no_statement", scope: { kind: "orb", id: orb.id }, why: `no statement for ${Math.round((now - heard.get(orb.id)!) / 1000)} seconds` }, HOST)).immediate();
}

/** You looked. What sits in suspense is yours, on the record under your name, and the kill ends on that. */
export function acceptBalances(d: Database, orb: { id: number; sector_id: number }) {
  const evidence = evidenceAt(d, orb.id);
  if (evidence.conflictAt !== null && evidence.asOf !== null && evidence.conflictAt === evidence.asOf) throw new Refusal(409, "the venue contradicted itself at this statement: wait for a newer one");
  d.transaction(() => {
    const held = suspenseOf(d, orb.id);
    if (held.length) {
      const seq = append(d, { sector_id: orb.sector_id, mission_id: null, type: "reconcile.accepted", by: USER, content: { orb_id: orb.id, moved: held } });
      post(d, { sectorId: orb.sector_id, orbId: orb.id, seq, entry: `accepted:${orb.id}:${seq}`, legs: held.flatMap((m) => [{ account: accounts.suspense, money: negate(m) }, { account: accounts.external, money: m }]) });
    }
    liftIfClear(d, orb, USER);
  }).immediate();
}

/** You decide a disputed trade: the venue is right. The position moves to what it holds, and the trade ends if that's nothing. */
// The orbs this mission has a standing position dispute on.
const disputedOrbsOf = (d: Database, m: { id: number; sector_id: number }): number[] =>
  [...new Set(standingKills(d, m.sector_id).filter((k) => k.reason === "position_disputed" && k.scope.kind === "mission" && k.scope.id === m.id).map((k) => Number(k.id.match(/:orb-(\d+)$/)?.[1] ?? "")).filter((o) => Number.isInteger(o) && o > 0))];
// The journal sequence of a kill's newest raise: a lift-and-re-raise is a new raise, not the same dispute.
const raiseSeqOf = (d: Database, sectorId: number, id: string): number | undefined => row(z.object({ seq: z.number() }), d.query("SELECT seq FROM journal WHERE sector_id = ? AND type = 'kill' AND json_extract(content, '$.id') = ? ORDER BY seq DESC LIMIT 1").get(sectorId, id))?.seq;


export async function acceptPosition(d: Database, sandboxes: Pick<Sandboxes, "statementOf">, missionId: number, orbId?: number) {
  const m = row(MissionRow, d.query("SELECT * FROM missions WHERE id = ?").get(missionId))!;
  // The dispute's own orb decides which statement to read and which kill to lift. Inference only when
  // every standing dispute resolves to one orb; several disputes is a refusal unless the orb is named.
  const disputedOrbs = disputedOrbsOf(d, m);
  if (orbId !== undefined && !disputedOrbs.includes(orbId)) throw new Refusal(409, `this mission has no position dispute on orb ${orbId}`);
  const orb = orbId ?? (disputedOrbs.length === 1 ? disputedOrbs[0]! : disputedOrbs.length === 0 ? homeOrbOf(d, m.id) : undefined);
  if (orb === undefined) throw new Refusal(409, `this mission has disputes on orbs ${disputedOrbs.join(", ")} and no orb was given`);
  // The disputes this mission has standing when we ask, with their raise sequences. A raise or removal
  // of any while we read the statement means we'd answer a different dispute set than the one selected.
  // An empty map must still be empty; with no dispute at all, acceptance stands as before.
  const disputesAt = () => new Map(standingKills(d, m.sector_id).filter((k) => k.reason === "position_disputed" && k.scope.kind === "mission" && k.scope.id === m.id).map((k) => [k.id, raiseSeqOf(d, m.sector_id, k.id)] as const));
  const raiseSeqs = disputesAt();
  const evidence = evidenceAt(d, orb);
  const moved = row(z.object({ seq: z.number().nullable() }), d.query("SELECT MAX(seq) AS seq FROM postings WHERE orb_id = ?").get(orb))?.seq ?? null;
  const s = await sandboxes.statementOf(orb, orbFacts(d, orb).statement_next);
  if (!s.positions) throw new ThreadUnavailable("this venue's statement says nothing about positions");
  d.transaction(() => {
    const now = disputesAt();
    const unchanged = now.size === raiseSeqs.size && [...raiseSeqs].every(([key, seq]) => now.get(key) === seq);
    if (!unchanged) throw new Refusal(409, "the dispute set changed while the statement was fetched");
    // A newer statement for this orb arrived while we were fetching: the evidence we hold is stale.
    // (Generation order, not the clock: a rollback must not let a newer application pass a fetch.)
    // A reply older than the newest applied evidence — or than the dispute's recorded evidence — is stale too.
    // The fill that posted while we read did the same: the snapshot predates it.
    // These checks apply on the home-orb fallback too, where no dispute stands.
    {
      const now = evidenceAt(d, orb);
      const recorded = newestDisputeAsOf(d, m.id, orb, homeOrbOf(d, m.id) ?? orb);
      if (now.gen !== evidence.gen) throw new Refusal(409, "a newer statement for this orb arrived while this was being accepted; look again");
      if (now.asOf !== null && s.as_of < now.asOf) throw new Refusal(409, "a newer statement for this orb arrived while this was being accepted; look again");
      if (s.as_of === now.asOf && now.fingerprint !== null && fingerprintOf(s) !== now.fingerprint) throw new Refusal(409, "the venue's reply conflicts with the statement already applied at this time; wait for a newer one");
      if (now.conflictAt !== null && s.as_of <= now.conflictAt) throw new Refusal(409, "the venue contradicted itself at this statement: wait for a newer one");
      if (recorded !== null && s.as_of < recorded) throw new Refusal(409, "a newer statement for this orb arrived while this was being accepted; look again");
      if (s.as_of < (newestOrbDisputeAsOf(d, orb) ?? 0)) throw new Refusal(409, "a newer statement for this orb arrived while this was being accepted; look again");
      // A settled fill posted before we fetched also invalidates a reply that predates it, even when
      // the posting sequence has not moved during the fetch. Unsolicited fills count too: their
      // journal rows carry the orb through the postings' join in lastMoved.
      if (s.as_of <= lastMoved(d, orb)) throw new Refusal(409, "a newer statement for this orb arrived while this was being accepted; look again");
      if ((row(z.object({ seq: z.number().nullable() }), d.query("SELECT MAX(seq) AS seq FROM postings WHERE orb_id = ?").get(orb))?.seq ?? null) !== moved) throw new Refusal(409, "the position's money moved while this was being accepted; look again");
      if (rows(ActionRow, d.query(`SELECT * FROM actions WHERE orb_id = ? AND state IN ${sqlList(UNSETTLED)}`).all(orb)).length) throw new Refusal(409, "the position's money is still on its way; look again");
    }
    // A shared position (M2b review 3): another open mission on this orb holds the same coin, and the
    // venue states less than they hold between them. Accepting one alone clears both disputes and
    // leaves the books above the venue: refuse until the split is agreed.
    for (const coin of positionsOf(d, m.id, orb).keys()) {
      const mine = positionOf(d, m.id, coin, orb);
      if (mine === 0n) continue;
      const others = holding(d, orb).filter((o) => o.id !== m.id && positionOf(d, o.id, coin, orb) !== 0n);
      if (!others.length) continue;
      const summed = mine + others.reduce((n, o) => n + positionOf(d, o.id, coin, orb), 0n);
      const venueSays = stated(d, s, m, coin, orb);
      if (venueSays < summed) throw new Refusal(409, `the venue states ${venueSays} of ${coin}, but missions ${[m.id, ...others.map((o) => o.id)].join(" and ")} hold ${summed} between them: split it before accepting`);
    }
    liftKill(d, m.sector_id, `position_disputed:mission-${m.id}:orb-${orb}`, "you accepted the venue's size", USER, "conditionMet");
    if (orb === homeOrbOf(d, m.id)) liftKill(d, m.sector_id, `position_disputed:mission-${m.id}`, "you accepted the venue's size", USER, "conditionMet");
    const coins = [...positionsOf(d, m.id, orb).keys()];
    const opened = openingOf(d, m.id);
    for (const coin of coins.length ? coins : opened ? [baseOf(opened.mode.moves(opened.ticket)).asset] : []) {
      const gap = stated(d, s, m, coin, orb) - positionOf(d, m.id, coin, orb);
      if (gap !== 0n) correctPosition(d, m, gap, accounts.platform, { why: "you accepted the venue's size" }, USER, coin, orb);
    }
  }).immediate();
  // Evidence decided by the user also advances the orb watermark: a later room statement older than
  // what just cleared the dispute must not re-raise it.
  const ev = evidenceOf(d).get(orb);
  evidenceOf(d).set(orb, { gen: (ev?.gen ?? 0) + 1, asOf: Math.max(ev?.asOf ?? 0, s.as_of), fingerprint: fingerprintOf(s), decidedAt: s.as_of, decidedFingerprint: fingerprintOf(s), conflictAt: s.as_of > (ev?.conflictAt ?? -1) ? null : (ev?.conflictAt ?? null) });
}

/** You mark a position Agentix never opened as not its business, and the orb can take risk again. */
export function markOutsideCare(d: Database, orb: { id: number; sector_id: number }, assets: AssetList) {
  d.transaction(() => {
    const outside: string[] = JSON.parse(orbFacts(d, orb.id).outside_care ?? "[]");
    setOutsideCare(d, orb.id, [...new Set([...outside, assetsKey(assets)])]);
    liftKill(d, orb.sector_id, `foreign_position:orb-${orb.id}:${assetsKey(assets)}`, "you marked it as outside Agentix's care", USER, "conditionMet");
  }).immediate();
}

/**
 * You approve taking a foreign position into a mission (build plan 9.4a Q6 / Master A2; reconciliation.mdx):
 * reads the venue's statement, then in one transaction records the adopted opening action as `done`,
 * posts `position:<missionId>` against `trading:<coin>` (no `asset:` leg), and journals `mission.started`,
 * the adoption `fill` citing the statement, and `mission.live`. The `foreign_position` kill lifts on the
 * next reconcile pass once our missions hold the position.
 */
export async function adoptPosition(
  d: Database,
  sandboxes: Pick<Sandboxes, "statementOf">,
  orb: { id: number; sector_id: number },
  assets: AssetList,
  qty: MoneyWire,
  commandId?: string,
): Promise<{ mission: Mission; created: boolean }> {
  const want = BigInt(qty.amount);
  if (want <= 0n) throw new Refusal(400, "adopted quantity must be positive");
  if (assets.length !== 2 || qty.asset !== assets[0]) throw new Refusal(400, `adopted qty asset ${qty.asset} must match base asset ${assets[0] ?? "none"}`);
  const cmdHash = canonicalHash({ orb_id: orb.id, assets, qty });
  const findExisting = () => {
    if (commandId === undefined) return null;
    const hit = row(z.object({ id: z.number(), command_hash: z.string() }), d.query("SELECT id, command_hash FROM missions WHERE command_id = ?").get(commandId));
    if (!hit) return null;
    if (hit.command_hash !== cmdHash) throw new Refusal(409, `command_id ${commandId} was already used with a different adoption`);
    return { mission: getMission(d, hit.id)!, created: false };
  };
  const preExisting = findExisting();
  if (preExisting) return preExisting;
  const s = await sandboxes.statementOf(orb.id, orbFacts(d, orb.id).statement_next);
  const statedPos = s.positions?.find((p) => sameAssets(p.assets, assets) && p.qty.asset === qty.asset && p.qty.decimals === qty.decimals);
  const statedBal = s.balances.find((b) => b.asset === qty.asset && b.decimals === qty.decimals);
  const venueQty = statedPos ? BigInt(statedPos.qty.amount) : statedBal ? BigInt(statedBal.amount) : 0n;
  if (venueQty < want) {
    throw new Refusal(409, `the venue holds ${venueQty} of ${qty.asset}, less than the ${want} asked to adopt`);
  }
  const cmdId = commandId ?? `adopt:${orb.id}:${assetsKey(assets)}:${s.as_of}:${newActionId()}`;
  const now = Date.now();
  const simulated = onPaper(d, orb.id) || s.simulated === true;
  return d.transaction(() => {
    const existing = findExisting();
    if (existing) return existing;
    if (rows(ActionRow, d.query(`SELECT * FROM actions WHERE orb_id = ? AND state IN ${sqlList(UNSETTLED)}`).all(orb.id)).length) {
      throw new Refusal(409, "the orb has actions in flight; wait for them to settle before adopting");
    }
    const alreadyHeld = holding(d, orb.id).reduce((sum, m) => sum + positionOf(d, m.id, qty.asset, orb.id), 0n);
    const adoptable = venueQty - alreadyHeld;
    if (want > adoptable) {
      throw new Refusal(409, `only ${adoptable > 0n ? adoptable : 0n} of ${qty.asset} is unowned on orb ${orb.id}`);
    }
    const thread = threadFor(d, orb.id, "trade");
    const missionId = Number(
      d.query(
        `INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at)
         VALUES (?, NULL, NULL, 'user', 'exploring', ?, ?, ?)`
      ).run(orb.sector_id, cmdId, cmdHash, now).lastInsertRowid
    );
    // The adopted opening is the orb's own trade thread's mode's open, through its sample open (docs/concepts/strategies.mdx).
    const manifest = row(z.object({ manifest: z.string() }), d.query("SELECT manifest FROM thread_registry WHERE hash = ?").get(thread.release_hash))!;
    const trading = parseStored(JSON.parse(manifest.manifest)).capabilities.trade;
    const mode = Object.keys(trading ?? {}).map((n) => MODES[n]).find((m) => m !== undefined);
    if (!mode) throw new Refusal(400, "the orb's trade thread declares no built trade mode to adopt through");
    if (!mode.sampleOpen) throw new Refusal(400, `${mode.name} has no sample open to adopt through: adoption cannot open it`);
    const trade = asJson(mode, mode.sampleOpen(assets, qty));
    const actionId = recordAdopted(d, { sector_id: orb.sector_id, orb_id: orb.id, mission_id: missionId, thread_id: thread.id, trade }, now);
    append(d, {
      sector_id: orb.sector_id,
      mission_id: missionId,
      type: "mission.started",
      by: USER,
      cause: cmdId,
      content: { deployment_id: 0, version: "0", lane: {} },
    });
    const seq = append(d, {
      sector_id: orb.sector_id,
      mission_id: missionId,
      type: "fill",
      by: USER,
      cause: actionId,
      at: s.as_of,
      content: {
        action_id: actionId,
        mission_id: missionId,
        assets,
        trade,
        qty,
        price: "0",
        simulated,
        basis: { source: "statement", as_of: s.as_of },
      },
    });
    post(d, {
      sectorId: orb.sector_id,
      orbId: orb.id,
      seq,
      entry: `adopt:${actionId}:${seq}`,
      legs: fillLegs({ missionId, opens: true, qty, moved: [] }),
    });
    move(d, missionMachine, "missions", missionId, "exploring", "live");
    append(d, {
      sector_id: orb.sector_id,
      mission_id: missionId,
      type: "mission.live",
      by: USER,
      cause: String(missionId),
      content: { fill: seq },
    });
    if (alreadyHeld + want >= venueQty) {
      liftKill(d, orb.sector_id, `foreign_position:orb-${orb.id}:${assetsKey(assets)}`, "you adopted it into a mission", USER, "conditionMet");
    }
    return { mission: getMission(d, missionId)!, created: true };
  }).immediate();
}
