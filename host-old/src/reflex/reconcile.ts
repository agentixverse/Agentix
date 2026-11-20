import type { Database } from "bun:sqlite";
import { z } from "zod";
import { type AssetList, assetsKey, assetsPath, assetsText, fromKey, sameAssets } from "../modes/assets";
import { Amounts, BrokenRule, failPoint, Money, type MoneyWire, row, rows, sqlList } from "@agentix/kernel";
import { ACTION_FINAL, ACTION_IN_FLIGHT } from "../lifecycle/machines";
import { type Sandboxes, Statement, ThreadUnavailable } from "../sandbox/sandboxes";
import { Instrument } from "../threads/market";
import { accounts, balancesOf, post, type Leg } from "../trading/books";
import { append, type By } from "../trading/journal";
import { liftKill, raiseKill, standingKills } from "../trading/kills";
import { ActionRow, type Mission, MissionRow, openingOf, positionOf, positionsOf, settleMission, tradesOf, tradeOf } from "../trading/positions";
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
const UNSETTLED = ACTION_IN_FLIGHT.filter((s) => s !== "resting");
export const negate = (m: MoneyWire): MoneyWire => ({ ...m, amount: String(-BigInt(m.amount)) });
/** What a platform did to you, unless you moved it yourself. */
const counterAccount = (kind: string) => (/deposit|withdraw|transfer/i.test(kind) ? accounts.external : accounts.platform);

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

const holding = (d: Database, orbId: number) => rows(MissionRow, d.query("SELECT * FROM missions WHERE orb_id = ? AND state != 'closed'").all(orbId)).filter((m) => [...positionsOf(d, m.id).values()].some((v) => v > 0n));

function tradeOn(d: Database, missionId: number, asset: string) {
  const entry = tradesOf(d, missionId).find((a) => tradeOf(a).mode.moves(tradeOf(a).ticket).asset === asset);
  return entry ? tradeOf(entry) : null;
}

/** The asset and places a mission's position is kept in, from the trade it opened with. */
function heldIn(d: Database, missionId: number, asset?: string) {
  const opened = asset === undefined ? openingOf(d, missionId) : tradeOn(d, missionId, asset);
  return opened ? opened.mode.moves(opened.ticket) : null;
}

export function correctPosition(d: Database, m: z.infer<typeof MissionRow>, by_: bigint, against: string, content: object, by: By, asset?: string) {
  const money = { ...heldIn(d, m.id, asset)!, amount: String(by_) };
  const seq = append(d, { sector_id: m.sector_id, mission_id: m.id, type: "reconcile.position", by, cause: String(m.id), content: { mission_id: m.id, moved: money, ...content } });
  post(d, { sectorId: m.sector_id, orbId: m.orb_id, seq, entry: `position:${m.id}:${seq}`, legs: [{ account: accounts.position(m.id), money }, { account: against, money: negate(money) }] });
  settleMission(d, m.id, by);
}

/** How a mission's position shows on a statement, in the statement's own words. */
const heldAs = (d: Database, m: Mission, asset?: string) => {
  const opened = asset === undefined ? openingOf(d, m.id)! : tradeOn(d, m.id, asset)!;
  return opened.mode.heldAs(opened.ticket);
};

/** What the venue's statement says it holds of a mission's position on one coin. */
export const stated = (d: Database, s: Statement, m: Mission, asset?: string) => {
  const coin = asset ?? heldIn(d, m.id)?.asset;
  if (!coin) return 0n;
  const opened = tradeOn(d, m.id, coin);
  if (!opened) return 0n;
  const o = opened;
  const found = s.positions?.find((p) => sameAssets(p.assets, o.ticket.assets) && p.side === o.mode.heldAs(o.ticket));
  return found ? BigInt(found.qty.amount) : 0n;
};

function checkPositions(d: Database, orb: { id: number; sector_id: number }, s: Statement, explaining: readonly MoneyWire[], untouched: ReadonlySet<string> = new Set()) {
  if (!s.positions) return;
  const holders = holding(d, orb.id);
  type Holding = { mission: Mission; have: bigint };
  const perCoin = new Map<string, { coin: string; total: bigint; venue: bigint; missions: Holding[] }>();
  // A coin an unknown action touches stays out of the comparison until it is answered.
  const frozen = new Set<number>();
  for (const m of holders) {
    for (const [coin, have] of positionsOf(d, m.id)) {
      if (have <= 0n) continue;
      if (untouched.has(coin)) {
        frozen.add(m.id);
        continue;
      }
      const opened = tradeOn(d, m.id, coin);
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
  for (const [key, group] of perCoin) {
    ours.set(key, group.total);
    group.venue = stated(d, s, group.missions[0]!.mission, group.coin);
    if (group.venue >= group.total) continue;
    const gone = group.total - group.venue;
    const asset = heldIn(d, group.missions[0]!.mission.id, group.coin);
    const line = asset && explaining.find((x) => x.asset === asset.asset && x.amount === String(-gone));
    if (group.missions.length === 1 && line && asset) {
      // One holder, and the venue said why: a liquidation, or a close on its website. The trade ends there.
      correctPosition(d, group.missions[0]!.mission, -gone, accounts.platform, { why: "a line on the venue's statement explains it" }, HOST, group.coin);
      continue;
    }
    for (const holder of group.missions) {
      short.add(holder.mission.id);
      disputed.set(holder.mission.id, { have: group.total, venue: group.venue, coin: group.coin });
    }
  }
  for (const m of holders) {
    if (frozen.has(m.id)) continue;
    const id = `position_disputed:mission-${m.id}`;
    if (!short.has(m.id)) liftKill(d, orb.sector_id, id, "the venue holds it again", HOST, "conditionMet");
  }
  for (const [missionId, dispute] of disputed) {
    const id = `position_disputed:mission-${missionId}`;
    if (!standingKills(d, orb.sector_id).some((k) => k.id === id)) {
      append(d, { sector_id: orb.sector_id, mission_id: missionId, type: "reconcile.disputed", by: HOST, cause: String(missionId), content: { mission_id: missionId, ours: String(dispute.have), venue: String(dispute.venue), as_of: s.as_of } });
      raiseKill(d, orb.sector_id, { reason: "position_disputed", scope: { kind: "mission", id: missionId }, why: `we hold ${dispute.have} of ${dispute.coin}, and the venue says ${dispute.venue}` }, HOST);
    }
  }
  // A position Agentix never opened is never adopted: no new risk, until you decide.
  const outside: string[] = JSON.parse(orbFacts(d, orb.id).outside_care ?? "[]");
  const foreign = new Set(s.positions.filter((p) => !untouched.has(p.qty.asset) && !outside.includes(assetsKey(p.assets)) && BigInt(p.qty.amount) > (ours.get(`${assetsKey(p.assets)} ${p.side}`) ?? 0n)).map((p) => assetsKey(p.assets)));
  for (const p of s.positions) {
    if (foreign.has(assetsKey(p.assets))) raiseKill(d, orb.sector_id, { reason: "foreign_position", scope: { kind: "orb", id: orb.id }, detail: assetsKey(p.assets), why: `the venue holds ${p.qty.amount} of ${assetsText(p.assets)}, and no trade here opened it` }, HOST);
  }
  for (const k of standingKills(d, orb.sector_id)) {
    const prefix = `foreign_position:orb-${orb.id}:`;
    if (k.id.startsWith(prefix) && !foreign.has(k.id.slice(prefix.length))) liftKill(d, orb.sector_id, k.id, "it is gone, or outside Agentix's care", HOST, "conditionMet");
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

  const explaining: MoneyWire[] = [];
  const baseline = row(z.object({ content: z.string() }), d.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'reconcile.baseline' AND json_extract(content, '$.orb_id') = ? ORDER BY seq LIMIT 1").get(orb.sector_id, orb.id));
  const opened = new Set<string>(baseline ? z.object({ lines: z.array(z.string()).optional() }).parse(JSON.parse(baseline.content)).lines ?? [] : []);
  if (!opening) {
    for (const line of s.lines ?? []) {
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
      const seq = append(d, { sector_id: orb.sector_id, mission_id: null, type: "reconcile.unexplained", by: HOST, cause: `reconcile:${orb.id}:${asset}`, content: { orb_id: orb.id, asset, expected: String(want), reported: String(got), as_of: s.as_of } });
      post(d, { sectorId: orb.sector_id, orbId: orb.id, seq, entry: `suspense:${orb.id}:${seq}`, legs: [{ account: accounts.asset(asset), money }, { account: accounts.suspense, money: negate(money) }] });
      raiseKill(d, orb.sector_id, { reason: "unexplained_money", scope: { kind: "orb", id: orb.id }, why: `${asset} is ${got}, and the record explains ${want}` }, HOST);
    }
    liftIfClear(d, orb, HOST);
  }
  checkPositions(d, orb, s, explaining, untouched);
  statementRead(d, orb.id, s.next ?? "");
  return [...new Set(asks)];
}

// When each orb last spoke. Nothing heard since a boot counts from that boot.
const lastHeard = new WeakMap<Database, Map<number, number>>();
const heardMap = (d: Database) => {
  const m = lastHeard.get(d) ?? new Map<number, number>();
  lastHeard.set(d, m);
  return m;
};
const lastMoved = (d: Database, orbId: number) =>
  row(z.object({ at: z.number().nullable() }), d.query(`SELECT MAX(at) AS at FROM (SELECT MAX(created_at) AS at FROM actions WHERE orb_id = ? UNION ALL SELECT MAX(j.visible_at) FROM journal j JOIN actions a ON a.id = j.cause WHERE j.type = 'fill' AND a.orb_id = ?)`).get(orbId, orbId))?.at ?? 0;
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
  // Read before our newest fill, or with something on its way, it isn't of one moment with the
  // record. The thread is alive, so this isn't silence, and the next one decides.
  const unsettled = rows(ActionRow, d.query(`SELECT * FROM actions WHERE orb_id = ? AND state IN ${sqlList(UNSETTLED)}`).all(orb.id));
  if (unsettled.some((a) => a.state !== "unknown") || statement.as_of <= lastMoved(d, orb.id)) {
    heardMap(d).set(orb.id, Date.now());
    return;
  }
  // A reply that was lost can stay unknown for as long as a venue takes to answer. It says nothing of
  // any coin but those of its own list, so the rest are still compared.
  const untouched = new Set<string>();
  try {
    for (const a of unsettled) {
      const trade = a.trade === null ? null : tradeOf(a);
      if (trade) untouched.add(trade.mode.moves(trade.ticket).asset);
      const t = row(z.object({ name: z.string(), release_hash: z.string() }), d.query("SELECT name, release_hash FROM threads WHERE id = ?").get(a.thread_id));
      if (trade && t) {
        const i = Instrument.nullable().parse(await sandboxes.instrument({ thread: t.name, release_hash: t.release_hash, orb_id: orb.id, sector_id: orb.sector_id }, trade.ticket.assets));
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

/** On the clock: an orb that has said nothing for too long is unverified. A wait isn't silence, until it has gone on so long that nobody can check it. */
export function noticeSilence(d: Database, sandboxes: Pick<Sandboxes, "statementGateSince" | "gateMaxMs">, orb: { id: number; sector_id: number }, dueMs: number, now = Date.now()) {
  const heard = heardMap(d);
  if (!heard.has(orb.id)) heard.set(orb.id, now);
  const since = sandboxes.statementGateSince(orb.id);
  // A wait isn't silence, and the clock starts again when it ends.
  if (since !== null && now - since <= sandboxes.gateMaxMs) heard.set(orb.id, now);
  const quiet = since !== null ? now - since > sandboxes.gateMaxMs : now - heard.get(orb.id)! > dueMs;
  if (!quiet) return;
  d.transaction(() => raiseKill(d, orb.sector_id, { reason: "no_statement", scope: { kind: "orb", id: orb.id }, why: `no statement for ${Math.round((now - heard.get(orb.id)!) / 1000)} seconds` }, HOST)).immediate();
}

/** You looked. What sits in suspense is yours, on the record under your name, and the kill ends on that. */
export function acceptBalances(d: Database, orb: { id: number; sector_id: number }) {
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
export async function acceptPosition(d: Database, sandboxes: Pick<Sandboxes, "statementOf">, missionId: number) {
  const m = row(MissionRow, d.query("SELECT * FROM missions WHERE id = ?").get(missionId))!;
  const s = await sandboxes.statementOf(m.orb_id, orbFacts(d, m.orb_id).statement_next);
  if (!s.positions) throw new ThreadUnavailable("this venue's statement says nothing about positions");
  d.transaction(() => {
    liftKill(d, m.sector_id, `position_disputed:mission-${m.id}`, "you accepted the venue's size", USER, "conditionMet");
    const coins = [...positionsOf(d, m.id).keys()];
    const opened = openingOf(d, m.id);
    for (const coin of coins.length ? coins : opened ? [opened.mode.moves(opened.ticket).asset] : []) {
      const gap = stated(d, s, m, coin) - positionOf(d, m.id, coin);
      if (gap !== 0n) correctPosition(d, m, gap, accounts.platform, { why: "you accepted the venue's size" }, USER, coin);
    }
  }).immediate();
}

/** You mark a position Agentix never opened as not its business, and the orb can take risk again. */
export function markOutsideCare(d: Database, orb: { id: number; sector_id: number }, assets: AssetList) {
  d.transaction(() => {
    const outside: string[] = JSON.parse(orbFacts(d, orb.id).outside_care ?? "[]");
    setOutsideCare(d, orb.id, [...new Set([...outside, assetsKey(assets)])]);
    liftKill(d, orb.sector_id, `foreign_position:orb-${orb.id}:${assetsKey(assets)}`, "you marked it as outside Agentix's care", USER, "conditionMet");
  }).immediate();
}
