import type { Database } from "bun:sqlite";
import { Amounts, canonicalHash, Money, type MoneyWire, move } from "@agentix/kernel";
import { testMachine, type TestState } from "../lifecycle/machines";
import type { Sandboxes } from "../sandbox/sandboxes";
import { installedRelease } from "../threads/releases";
import { Refusal } from "../tradespace/errors";
import type { Block, Evaluate } from "./blocks";
import { conditionFails, exitFires, lookback, probeFires } from "./reflex";
import { apply, type Book, decideClose, decideStart, missionOf, NO_KILLS, orbOf } from "../trading/engine";
import { closedBy, intervalMs, isStale, readSegment } from "./tape";

export type TestSetup = {
  thread: string;
  release_hash: string;
  pair: string;
  interval: string;
  from: number;
  to: number;
  qty: MoneyWire;
  /** How the thread says its venue fills a backtest. */
  backtest: { fee_bps: number; slippage_bps: number; fill: "next_bar_open" };
};

// Every way this test will differ from live. A test that hides these is how you lose money to them.
const GAPS = [
  "Fills happen at the next bar's open, plus slippage. A live fill may be later or partial.",
  "The venue never rejects, loses a reply or goes down.",
  "No scout or manager runs: this tests the reflex only.",
  "Stops are not simulated at the venue; only exit blocks close positions.",
  "Reads and evaluations take no time.",
];

export function createTest(
  db: Database,
  c: { command_id: string; version_id: number; thread: string; pair: string; interval: string; from: number; to: number; qty: MoneyWire }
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
  const backtest = release.manifest.backtest;
  if (!backtest) throw new Refusal(400, `${c.thread} doesn't say how its venue fills orders (backtest in its agx.json), so a test would be guessing`);
  if (c.to <= c.from) throw new Refusal(400, "to must be after from");
  // A test replays bars that closed. Past now, there are none a real venue could have sent.
  if (c.to > Date.now()) throw new Refusal(400, "to is in the future, and a test only runs over bars that have closed");
  const setup: TestSetup = { ...rest, release_hash: release.hash, backtest };
  const row = db
    .query("INSERT INTO tests (version_id, setup, state, command_id, command_hash, created_at) VALUES (?, ?, 'queued', ?, ?, ?) RETURNING id")
    .get(version_id, JSON.stringify(setup), command_id, hash, Date.now()) as { id: number };
  return { created: true, id: row.id };
}

/**
 * A test is a calculation, not a place. The reflex's own decisions run over closed bars on the
 * tape clock, the door's check that a pair holds one mission at a time is applied, and each order
 * fills at the next bar's open, plus slippage and fees. It writes nothing: its caller saves the
 * report, and there is no sector, orb, mission or journal entry to clean up.
 */
export async function runTest(deps: {
  setup: TestSetup;
  blocks: Block[];
  tapeDb: Database;
  sandboxes: Pick<Sandboxes, "call">;
  evaluate: Evaluate;
  cancelled: () => boolean;
}) {
  const { setup, blocks, evaluate } = deps;
  const ms = intervalMs(setup.interval);
  const scope = { release_hash: setup.release_hash, thread: setup.thread, orb_id: 0, sector_id: 0 };
  const segment = await readSegment(deps.tapeDb, (m, p) => deps.sandboxes.call(scope, m, p), setup.thread, setup.pair, setup.interval, setup.from, setup.to);
  if (!segment.bars.length) throw new Error("the tape has no bars in that range");

  const [, quote = "USDC"] = setup.pair.split("/");
  const quoteAsset = `sim:${quote.toLowerCase()}`;
  const e6 = (n: number) => BigInt(Math.round(n * 1e6));
  const amount = BigInt(setup.qty.amount);
  const unit = 10n ** BigInt(setup.qty.decimals);
  const qty = { amount: setup.qty.amount, asset: setup.qty.asset, decimals: setup.qty.decimals };

  const signals: number[] = [];
  const refused: { at: number; step: string; reason: string }[] = [];
  const fills: Record<string, unknown>[] = [];
  const realized = new Amounts();
  const fees = new Amounts();
  // The engine's book, in memory: the same rules the door decides with, and no database. A test
  // trades on no orb, so its orb is 0, with no policy and no kills (build plan 2.4 adds both).
  const book: Book = {
    orb: { id: 0, sectorId: 0, state: "connected", sectorActive: true, traders: 1, rules: { orb: {}, sector: {} }, kills: NO_KILLS },
    missions: new Map(),
    next: 0,
  };
  const openMission = () => [...book.missions.values()].find((m) => m.state !== "closed") ?? null;
  // Placed when a bar closes, filled at the next one's open.
  let order: { mission: number; opens: boolean; side: "buy" | "sell" } | null = null;
  let cost = 0;

  for (const bar of segment.bars) {
    if (deps.cancelled()) return null;
    const now = bar[0] + ms; // this bar has just closed

    if (order) {
      const buy = order.side === "buy";
      const slip = (setup.backtest.slippage_bps / 10_000) * bar[1];
      const price = bar[1] + (buy ? slip : -slip);
      const notional = (amount * e6(price)) / unit;
      const fee = { amount: String((notional * BigInt(setup.backtest.fee_bps)) / 10_000n), asset: quoteAsset, decimals: 6 };
      const pnl = !order.opens ? { amount: String((amount * (e6(price) - e6(cost))) / unit - BigInt(fee.amount)), asset: quoteAsset, decimals: 6 } : undefined;
      // Stamped with the open it filled at, which is the price it got.
      fills.push({ mission: order.mission, at: bar[0], pair: setup.pair, side: order.side, qty, price: price.toFixed(6), fee, ...(pnl ? { pnl } : {}), simulated: true });
      fees.add(Money.from(fee));
      if (pnl) realized.add(Money.from(pnl));
      if (order.opens) cost = price;
      apply(book, { kind: "filled", mission: order.mission, opens: order.opens, qty: amount });
      order = null;
    }

    const bars = closedBy(segment.bars.filter((b) => b[0] >= lookback(setup.interval, now).from), setup.interval, now);
    const barT = bars[bars.length - 1]![0];
    const live = openMission();
    if (live?.state === "live") {
      const exit = await exitFires(evaluate, blocks, { bars, position: String(live.position), side: "buy" });
      if (exit.fired) {
        const close = decideClose(book.orb, missionOf(live), "reflex");
        if ("refusal" in close) refused.push({ at: barT, ...close.refusal });
        else if (close.send && "close" in close.send) {
          apply(book, { kind: "sent", mission: live.id, closing: close.closing });
          order = { mission: live.id, opens: false, side: "sell" };
        }
      }
    }
    if (!(await probeFires(evaluate, blocks, bars)).fired) continue;
    signals.push(barT);
    if (isStale(barT, setup.interval, now) || (await conditionFails(evaluate, blocks, bars))) continue;
    // The door's own question: here it refuses while the pair is busy, as live does.
    const no = decideStart(orbOf(book), { pair: setup.pair, qty });
    if (no) {
      refused.push({ at: barT, ...no });
      continue;
    }
    const m = apply(book, { kind: "started", pair: setup.pair });
    apply(book, { kind: "sent", mission: m.id });
    order = { mission: m.id, opens: true, side: "buy" };
  }
  const still = openMission();

  const body = {
    bars: segment.bars.length,
    tape_hash: segment.hash,
    signals,
    fills,
    realized: realized.toRecord(),
    fees: fees.toRecord(),
    refused,
    still_open: still ? 1 : 0,
    held_at_end: String(still?.position ?? 0n),
    backtest: { thread: setup.thread, ...setup.backtest },
    fidelity_gaps: GAPS,
  };
  return { ...body, report_hash: canonicalHash(body) };
}

export const moveTest = (db: Database, id: number, from: TestState, to: TestState, also: Record<string, string | null> = {}) =>
  move(db, testMachine, "tests", id, from, to, also);
