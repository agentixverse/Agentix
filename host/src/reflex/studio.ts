import type { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { canonicalHash } from "../infrastructure/canonical";
import { migrate, openDatabase } from "../infrastructure/database";
import { move } from "../lifecycle/machine";
import { testMachine } from "../lifecycle/machines";
import type { Sandboxes } from "../sandbox/sandboxes";
import { useClock, type Fill, type Money } from "../trading/journal";
import { createTrading } from "../trading/trading";
import type { Evaluate } from "./blocks";
import { createReflex, type Deployment } from "./reflex";
import { intervalMs, readSegment, type Bar } from "./tape";

export type TestSetup = {
  thread: string;
  release_hash: string;
  pair: string;
  interval: string;
  from: number;
  to: number;
  qty: Money;
  fee_bps: number;
  slippage_bps: number;
};

// Every way this test will differ from live. A test that hides these is how you lose money to them.
const GAPS = [
  "Fills happen at the next bar's open, plus slippage. A live fill may be later or partial.",
  "The venue never rejects, loses a reply or goes down.",
  "No scout or manager runs: this tests the reflex only.",
  "Stops are not simulated at the venue; only exit blocks close positions.",
  "Reads and evaluations take no time.",
];

// A venue that fills at the next bar's open. It sits behind the same calls as a thread, so the
// door and the action states run exactly as they do live. An order rests until the bar turns.
function simVenue(setup: TestSetup, currentBar: () => Bar | undefined, now: () => number) {
  const orders = new Map<string, any>();
  const reports = new Map<string, any>();
  let held = 0n;
  let cost = 0;
  const [, quote = "USDC"] = setup.pair.split("/");
  const quoteAsset = `sim:${quote.toLowerCase()}`;
  const e6 = (n: number) => BigInt(Math.round(n * 1e6));

  function fill(order: any, bar: Bar) {
    const amount = BigInt(order.qty.amount);
    const buy = order.side === "buy";
    const slip = (setup.slippage_bps / 10_000) * bar[1];
    const price = bar[1] + (buy ? slip : -slip);
    const notional = (amount * e6(price)) / 10n ** BigInt(order.qty.decimals);
    const fee = (notional * BigInt(setup.fee_bps)) / 10_000n;
    const report: any = {
      action_id: order.action_id,
      state: "filled",
      filled: order.qty,
      price: price.toFixed(6),
      at: bar[0], // when the bar it filled at opened, which is the price it got
      simulated: true,
      fee: { amount: String(fee), asset: quoteAsset, decimals: 6 },
    };
    if (order.effect === "open") cost = price;
    else report.pnl = { amount: String(((amount * (e6(price) - e6(cost))) / 10n ** BigInt(order.qty.decimals)) - fee), asset: quoteAsset, decimals: 6 };
    held += buy ? amount : -amount;
    reports.set(order.action_id, report);
    return report;
  }

  return {
    async call(_scope: unknown, method: string, params: any): Promise<unknown> {
      if (method === "tools/call" && params.name === "trade") {
        const args = params.arguments;
        orders.set(args.action_id, args);
        const report = { action_id: args.action_id, state: "resting", filled: { ...args.qty, amount: "0" }, at: now() };
        reports.set(args.action_id, report);
        return report;
      }
      if (method === "resources/read" && String(params.uri).startsWith("status://action/")) {
        const id = String(params.uri).slice("status://action/".length);
        const order = orders.get(id);
        const bar = currentBar();
        // Orders are placed after a bar closes, and asked about at the start of the next, so a
        // fill always lands on the next bar's open.
        if (order && bar) {
          orders.delete(id);
          return fill(order, bar);
        }
        return reports.get(id) ?? { action_id: id, state: "not_found" };
      }
      throw new Error(`the test venue has no ${method}`);
    },
    held: () => held,
  };
}

/** Runs one test in its own scratch database. It can't touch a sector: it can't even see one. */
export async function runTest(deps: {
  dataDir: string;
  setup: TestSetup;
  versionBlocks: string;
  tapeDb: Database;
  sandboxes: Pick<Sandboxes, "call">;
  evaluate: Evaluate;
  cancelled: () => boolean;
}) {
  const { setup } = deps;
  const ms = intervalMs(setup.interval);
  const scope = { release_hash: setup.release_hash, thread: setup.thread, orb_id: 0, sector_id: 0 };
  const segment = await readSegment(deps.tapeDb, (m, p) => deps.sandboxes.call(scope, m, p), setup.thread, setup.pair, setup.interval, setup.from, setup.to);
  if (!segment.bars.length) throw new Error("the tape has no bars in that range");

  const scratchDir = join(deps.dataDir, "tests");
  mkdirSync(scratchDir, { recursive: true });
  const scratchPath = join(scratchDir, `${crypto.randomUUID()}.db`);
  const scratch = openDatabase(scratchPath);
  try {
    migrate(scratch);
    let now = setup.from;
    let index = -1;
    useClock(scratch, () => now);
    const venue = simVenue(setup, () => segment.bars[index], () => now);

    const manifest = JSON.stringify({ name: "sim", version: "1.0.0", author: "test", implements: [], hosts: [], permissions: [], contributes: { actions: ["trade"] } });
    scratch.run(`INSERT INTO sectors (user_id, command_id, name, mode, state, created_at, policy) VALUES (1, 'test', 'test', 'paper', 'active', 0, '{}')`);
    scratch.query(`INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('sim', 'sim', '1.0.0', ?, 'installed', 0)`).run(manifest);
    scratch.run(`INSERT INTO orbs (sector_id, command_id, network, name, state, created_at, policy) VALUES (1, 'test', 'sim', 'test', 'connected', 0, '{}')`);
    scratch.run(`INSERT INTO threads (orb_id, release_hash, name, role, state, created_at) VALUES (1, 'sim', 'sim', 'extension', 'attached', 0)`);
    scratch.run(`INSERT INTO templates (command_id, command_hash, name, created_at) VALUES ('test', 'test', 'test', 0)`);
    scratch.query(`INSERT INTO template_versions (template_id, hash, blocks, created_at) VALUES (1, 'test', ?, 0)`).run(deps.versionBlocks);
    scratch.query(`INSERT INTO deployments (sector_id, orb_id, version_id, pair, interval, qty, state, command_id, command_hash, created_at) VALUES (1, 1, 1, ?, ?, ?, 'deployed', 'test', 'test', 0)`).run(setup.pair, setup.interval, JSON.stringify(setup.qty));
    const dep = scratch.query("SELECT * FROM deployments WHERE id = 1").get() as Deployment;

    const trading = createTrading({ db: () => scratch, sandboxes: venue, log: () => {}, callTimeoutMs: 1000, drainMs: 0 });
    const reflex = createReflex({
      db: () => scratch,
      trading,
      evaluate: deps.evaluate,
      dataDir: deps.dataDir,
      log: () => {},
      // The tape clock moves bar by bar, and nothing past it can be read.
      readBars: async (_d, from) => ({
        bars: segment.bars.filter((b) => b[0] >= from && b[0] + ms <= now),
        hash: segment.hash,
        uri: segment.uri,
        thread: setup.thread,
      }),
    });

    for (let i = 0; i < segment.bars.length; i++) {
      if (deps.cancelled()) return null;
      index = i;
      now = segment.bars[i]![0] + ms; // this bar has just closed
      await trading.sweepOnce(); // orders placed at the last close fill at this bar's open
      await reflex.step(dep);
    }

    const entries = (type: string) => scratch.query("SELECT content, at FROM journal WHERE type = ? ORDER BY seq").all(type) as { content: string; at: number }[];
    const signals = entries("signal").map((e) => (JSON.parse(e.content) as { bar_t: number }).bar_t);
    const fills = entries("fill").map((e) => {
      const { action_id: _, mission_id, ...f } = JSON.parse(e.content) as Fill;
      return { mission: mission_id, at: e.at, ...f };
    });
    const realized: Record<string, string> = {};
    const fees: Record<string, string> = {};
    for (const f of fills) {
      if (f.pnl) realized[f.pnl.asset] = String(BigInt(realized[f.pnl.asset] ?? "0") + BigInt(f.pnl.amount));
      if (f.fee) fees[f.fee.asset] = String(BigInt(fees[f.fee.asset] ?? "0") + BigInt(f.fee.amount));
    }
    const open = (scratch.query("SELECT COUNT(*) AS n FROM missions WHERE state != 'closed'").get() as { n: number }).n;
    const body = {
      bars: segment.bars.length,
      tape_hash: segment.hash,
      signals,
      fills,
      realized,
      fees,
      still_open: open,
      held_at_end: String(venue.held()),
      fidelity_gaps: GAPS,
    };
    return { ...body, report_hash: canonicalHash(body) };
  } finally {
    scratch.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${scratchPath}${suffix}`, { force: true });
  }
}

export const moveTest = (db: Database, id: number, from: "queued" | "running", to: "running" | "done" | "failed" | "cancelled", also: Record<string, string | null> = {}) =>
  move(db, testMachine, "tests", id, from, to, also);
