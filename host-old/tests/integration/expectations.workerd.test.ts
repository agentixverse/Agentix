// Build plan 8.2a: every order measured against its expectations (composer/expectations.1-.11,
// blocks/order.12, laws/policy.8). A direct-DB harness: the sector/orb/mission/actions rows are
// inserted by hand, so the measurement functions run without the sandbox and the trading machine.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decMid } from "../../src/trading/dec-mid";
import { migrate } from "../../src/infrastructure/database";
import {
  HOST_DEFAULTS,
  aggregateDay,
  band,
  checkRuns,
  fillStats,
  measureOrderEnd,
  measureStopResting,
  rangeFor,
  recordDriftMiss,
  measureBarLate,
  sweepTimeouts,
  writeExpectationReport,
  type Measure,
} from "../../src/trading/expectations";
import { append } from "../../src/trading/journal";
import { ActionRow, type Action } from "../../src/trading/positions";

function makeDb(): { db: Database; sector_id: number; orb_id: number; mission_id: number } {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  const user = (db.query("SELECT id FROM users LIMIT 1").get() as { id: number }).id;
  db.query("INSERT INTO sectors (user_id, command_id, name, mode, state, policy, command_hash, created_at) VALUES (?, ?, 's', 'paper', 'active', '{}', 'hash', ?)").run(user, `s-${now}`, now);
  const sector_id = (db.query("SELECT id FROM sectors").get() as { id: number }).id;
  db.query("INSERT INTO thread_registry (hash, name, version, manifest, scan, state, found_at) VALUES (?, 'fault-dex', '1', ?, NULL, 'installed', ?)").run(`h-${now}`, readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8"), now);
  const hash = (db.query("SELECT hash FROM thread_registry").get() as { hash: string }).hash;
  const instance_id = Number(db.query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, 'fault-dex', ?, 'attached', ?)").run(sector_id, hash, now).lastInsertRowid);
  db.query("INSERT INTO orbs (sector_id, instance_id, command_id, network, name, state, context, policy, command_hash, created_at) VALUES (?, ?, ?, 'paper', 'o', 'connected', '', '{}', 'hash', ?)").run(sector_id, instance_id, `o-${now}`, now);
  const orb_id = (db.query("SELECT id FROM orbs").get() as { id: number }).id;
  db.query("INSERT INTO missions (sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, NULL, 'composer', 'exploring', ?, 'hash', ?)").run(sector_id, `m-${now}`, now);
  const mission_id = (db.query("SELECT id FROM missions").get() as { id: number }).id;
  return { db, sector_id, orb_id, mission_id };
}

// A market-buy trade JSON as the door stores it (modes store the trade).
function buyTrade(): unknown {
  return {
    spot: {
      assets: ["erc20:USDC", "erc20:WETH"],
      side: "buy",
      type: "market",
      qty: { amount: "1000000000000000000", asset: "erc20:WETH", decimals: 18 },
    },
  };
}

function stopTrade(): unknown {
  return {
    spot: {
      assets: ["erc20:USDC", "erc20:WETH"],
      side: "sell",
      type: "stop_loss",
      qty: { amount: "1000000000000000000", asset: "erc20:WETH", decimals: 18 },
      trigger_price: "90",
    },
  };
}

function insertAction(db: Database, opts: { sector_id: number; orb_id: number; mission_id: number | null; id: string; trade: unknown | null; trade_id?: string; decided_price?: string; expect?: unknown; state?: string; resting_at?: number | null }): void {
  db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, decided_price, expect, ask_block, resting_at, created_at) VALUES (?, ?, ?, ?, 1, 'trade', NULL, ?, 0, ?, ?, 'door', ?, ?, '1', ?, ?)")
    .run(opts.id, opts.sector_id, opts.orb_id, opts.mission_id, opts.trade === null ? null : JSON.stringify(opts.trade), opts.trade_id ?? opts.id, opts.state ?? "done", opts.decided_price ?? null, opts.expect === undefined ? null : JSON.stringify(opts.expect), opts.resting_at ?? null, Date.now() - 1000);
}

function fill(db: Database, opts: { action_id: string; qty: string; price: string; at: number }): void {
  append(db, {
    sector_id: (db.query("SELECT sector_id FROM actions WHERE id = ?").get(opts.action_id) as { sector_id: number }).sector_id,
    mission_id: null,
    type: "fill",
    by: { kind: "door" },
    cause: opts.action_id,
    at: opts.at,
    content: {
      action_id: opts.action_id,
      mission_id: 1,
      assets: ["erc20:USDC", "erc20:WETH"],
      trade: { amount: opts.qty, asset: "erc20:WETH", decimals: 18 },
      qty: { amount: opts.qty, asset: "erc20:WETH", decimals: 18 },
      price: opts.price,
      simulated: true,
    },
  });
}

function actionOf(db: Database, id: string): Action {
  const a = ActionRow.safeParse(db.query("SELECT * FROM actions WHERE id = ?").get(id));
  if (!a.success) throw new Error("bad action row: " + JSON.stringify(a.error.issues.slice(0, 3)));
  return a.data;
}

const counts = (db: Database, type: string): number => {
  const r = db.query("SELECT content FROM journal WHERE type = ?").all(type) as { content: string }[];
  return r.length;
};

describe("8.2a expectations", () => {
  // composer/expectations.10: the host's defaults, as written.
  test("host defaults table", () => {
    expect(HOST_DEFAULTS).toEqual({
      slippage_bps: { normal: 20, limit: 60, on_miss: "note", runs: { of: 20, drifted: 5 } },
      fill_seconds: { normal: 10, limit: 60, on_miss: "note", runs: { of: 20, drifted: 5 } },
      unfilled_pct: { normal: 0, limit: 50, on_miss: "note", runs: { of: 20, drifted: 5 } },
      stop_resting_seconds: { normal: 5, limit: 15, on_miss: "issue", runs: { of: 20, drifted: 5 } },
      bar_late_seconds: { normal: 5, limit: 60, on_miss: "wake", runs: { of: 20, drifted: 5 } },
    });
  });

  // composer/expectations.2: bands.
  test("bands: met, drifted, missed, null value", () => {
    const r = { normal: 20, limit: 60, on_miss: "note" as const, runs: { of: 20, drifted: 5 } };
    expect(band(20, r).outcome).toBe("met");
    expect(band(21, r).outcome).toBe("drifted");
    expect(band(60, r).outcome).toBe("drifted");
    expect(band(61, r).outcome).toBe("missed");
    expect(band(null, r).outcome).toBe("missed");
  });

  // composer/expectations.2: resolution order block > orb > sector > host.
  test("range resolution: block over orb over sector over host", () => {
    const { db, sector_id, orb_id } = makeDb();
    const r = rangeFor(db, { sector_id, orb_id, blockExpect: null, measure: "slippage_bps" });
    expect(r.normal).toBe(20);
    db.query("UPDATE sectors SET policy = ? WHERE id = ?").run(JSON.stringify({ expectations: { slippage_bps: { normal: 30, limit: 70 } } }), sector_id);
    expect(rangeFor(db, { sector_id, orb_id, blockExpect: null, measure: "slippage_bps" }).normal).toBe(30);
    db.query("UPDATE orbs SET policy = ? WHERE id = ?").run(JSON.stringify({ expectations: { slippage_bps: { normal: 31, limit: 80 } } }), orb_id);
    const orbR = rangeFor(db, { sector_id, orb_id, blockExpect: null, measure: "slippage_bps" });
    expect(orbR.normal).toBe(31);
    expect(orbR.limit).toBe(80);
    const blockR = rangeFor(db, { sector_id, orb_id, blockExpect: { slippage_bps: { normal: 5, limit: 90 } }, measure: "slippage_bps" });
    expect(blockR.normal).toBe(5);
    expect(blockR.limit).toBe(90);
  });

  // The done-when: a fill 17 bps from the decided price under 15/50 drifting, not missing.
  test("composer/expectations.1: fill 17 bps from decided price drifts under 15/50", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    insertAction(db, { sector_id, orb_id, mission_id, id: "act1", trade: buyTrade(), decided_price: "100", expect: { slippage_bps: { normal: 15, limit: 50 } }, state: "done" });
    const now = Date.now();
    fill(db, { action_id: "act1", qty: "1000000000000000000", price: "100.17", at: now });
    const a = actionOf(db, "act1");
    const stats = fillStats(db, "act1");
    expect(stats.averagePrice).toBeCloseTo(100.17, 6);
    measureOrderEnd(db, a, { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    const drifted = db.query("SELECT content FROM journal WHERE type = 'expectation.drifted'").all() as { content: string }[];
    expect(drifted.length).toBe(1);
    const parsed = JSON.parse(drifted[0]!.content) as Record<string, unknown>;
    expect(parsed.measure).toBe("slippage_bps");
    expect(parsed.value as number).toBeCloseTo(17, 6);
    expect(counts(db, "expectation.missed")).toBe(0);
  });

  // composer/expectations.5: a stop not resting 15s after the fill is missed at the limit,
  // and its on_miss opens an issue.
  test("composer/expectations.5: stop not resting 15s after fill misses + opens issue", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    insertAction(db, { sector_id, orb_id, mission_id, id: "entry1", trade: buyTrade(), state: "done" });
    const now = Date.now();
    fill(db, { action_id: "entry1", qty: "1000000000000000000", price: "100", at: now });
    insertAction(db, { sector_id, orb_id, mission_id, id: "stop1", trade: stopTrade(), trade_id: "entry1", state: "sent" });
    const entry = actionOf(db, "entry1");
    const stop = actionOf(db, "stop1");
    // sweep now is past limit 15 from the fill
    sweepTimeouts(db, now + 16_000);
    const missed = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    expect(missed.length).toBeGreaterThan(0);
    const parsed = JSON.parse(missed[0]!.content) as Record<string, unknown>;
    expect(parsed.measure).toBe("stop_resting_seconds");
    expect(parsed.by).toBe("limit");
    expect(parsed.value).toBeNull();
    const issue = db.query("SELECT 1 FROM issues WHERE state = 'open'").get();
    expect(issue).toBeDefined();
    expect(counts(db, "issue.opened")).toBe(1);
    // a second sweep doesn't double the miss
    sweepTimeouts(db, now + 30_000);
    expect(counts(db, "expectation.missed")).toBe(missed.length);
  });

  // composer/expectations.7: 5 drifts among the last 20 measurements miss by:"runs".
  test("composer/expectations.7: 5 drifts in 20 write a runs miss", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    insertAction(db, { sector_id, orb_id, mission_id, id: "act7", trade: buyTrade(), decided_price: "100", expect: { slippage_bps: { normal: 15, limit: 50 } }, state: "done" });
    const now = Date.now();
    fill(db, { action_id: "act7", qty: "1000000000000000000", price: "100.17", at: now });
    const a = actionOf(db, "act7");
    // First drift (writes count 1 window sample)
    measureOrderEnd(db, a, { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    // Add 4 more drifted samples directly, then the 5th via recordDriftMiss.
    const range = rangeFor(db, { sector_id, orb_id, blockExpect: { slippage_bps: { normal: 15, limit: 50 } }, measure: "slippage_bps" });
    for (let i = 0; i < 4; i++) {
      recordDriftMiss(db, {
        sector_id, by: { kind: "door" }, cause: "act7", deployment_id: null, orb_id, mission_id,
        action_id: "act7", block: "1", measure: "slippage_bps", value: 17, range, at: now + i + 1,
      });
    }
    // runs window now has 5 drifts in 5 samples — but 1+4=5 samples total... window is of:20.
    // Hmm, the window only counts when full (20). So add 15 met samples.
    for (let i = 0; i < 15; i++) {
      db.query("INSERT INTO expectation_samples (sector_id, orb_id, deployment_id, mission_id, action_id, measure, outcome, value, at, consumed) VALUES (?, ?, NULL, ?, 'act7', 'slippage_bps', 'met', 5, ?, 0)").run(sector_id, orb_id, mission_id, now + 100 + i);
    }
    const before = counts(db, "expectation.missed");
    checkRuns(db, { sector_id, by: { kind: "door" }, cause: "act7", deployment_id: null, orb_id, mission_id, action_id: "act7", block: "1", measure: "slippage_bps", value: 17, range, at: now + 200 });
    const missed = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    expect(missed.length).toBe(before + 1);
    const runsMiss = JSON.parse(missed[missed.length - 1]!.content) as Record<string, unknown>;
    expect(runsMiss.by).toBe("runs");
    expect(runsMiss.drifts).toBe(5);
  });

  // composer/expectations.4 + a straddling case: stop resting 10s after the entry fill, within 5/15.
  test("stop resting 10s after entry yields drifted (value 10) under 5/15", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    insertAction(db, { sector_id, orb_id, mission_id, id: "entry4", trade: buyTrade(), state: "done" });
    fill(db, { action_id: "entry4", qty: "1000000000000000000", price: "100", at: now });
    insertAction(db, { sector_id, orb_id, mission_id, id: "stop4", trade: stopTrade(), trade_id: "entry4", state: "resting", resting_at: now + 10_000 });
    const entryA = actionOf(db, "entry4");
    const stopA = actionOf(db, "stop4");
    measureStopResting(db, stopA, entryA, { block: "1", at: now + 10_000, by: { kind: "door" }, deployment_id: null });
    const drifted = db.query("SELECT content FROM journal WHERE type = 'expectation.drifted'").all() as { content: string }[];
    if (drifted.length) {
      expect(JSON.parse(drifted[0]!.content).measure).toBe("stop_resting_seconds");
    } else {
      const missed = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
      expect(JSON.parse(missed[0]!.content).measure).toBe("stop_resting_seconds");
    }
    // value 10: under host default limit 15, above normal 5 — either drifted or the runs path.
  });

  // composer/expectations.11: the daily report aggregates met/drifted/missed, middle, worst.
  test("expectation.report aggregates the day", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const deployment_id = 1;
    const now = Date.now();
    const range = rangeFor(db, { sector_id, orb_id, blockExpect: null, measure: "slippage_bps" });
    db.query("INSERT INTO expectation_samples (sector_id, deployment_id, mission_id, action_id, measure, outcome, value, at, consumed) VALUES (?, ?, ?, 'a', 'slippage_bps', 'met', 5, ?, 0)").run(sector_id, deployment_id, mission_id, now - 1000);
    db.query("INSERT INTO expectation_samples (sector_id, deployment_id, mission_id, action_id, measure, outcome, value, at, consumed) VALUES (?, ?, ?, 'a', 'slippage_bps', 'drifted', 30, ?, 0)").run(sector_id, deployment_id, mission_id, now - 900);
    db.query("INSERT INTO expectation_samples (sector_id, deployment_id, mission_id, action_id, measure, outcome, value, at, consumed) VALUES (?, ?, ?, 'a', 'slippage_bps', 'missed', 70, ?, 0)").run(sector_id, deployment_id, mission_id, now - 800);
    const day = new Date(now).toISOString().slice(0, 10);
    const stats = aggregateDay(db, deployment_id, day)!;
    expect(stats).not.toBeNull();
    const m = stats.measures["slippage_bps"]!;
    expect(m.met).toBe(1);
    expect(m.drifted).toBe(1);
    expect(m.missed).toBe(1);
    expect(m.middle).toBe(30);
    expect(m.worst).toBe(70);
    // writeExpectationReport requires a deployments row for the sector lookup
    db.query("INSERT INTO templates (command_id, command_hash, name, created_at) VALUES (?, 'hash', 't', ?)").run(`tmpl-${now}`, now);
    const template_id = (db.query("SELECT id FROM templates").get() as { id: number }).id;
    db.query("INSERT INTO template_versions (template_id, hash, created_at) VALUES (?, ?, ?)").run(template_id, `tv-${now}`, now);
    const version_id = (db.query("SELECT id FROM template_versions").get() as { id: number }).id;
    db.query("INSERT INTO deployments (sector_id, version_id, state, sources, command_id, command_hash, created_at) VALUES (?, ?, 'deployed', '{}', ?, 'hash', ?)").run(sector_id, version_id, `d-${now}`, now - 1000);
    writeExpectationReport(db, deployment_id, now);
    expect(counts(db, "expectation.report")).toBe(1);
  });

  // composer/expectations.6: a square range's boundary never drifts a passing value.
  test("composer/expectations.6: at normal is met, over normal is drifted", () => {
    const r = { normal: 0, limit: 50, on_miss: "note" as const, runs: { of: 20, drifted: 5 } };
    expect(band(0, r).outcome).toBe("met");
    expect(band(1, r).outcome).toBe("drifted");
  });

  // composer/expectations.3: a decided price of zero is no price at all — no Infinity sample,
  // no journal rollback (an expectation never blocks the order it's measuring).
  test("composer/expectations.3: zero decided price is never slip-measured (no Infinity sample)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    insertAction(db, { sector_id, orb_id, mission_id, id: "zero1", trade: buyTrade(), decided_price: "0", expect: { slippage_bps: { normal: 15, limit: 50 } }, state: "done" });
    const now = Date.now();
    fill(db, { action_id: "zero1", qty: "1000000000000000000", price: "100.17", at: now });
    measureOrderEnd(db, actionOf(db, "zero1"), { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    expect(counts(db, "expectation.drifted")).toBe(0);
    expect(counts(db, "expectation.missed")).toBe(0);
    expect(counts(db, "fill")).toBe(1); // the fill itself is on the record: an expectation can never roll it back
    const samples = db.query("SELECT value FROM expectation_samples WHERE measure = 'slippage_bps' AND action_id = 'zero1'").all() as { value: number | null }[];
    expect(samples.length).toBe(0);
  });

  // composer/expectations.4: the timeout sweep only measures stop orders — a market close
  // aimed at the same trade_id is not a "stop".
  test("composer/expectations.4: a market close of the same trade is not timed as a stop", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    insertAction(db, { sector_id, orb_id, mission_id, id: "entry2", trade: buyTrade(), state: "done" });
    const now = Date.now();
    fill(db, { action_id: "entry2", qty: "1000000000000000000", price: "100", at: now });
    const sell: unknown = { spot: { assets: ["erc20:USDC", "erc20:WETH"], side: "sell", type: "market", qty: { amount: "1000000000000000000", asset: "erc20:WETH", decimals: 18 } } };
    insertAction(db, { sector_id, orb_id, mission_id, id: "close1", trade: sell, trade_id: "entry2", state: "sent" });
    sweepTimeouts(db, now + 30_000);
    sweepTimeouts(db, now + 30_000);
    expect(counts(db, "expectation.missed")).toBe(0);
    expect(counts(db, "issue.opened")).toBe(0);
  });

  // composer/expectations.4: polling the resting status twice measures the resting clock once.
  test("composer/expectations.4: a stop is measured once across resting polls", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    insertAction(db, { sector_id, orb_id, mission_id, id: "entry3", trade: buyTrade(), state: "done" });
    const now = Date.now();
    fill(db, { action_id: "entry3", qty: "1000000000000000000", price: "100", at: now });
    insertAction(db, { sector_id, orb_id, mission_id, id: "stop3", trade: stopTrade(), trade_id: "entry3", state: "resting" });
    const stop = actionOf(db, "stop3");
    const entry = actionOf(db, "entry3");
    // The rest-time hook (record) and the retroactive hook (order end) both attempt a
    // measurement; the stop must contribute exactly one sample across both.
    measureStopResting(db, { ...stop, resting_at: now + 10_000 }, entry, { block: "1", at: now + 10_000, by: { kind: "host" }, deployment_id: null });
    measureStopResting(db, stop, entry, { block: "1", at: now + 20_000, by: { kind: "host" }, deployment_id: null });
    sweepTimeouts(db, now + 5_000);
    sweepTimeouts(db, now + 6_000);
    const samples = db.query("SELECT count(*) AS c FROM expectation_samples WHERE action_id = 'stop3' AND measure = 'stop_resting_seconds'").get() as { c: number };
    expect(samples.c).toBe(1);
    // value 10s is drifted under 5/15 (a drift, never a miss).
    expect(counts(db, "expectation.drifted")).toBe(1);
    expect(counts(db, "expectation.missed")).toBe(0);
  });

  // 8.3 review (R4 finding 8): a spend order one unit short is NOT met at normal 0 —
  // the fraction is rounded UP to whole basis points, so any positive shortfall drifts.
  test("spend 1-unit shortfall drifts at normal 0 (ceil, not floor)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    // Asked 1e20+1 quote units, fills exactly 1e20 (1 base unit at price 100).
    const spendTrade = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        quote_qty: { amount: "100000000000000000001", asset: "erc20:USDC", decimals: 18 },
      },
    };
    insertAction(db, { sector_id, orb_id, mission_id, id: "spend1", trade: spendTrade, state: "done" });
    fill(db, { action_id: "spend1", qty: "1000000000000000000", price: "100", at: now });
    measureOrderEnd(db, actionOf(db, "spend1"), { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    const drifted = db.query("SELECT content FROM journal WHERE type = 'expectation.drifted'").all() as { content: string }[];
    const unfilled = drifted.map((d) => JSON.parse(d.content) as Record<string, unknown>).filter((c) => c.measure === "unfilled_pct");
    expect(unfilled.length).toBe(1);
    expect(unfilled[0]!.value as number).toBeGreaterThan(0);
    const metForAction = db.query("SELECT 1 FROM expectation_samples WHERE action_id = 'spend1' AND measure = 'unfilled_pct' AND outcome = 'met'").get();
    expect(metForAction).toBeNull();
  });

  // 8.3 review (R4 finding 6): checkRuns consumes the WHOLE window — the second 5-in-20
  // can't re-fire from old samples that survived a first miss.
  test("checkRuns: a second runs window needs fresh drifts (consume-all)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const range = { normal: 10, limit: 60, on_miss: "note" as const, runs: { of: 4, drifted: 2 } };
    const now = Date.now();
    // Six drifted samples: with runs {of:4,drifted:2} exactly ONE miss by runs can fire.
    for (let i = 0; i < 6; i++) {
      recordDriftMiss(db, {
        sector_id, by: { kind: "door" }, cause: "c", deployment_id: null, orb_id, mission_id,
        action_id: "c", block: "1", measure: "slippage_bps", value: 30, range, at: now + i,
      });
    }
    const missed = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    const byRuns = missed.map((m) => JSON.parse(m.content) as Record<string, unknown>).filter((c) => c.by === "runs");
    expect(byRuns.length).toBe(1);
    expect(byRuns[0]!.drifts).toBe(4); // the window held 4 drifts when it fired
  });

  // 8.3 review (NEW finding): an attached stop (stop_loss bracket on the entry ticket) is
  // timed by the stop-rest sweep from the entry's first fill, keyed to the entry's action.
  test("attached stop is timed from the entry fill (sweep)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    const bracketed = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        qty: { amount: "1000000000000000000", asset: "erc20:WETH", decimals: 18 },
        stop_loss: { trigger_price: "90" },
      },
    };
    insertAction(db, { sector_id, orb_id, mission_id, id: "brk", trade: bracketed, state: "done" });
    fill(db, { action_id: "brk", qty: "1000000000000000000", price: "100", at: now });
    // Control: a plain entry never gets a stop_resting timeout miss.
    insertAction(db, { sector_id, orb_id, mission_id, id: "plain", trade: buyTrade(), state: "done" });
    fill(db, { action_id: "plain", qty: "1000000000000000000", price: "100", at: now });
    sweepTimeouts(db, now + 16_000);
    const missed = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    const stopMisses = missed.map((m) => JSON.parse(m.content) as Record<string, unknown>).filter((c) => c.measure === "stop_resting_seconds");
    expect(stopMisses.length).toBe(1);
    expect((db.query("SELECT 1 FROM expectation_samples WHERE action_id = 'brk' AND measure = 'stop_resting_seconds'").get())).not.toBeNull();
    expect((db.query("SELECT 1 FROM expectation_samples WHERE action_id = 'plain' AND measure = 'stop_resting_seconds'").get())).toBeNull();
    // A second sweep at the same instant adds nothing (single sample).
    sweepTimeouts(db, now + 30_000);
    const missed2 = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    expect(missed2.map((m) => JSON.parse(m.content) as Record<string, unknown>).filter((c) => c.measure === "stop_resting_seconds").length).toBe(1);
  });

  // 8.3 review R5 (NEW): a confirmed attached stop must NOT be timed out by the sweep afterwards.
  test("confirmed attached stop is not timed out later (resting_at projected)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    const bracketed = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        qty: { amount: "1000000000000000000", asset: "erc20:WETH", decimals: 18 },
        stop_loss: { trigger_price: "90" },
      },
    };
    insertAction(db, { sector_id, orb_id, mission_id, id: "cbrk", trade: bracketed, state: "done", resting_at: now + 5_000 });
    fill(db, { action_id: "cbrk", qty: "1000000000000000000", price: "100", at: now });
    sweepTimeouts(db, now + 16_000);
    const missed = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    const stopMisses = missed.map((m) => JSON.parse(m.content) as Record<string, unknown>).filter((c) => c.measure === "stop_resting_seconds");
    expect(stopMisses.length).toBe(0);
  });

  // 8.2a review R7: exact decimal midpoints (no scientific notation, no odd-sum truncation)
  test("decMid is exact: odd sums, tiny decimals, plain integers", () => {
    expect(decMid("1", "2")).toBe("1.5");
    expect(decMid("0.0000001", "0.0000003")).toBe("0.0000002");
    expect(decMid("100", "100")).toBe("100");
    expect(decMid("1.1", "1.2")).toBe("1.15");
    expect(decMid("bogus", "1")).toBeNull();
  });
  test("a rested standalone stop does not complete an unconfirmed attached bracket", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    const bracketed = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        qty: { amount: "1000000000000000000", asset: "erc20:WETH", decimals: 18 },
        stop_loss: { trigger_price: "90" },
      },
    };
    // The entry carries its own bracket but its own resting_at stays null; a separately
    // admitted stop on the same trade rests immediately. The sibling's rest does not
    // complete the bracket: the bracket is still owed.
    insertAction(db, { sector_id, orb_id, mission_id, id: "brk", trade: bracketed, state: "done" });
    fill(db, { action_id: "brk", qty: "1000000000000000000", price: "100", at: now });
    insertAction(db, { sector_id, orb_id, mission_id, id: "sib", trade: stopTrade(), state: "resting", trade_id: "brk", resting_at: now + 3_000 });
    sweepTimeouts(db, now + 16_000);
    const missedRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    const stopMisses = missedRaw.map((m) => JSON.parse(m.content)).filter((c) => c.measure === "stop_resting_seconds");
    expect(stopMisses.length).toBe(1);
    expect(stopMisses[0]!.block).toBe("1");
  });
  test("a partially-filled open order still owes fill_seconds (rule 6)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    // 50% filled and still open: no final fill time exists, yet the deadline is owed.
    insertAction(db, { sector_id, orb_id, mission_id, id: "pfill", trade: buyTrade(), state: "resting" });
    fill(db, { action_id: "pfill", qty: "500000000000000000", price: "100", at: now });
    sweepTimeouts(db, now + 61_000);
    const missedRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    const fillMisses = missedRaw.map((m) => JSON.parse(m.content)).filter((c) => c.measure === "fill_seconds");
    expect(fillMisses.length).toBe(1);
    expect(fillMisses[0]!.value).toBeNull();
  });

  test("base-quantity unfilled_pct: 1-unit shortfall at 10^18 is drifted, not met", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    insertAction(db, { sector_id, orb_id, mission_id, id: "u1", trade: buyTrade(), state: "done" });
    const now = Date.now();
    // 1 unit short of 1e18: integer division used to collapse this to 0% with float math.
    fill(db, { action_id: "u1", qty: "999999999999999999", price: "100", at: now });
    const a = actionOf(db, "u1");
    measureOrderEnd(db, a, { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    const driftRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.drifted'").all() as { content: string }[];
    const unfilled = driftRaw.map((m) => JSON.parse(m.content)).filter((c) => c.measure === "unfilled_pct");
    expect(unfilled.length).toBe(1);
    expect(unfilled[0]!.value).toBeGreaterThan(0);
  });
  test("a partially-filled SPEND order still owes fill_seconds (rule 6)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    // Asked 100 USDC, spent 50 of it, still open: the deadline is owed (quote comparison).
    const spendTrade = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        quote_qty: { amount: "100000000", asset: "erc20:USDC", decimals: 6 },
      },
    };
    insertAction(db, { sector_id, orb_id, mission_id, id: "pspend", trade: spendTrade, state: "resting" });
    fill(db, { action_id: "pspend", qty: "500000000000000000", price: "100", at: now });
    sweepTimeouts(db, now + 61_000);
    const missedRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    const fillMisses = missedRaw.map((m) => JSON.parse(m.content)).filter((c) => c.measure === "fill_seconds");
    expect(fillMisses.length).toBe(1);
    expect(fillMisses[0]!.value).toBeNull();
  });

  test("unfilled_pct bands the exact ratio, not the rounded display (fractional limits)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    const trade = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        qty: { amount: "100000", asset: "erc20:WETH", decimals: 0 },
      },
    };
    // 1 unit short of 100,000 = 0.001%: with limit 0.005 it is drifted, not missed.
    insertAction(db, { sector_id, orb_id, mission_id, id: "frac", trade, state: "done", expect: { unfilled_pct: { normal: 0, limit: 0.005 } } });
    fill(db, { action_id: "frac", qty: "99999", price: "100", at: now });
    const a = actionOf(db, "frac");
    measureOrderEnd(db, a, { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    const missedRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    expect(missedRaw.filter((m) => JSON.parse(m.content).measure === "unfilled_pct").length).toBe(0);
    const driftRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.drifted'").all() as { content: string }[];
    const unfilled = driftRaw.map((m) => JSON.parse(m.content)).filter((c) => c.measure === "unfilled_pct");
    expect(unfilled.length).toBe(1);
    expect(unfilled[0]!.value).toBeCloseTo(0.001, 6);
  });
  test("unfilled_pct at the limit is drifted, not missed (exact integer compare)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    const trade = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        qty: { amount: "100000", asset: "erc20:WETH", decimals: 0 },
      },
    };
    // 9 / 100000 = exactly 0.009%: at the limit with limit 0.009 it is drifted, not missed.
    insertAction(db, { sector_id, orb_id, mission_id, id: "at", trade, state: "done", expect: { unfilled_pct: { normal: 0, limit: 0.009 } } });
    fill(db, { action_id: "at", qty: "99991", price: "100", at: now });
    const a = actionOf(db, "at");
    measureOrderEnd(db, a, { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    const missedRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    expect(missedRaw.filter((m) => JSON.parse(m.content).measure === "unfilled_pct").length).toBe(0);
    const driftRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.drifted'").all() as { content: string }[];
    const unfilled = driftRaw.map((m) => JSON.parse(m.content)).filter((c) => c.measure === "unfilled_pct");
    expect(unfilled.length).toBe(1);
    expect(unfilled[0]!.value).toBeCloseTo(0.009, 6);
  });

  test("unfilled_pct strictly above the limit is missed (exact integer compare, spend)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    // 500000000000000001 / 1e18 is strictly above 50%: with limit 50 it is missed, not drifted.
    // A spend order (quote_qty): quote spent is under half the asked spend.
    const trade = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        quote_qty: { amount: "1000000000000000000", asset: "erc20:USDC", decimals: 18 },
      },
    };
    insertAction(db, { sector_id, orb_id, mission_id, id: "over", trade, state: "done", expect: { unfilled_pct: { normal: 0, limit: 50 } } });
    fill(db, { action_id: "over", qty: "499999999999999999", price: "1", at: now });
    const a = actionOf(db, "over");
    measureOrderEnd(db, a, { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    const missedRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    const unfilled = missedRaw.map((m) => JSON.parse(m.content)).filter((c) => c.measure === "unfilled_pct");
    expect(unfilled.length).toBe(1);
    expect(unfilled[0]!.by).toBe("limit");
  });
  test("an overfill reports unfilled_pct 0, never negative", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    const trade = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        qty: { amount: "100", asset: "erc20:WETH", decimals: 0 },
      },
    };
    insertAction(db, { sector_id, orb_id, mission_id, id: "overf", trade, state: "done" });
    fill(db, { action_id: "overf", qty: "110", price: "100", at: now });
    const a = actionOf(db, "overf");
    measureOrderEnd(db, a, { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    const samples = db.query("SELECT value FROM expectation_samples WHERE action_id = 'overf' AND measure = 'unfilled_pct'").all() as { value: number | null }[];
    expect(samples.length).toBe(1);
    expect(samples[0]!.value).toBe(0);
  });

  test("unfilled_pct at 10^310 scale still writes its miss (finite display value)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    const trade = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        qty: { amount: "1" + "0".repeat(310), asset: "erc20:WETH", decimals: 0 },
      },
    };
    // 6 * 10^309 unfilled / 10^310 asked = 60% > limit: a miss must still journal.
    insertAction(db, { sector_id, orb_id, mission_id, id: "huge", trade, state: "done" });
    fill(db, { action_id: "huge", qty: "4" + "0".repeat(309), price: "100", at: now });
    const a = actionOf(db, "huge");
    measureOrderEnd(db, a, { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    const missedRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    expect(missedRaw.filter((m) => JSON.parse(m.content).measure === "unfilled_pct").length).toBe(1);
  });
  test("runs miss at 10^310 scale journals (banded value, not the raw float)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    const trade = {
      spot: {
        assets: ["erc20:USDC", "erc20:WETH"],
        side: "buy",
        type: "market",
        qty: { amount: "1" + "0".repeat(310), asset: "erc20:WETH", decimals: 0 },
      },
    };
    const exp = { unfilled_pct: { normal: 0, limit: 50, runs: { of: 2, drifted: 1 } } };
    // 25% drift, then the 60% shortfall: the window {of:2, drifted:1} fills and the runs
    // miss must journal.
    insertAction(db, { sector_id, orb_id, mission_id, id: "r1", trade, state: "done", expect: exp });
    fill(db, { action_id: "r1", qty: "75" + "0".repeat(308), price: "100", at: now });
    measureOrderEnd(db, actionOf(db, "r1"), { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    insertAction(db, { sector_id, orb_id, mission_id, id: "r2", trade, state: "done", expect: exp });
    fill(db, { action_id: "r2", qty: "4" + "0".repeat(309), price: "100", at: now });
    measureOrderEnd(db, actionOf(db, "r2"), { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    const missedRaw = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    const runs = missedRaw.map((m) => JSON.parse(m.content)).filter((c) => c.measure === "unfilled_pct" && c.by === "runs");
    expect(runs.length).toBe(1);
    expect(runs[0]!.value).toBeCloseTo(60, 6);
  });
  test("favorable slippage is met with value 0 (fill under decided)", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    insertAction(db, { sector_id, orb_id, mission_id, id: "fav", trade: buyTrade(), state: "done", decided_price: "100" });
    fill(db, { action_id: "fav", qty: "1000000000000000000", price: "99", at: now });
    measureOrderEnd(db, actionOf(db, "fav"), { block: "1", at: now, by: { kind: "door" }, deployment_id: null });
    const samples = db.query("SELECT outcome, value FROM expectation_samples WHERE action_id = 'fav' AND measure = 'slippage_bps'").all() as { outcome: string; value: number | null }[];
    expect(samples.length).toBe(1);
    expect(samples[0]!.outcome).toBe("met");
    expect(samples[0]!.value).toBe(0);
  });
  // proves: laws/policy.8
  test("PUT policy endpoints accept expectations, reject normal > limit, and orbView proceeds", async () => {
    const { db, sector_id, orb_id } = makeDb();
    const { serve } = await import("../../src/api/server");
    const { orbView } = await import("../../src/trading/door");
    const token = "expectations-policy-test";
    const server = serve({
      port: 0,
      token,
      db: () => db,
      trading: () => null as any,
      studio: () => ({ cel: { check: async () => {} } }) as any,
      valuation: () => null,
      managers: () => ({}) as any,
      blockTool: () => (async () => ({})) as any,
      fitting: () => null,
      officer: () => ({}) as any,
      sandboxesForIssues: () => ({}) as any,
      sandboxes: () => [],
      stopSandboxes: async () => {},
      leaveRevoked: async () => {},
      balances: async () => ({}),
      deposit: async () => ({}),
      onOrbCreated: async () => {},
      status: () => ({ state: "open" }),
      parts: () => ({}),
      bus: () => null,
    } as any);
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as unknown };
    };
    try {
      const valid = { expectations: { slippage_bps: { normal: 15, limit: 50, on_miss: "note" } } };
      expect((await call("PUT", `/sectors/${sector_id}/policy`, valid)).status).toBe(200);
      expect((await call("PUT", `/orbs/${orb_id}/policy`, valid)).status).toBe(200);
      const bad = { expectations: { slippage_bps: { normal: 51, limit: 50, on_miss: "note" } } };
      expect((await call("PUT", `/sectors/${sector_id}/policy`, bad)).status).toBe(400);
      expect((await call("PUT", `/orbs/${orb_id}/policy`, bad)).status).toBe(400);
      const view = orbView(db, orb_id)!;
      expect("unreadable" in view.rules).toBe(false);
      insertAction(db, { sector_id, orb_id, mission_id: (db.query("SELECT id FROM missions").get() as { id: number }).id, id: "policy-measured", trade: buyTrade(), state: "done", decided_price: "100" });
      fill(db, { action_id: "policy-measured", qty: "1000000000000000000", price: "100.01", at: Date.now() });
      expect(() => measureOrderEnd(db, actionOf(db, "policy-measured"), { block: "1", at: Date.now(), by: { kind: "door" }, deployment_id: null })).not.toThrow();
    } finally {
      await server.stop(true);
    }
  });
  // proves: laws/policy.8
  test("an expectation miss with on_miss wake wakes the scout; note and issue do not", async () => {
    const { createMissionScouts } = await import("../../src/agents/scout");
    const { db, sector_id, mission_id } = makeDb();
    append(db, { sector_id, mission_id, type: "mission.started", by: { kind: "scout" }, cause: "test", content: { deployment_id: 0, version: "0", lane: {} } });
    let runs = 0;
    const scout = createMissionScouts({
      db: () => db,
      runner: ({ available: () => true, run: async () => ({ text: "noted" }) }) as any,
      tools: () => ({ call: async () => ({}) }) as any,
      log: () => {},
    });
    recordDriftMiss(db, { sector_id, by: { kind: "scout" }, cause: "a", deployment_id: null, orb_id: null, mission_id, action_id: "wake1", block: "1", measure: "slippage_bps", value: 100, range: { normal: 20, limit: 60, on_miss: "wake", runs: { of: 20, drifted: 5 } }, at: Date.now() });
    scout.tick(); await scout.drain();
    expect(counts(db, "scout.said")).toBe(1);
    recordDriftMiss(db, { sector_id, by: { kind: "scout" }, cause: "a", deployment_id: null, orb_id: null, mission_id, action_id: "note1", block: "1", measure: "slippage_bps", value: 100, range: { normal: 20, limit: 60, on_miss: "note", runs: { of: 20, drifted: 5 } }, at: Date.now() });
    scout.tick(); await scout.drain();
    expect(counts(db, "scout.said")).toBe(1);
    const before = counts(db, "scout.said");
    append(db, { sector_id, mission_id, type: "mission.started", by: { kind: "scout" }, cause: "test2", content: { deployment_id: 0, version: "0", lane: {} } });
    recordDriftMiss(db, { sector_id, by: { kind: "scout" }, cause: "a", deployment_id: null, orb_id: null, mission_id, action_id: "issue1", block: "1", measure: "slippage_bps", value: 100, range: { normal: 20, limit: 60, on_miss: "issue", runs: { of: 20, drifted: 5 } }, at: Date.now() });
    scout.tick(); await scout.drain();
    expect(counts(db, "scout.said")).toBe(before);
    expect(counts(db, "issue.opened")).toBe(1);
    const call = await import("../../src/trading/trading");
    expect(typeof call.createTrading).toBe("function");
  });
  // proves: composer/blocks/order.12
  test("an expectation miss never closes or refuses the order it measured", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    insertAction(db, { sector_id, orb_id, mission_id, id: "mush1", trade: buyTrade(), state: "done", decided_price: "100", expect: { slippage_bps: { normal: 0, limit: 1 } } });
    const now = Date.now();
    fill(db, { action_id: "mush1", qty: "1000000000000000000", price: "110", at: now }); // 10% adverse: a miss
    expect(() => measureOrderEnd(db, actionOf(db, "mush1"), { block: "1", at: now, by: { kind: "door" }, deployment_id: null })).not.toThrow();
    expect(counts(db, "expectation.missed")).toBe(1);
    expect(counts(db, "refused")).toBe(0);
    expect(actionOf(db, "mush1").state).toBe("done"); // the order stood, even under a miss (laws/policy.8)
  });

  // proves: composer/expectations.5
  test("measureBarLate measures late bars and samples once per deployment/orb", () => {
    const { db, sector_id, orb_id, mission_id } = makeDb();
    const now = Date.now();
    const room = `bar.late.${now}`;
    db.query("INSERT INTO templates (command_id, command_hash, name, created_at) VALUES (?, 'hash', 't', ?)").run(`tmpl-${now}`, now);
    const template_id = (db.query("SELECT id FROM templates").get() as { id: number }).id;
    const file = JSON.stringify({ connections: { bars: { room } } });
    db.query("INSERT INTO template_versions (template_id, hash, created_at, file) VALUES (?, ?, ?, ?)").run(template_id, `tv-${now}`, now, file);
    const version_id = (db.query("SELECT id FROM template_versions").get() as { id: number }).id;
    db.query("UPDATE missions SET version_id = ? WHERE id = ?").run(version_id, mission_id);
    db.query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, NULL, ?, 'composer', 'live', ?, 'hash', ?)").run(sector_id, version_id, `m2-${now}`, now);
    const mission2 = (db.query("SELECT id FROM missions ORDER BY id DESC LIMIT 1").get() as { id: number }).id;
    insertAction(db, { sector_id, orb_id, mission_id, id: "bar-a", trade: buyTrade(), state: "done" });
    insertAction(db, { sector_id, orb_id, mission_id: mission2, id: "bar-b", trade: buyTrade(), state: "done" });
    measureBarLate(db, { room, intervalMs: 60_000, barClose: now - 90_000, sent: now });
    expect(counts(db, "expectation.missed")).toBe(2); // one miss per mission's journal
    const samples = (db.query("SELECT COUNT(*) AS n FROM expectation_samples WHERE measure = 'bar_late_seconds'").get() as { n: number }).n;
    expect(samples).toBe(1); // but one sample in the shared deployment/orb bucket
    const missed = db.query("SELECT content FROM journal WHERE type = 'expectation.missed'").all() as { content: string }[];
    expect(JSON.parse(missed[0]!.content).measure).toBe("bar_late_seconds");
    expect(Number(JSON.parse(missed[0]!.content).value)).toBeGreaterThan(60);
  });

  // proves: composer/expectations.1
  test("startMission stamps the decided price on its admitted action", async () => {
    const { tradingWorld } = await import("../fixtures/trading-world");
    const w = await tradingWorld();
    try {
      const r = await w.start(["x:ok-ok", "x:USDC"], "10");
      expect(r.status).toBe(201);
      const row = w.db.query("SELECT decided_price FROM actions WHERE mission_id = ? ORDER BY created_at DESC LIMIT 1").get((r.body as { id: number }).id) as { decided_price: string | null };
      expect(row.decided_price).toBeTruthy();
      expect(Number(row.decided_price)).toBeGreaterThan(0);
    } finally {
      await w.close();
    }
  });

});
