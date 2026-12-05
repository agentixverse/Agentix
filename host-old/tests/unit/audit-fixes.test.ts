import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "../../src/infrastructure/database";
import { append } from "../../src/trading/journal";
import { getAction } from "../../src/trading/positions";
import { measureStopResting, openExpectationIssue, sweepTimeouts } from "../../src/trading/expectations";
import { closeReview, issueView, openIssues, raiseFinding, syncIssues } from "../../src/reflex/adjustments";
import { createComposerManager } from "../../src/composer/manager";
import { createOfficer } from "../../src/agents/compliance";
import type { Runner } from "../../src/agents/runner";

function setupDb() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = 1_700_000_000_000;
  const user = db.query("INSERT INTO users (created_at) VALUES (?) RETURNING id").get(now) as { id: number };
  const sector = db
    .query("INSERT INTO sectors (user_id, name, mode, state, command_id, command_hash, created_at) VALUES (?, 'Paper Trading', 'paper', 'active', 'sec:1', 'sh1', ?) RETURNING id")
    .get(user.id, now) as { id: number };
  const orb = db
    .query("INSERT INTO orbs (sector_id, name, network, state, command_id, command_hash, created_at) VALUES (?, 'Paper Desk', 'paper-net', 'connected', 'orb:1', 'oh1', ?) RETURNING id")
    .get(sector.id, now) as { id: number };
  const mission = db
    .query("INSERT INTO missions (sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 'composer', 'live', 'm:1', 'mh1', ?) RETURNING id")
    .get(sector.id, now) as { id: number };
  return { db, now, user, sector, orb, mission };
}

const BUY_TRADE = JSON.stringify({
  spot: {
    assets: ["paper:sol", "paper:usdc"],
    side: "buy",
    type: "market",
    qty: { asset: "paper:sol", amount: "1000000000", decimals: 9 },
  },
});

const STOP_TRADE = JSON.stringify({
  spot: {
    assets: ["paper:sol", "paper:usdc"],
    side: "sell",
    type: "stop_loss",
    qty: { asset: "paper:sol", amount: "1000000000", decimals: 9 },
    trigger_price: "205.00",
  },
});

describe("Master audit fixes (M23-M30)", () => {
  test("Bug 1: measureStopResting measures initial stop vs entry fill, and trailing replacement stop vs prior cancel", () => {
    const { db, now, sector, orb, mission } = setupDb();
    // 1. Entry filled at t=now
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, usd, trade_id, state, started_by, mismatches, created_at, ask_block)
       VALUES ('entry-1', ?, ?, ?, 0, 'trade', ?, 200000000, 'entry-1', 'done', 'composer', 0, ?, '1.3')`,
    ).run(sector.id, orb.id, mission.id, BUY_TRADE, now - 50);
    append(db, {
      sector_id: sector.id,
      mission_id: mission.id,
      type: "fill",
      by: { kind: "host" },
      cause: "entry-1",
      at: now,
      content: {
        mission_id: mission.id,
        action_id: "entry-1",
        assets: ["paper:sol", "paper:usdc"],
        trade: JSON.parse(BUY_TRADE),
        qty: { asset: "paper:sol", amount: "1000000000", decimals: 9 },
        price: "210.00",
        simulated: true,
      },
    });

    // 2. Initial stop rests 35ms after entry fill -> met
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, usd, trade_id, state, started_by, mismatches, created_at, resting_at, ask_block)
       VALUES ('stop-1', ?, ?, ?, 0, 'trade', ?, 200000000, 'entry-1', 'resting', 'composer', 0, ?, ?, '1.4.1')`,
    ).run(sector.id, orb.id, mission.id, STOP_TRADE, now + 5, now + 35);

    const entry = getAction(db, "entry-1")!;
    const stop1 = getAction(db, "stop-1")!;
    measureStopResting(db, stop1, entry, { block: "1.4.1", at: now + 35, by: { kind: "host" }, deployment_id: null });

    const s1 = db.query("SELECT outcome, value FROM expectation_samples WHERE action_id = 'stop-1'").get() as { outcome: string; value: number };
    expect(s1.outcome).toBe("met");
    expect(s1.value).toBeCloseTo(0.035, 3);

    // 3. Trailing stop update 45s after entry: cancel stop-1 at now+45_000, replacement stop-2 rests at now+45_040 (40ms gap!)
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, usd, trade_id, state, started_by, mismatches, created_at)
       VALUES ('cancel-1', ?, ?, ?, 0, 'cancel', 'stop-1', 0, 'entry-1', 'done', 'composer', 0, ?)`,
    ).run(sector.id, orb.id, mission.id, now + 45_000);
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, usd, trade_id, state, started_by, mismatches, created_at, resting_at, ask_block)
       VALUES ('stop-2', ?, ?, ?, 0, 'trade', ?, 200000000, 'entry-1', 'resting', 'composer', 0, ?, ?, '1.4.1')`,
    ).run(sector.id, orb.id, mission.id, STOP_TRADE, now + 45_015, now + 45_040);

    const stop2 = getAction(db, "stop-2")!;
    measureStopResting(db, stop2, entry, { block: "1.4.1", at: now + 45_040, by: { kind: "host" }, deployment_id: null });

    const s2 = db.query("SELECT outcome, value FROM expectation_samples WHERE action_id = 'stop-2'").get() as { outcome: string; value: number };
    expect(s2.outcome).toBe("met");
    expect(s2.value).toBeCloseTo(0.04, 3);
    expect(openIssues(db, sector.id)).toHaveLength(0);

    // 4. In-flight replacement stop-3 at now+90_000 should NOT trip sweepTimeouts at now+90_500 (500ms < 15s limit)
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, usd, trade_id, state, started_by, mismatches, created_at)
       VALUES ('cancel-2', ?, ?, ?, 0, 'cancel', 'stop-2', 0, 'entry-1', 'done', 'composer', 0, ?)`,
    ).run(sector.id, orb.id, mission.id, now + 90_000);
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, usd, trade_id, state, started_by, mismatches, created_at, ask_block)
       VALUES ('stop-3', ?, ?, ?, 0, 'trade', ?, 200000000, 'entry-1', 'sent', 'composer', 0, ?, '1.4.1')`,
    ).run(sector.id, orb.id, mission.id, STOP_TRADE, now + 90_020);

    sweepTimeouts(db, now + 90_500);
    expect(db.query("SELECT 1 FROM expectation_samples WHERE action_id = 'stop-3'").get()).toBeNull();
    expect(openIssues(db, sector.id)).toHaveLength(0);
    db.close();
  });

  test("Bug 2: stop_resting_seconds miss summary clearly states placement latency, and raiseFinding deduplicates same-scope reduce kills", () => {
    const { db, now, sector, orb, mission } = setupDb();
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, usd, trade_id, state, started_by, mismatches, created_at, ask_block)
       VALUES ('entry-slow', ?, ?, ?, 0, 'trade', ?, 200000000, 'entry-slow', 'done', 'composer', 0, ?, '1.3')`,
    ).run(sector.id, orb.id, mission.id, BUY_TRADE, now);
    append(db, {
      sector_id: sector.id,
      mission_id: mission.id,
      type: "fill",
      by: { kind: "host" },
      cause: "entry-slow",
      at: now,
      content: {
        mission_id: mission.id,
        action_id: "entry-slow",
        assets: ["paper:sol", "paper:usdc"],
        trade: JSON.parse(BUY_TRADE),
        qty: { asset: "paper:sol", amount: "1000000000", decimals: 9 },
        price: "210.00",
        simulated: true,
      },
    });
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, usd, trade_id, state, started_by, mismatches, created_at, resting_at, ask_block)
       VALUES ('stop-slow', ?, ?, ?, 0, 'trade', ?, 200000000, 'entry-slow', 'resting', 'composer', 0, ?, ?, '1.4.1')`,
    ).run(sector.id, orb.id, mission.id, STOP_TRADE, now + 100, now + 22_000);

    measureStopResting(db, getAction(db, "stop-slow")!, getAction(db, "entry-slow")!, { block: "1.4.1", at: now + 22_000, by: { kind: "host" }, deployment_id: null });
    const opened = openIssues(db, sector.id);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.summary).toContain("Stop-loss placement latency took 22s (limit 15s)");

    // Second expectation issue opened: raising a second sector reduce finding must NOT stack a duplicate finding
    const secondIssueId = openExpectationIssue(db, {
      sector_id: sector.id,
      orb_id: orb.id,
      mission_id: mission.id,
      key: "expectation:other:stop_resting_seconds",
      kind: "expectation",
      summary: "Stop-loss placement latency took 25s (limit 15s) on block 1.4.1",
      blocked: null,
      by: { kind: "host" },
    })!;

    const k1 = raiseFinding(db, opened[0]!.id, { scope: "sector", level: "reduce", why: "First reduce finding" });
    const k2 = raiseFinding(db, secondIssueId, { scope: "sector", level: "reduce", why: "Duplicate reduce finding" });
    expect(k2.id).toBe(k1.id);
    const findingIssues = openIssues(db, sector.id).filter((i) => i.kind === "finding");
    expect(findingIssues).toHaveLength(1);
    db.close();
  });

  test("Bug 3: syncIssues preserves open expectation issues and closeReview dismisses them cleanly", () => {
    const { db, sector, orb, mission } = setupDb();
    const issueId = openExpectationIssue(db, {
      sector_id: sector.id,
      orb_id: orb.id,
      mission_id: mission.id,
      key: "expectation:a1:stop_resting_seconds",
      kind: "expectation",
      summary: "Stop-loss placement latency took 20s (limit 15s) on block 1.4.1",
      blocked: null,
      by: { kind: "host" },
    })!;

    syncIssues(db, sector.id);
    expect(openIssues(db, sector.id).some((i) => i.id === issueId)).toBe(true);

    closeReview(db, issueId, "acknowledged by user", { kind: "user" });
    expect(openIssues(db, sector.id).some((i) => i.id === issueId)).toBe(false);
    db.close();
  });

  test("Bug 5: blockTool short-circuits on a closed mission without calling Composer", async () => {
    const { db, now, sector } = setupDb();
    const tpl = db
      .query("INSERT INTO templates (name, command_id, command_hash, created_at) VALUES ('T', 'tpl:1', 'th1', ?) RETURNING id")
      .get(now) as { id: number };
    const ver = db
      .query("INSERT INTO template_versions (template_id, hash, file, created_at) VALUES (?, 'vh1', '{}', ?) RETURNING id")
      .get(tpl.id, now) as { id: number };
    const dep = db
      .query("INSERT INTO deployments (sector_id, version_id, state, command_id, command_hash, created_at) VALUES (?, ?, 'deployed', 'dep:1', 'dh1', ?) RETURNING id")
      .get(sector.id, ver.id, now) as { id: number };
    const closedMission = db
      .query("INSERT INTO missions (sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, 'composer', 'closed', 'm:closed', 'mhc', ?) RETURNING id")
      .get(sector.id, dep.id, now) as { id: number };

    const mgr = createComposerManager({
      db: () => db,
      trading: () => null,
      rooms: () => null,
      tools: () => null,
      dataDir: "/tmp/unused",
      log: () => {},
    });

    const result = await mgr.blockTool(closedMission.id, "select", { selector: "*" });
    expect(result).toEqual({ closed: true, error: "mission is already closed" });
    db.close();
  });

  test("Bug 7 & 9: sector-level compliance issue exposes connected orb venue tools, clarifies Issue #N != mission_id, and exposes kill_id in issueView", async () => {
    const { db, now, sector, orb } = setupDb();
    // Register & attach a simulated venue thread to the connected orb
    const manifest = JSON.stringify({
      name: "paper-net",
      version: "1.0.0",
      author: "agentix",
      network: { id: "paper", custody: "thread" },
      account: "Serves made-up prices.",
      hosts: [],
      permissions: ["store"],
      capabilities: {
        simulated: true,
        market_data: { intervals: ["1m"], history_days: 30, quotes: true },
        instruments: { kinds: ["spot"] },
        trade: { spot: { order_types: ["market", "limit", "stop_loss"] } },
      },
    });
    db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('hash-pdex', 'paper-net', '1.0.0', ?, 'installed', ?)").run(manifest, now);
    const instId = (db.query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES ((SELECT sector_id FROM orbs WHERE id = ?), 'paper-net', 'hash-pdex', 'attached', ?) RETURNING id").get(orb.id, now) as { id: number }).id; db.query("UPDATE orbs SET instance_id = ? WHERE id = ?").run(instId, orb.id);
    // The sector installed what its orb attaches (host-issues-threads M4).
    for (const name of ["paper-net"]) db.query("INSERT OR IGNORE INTO sector_threads (sector_id, name, installed_at, state) VALUES (?, ?, ?, 'installed')").run(sector.id, name, now);

    // Create a sector-level finding issue (orb_id = null, mission_id = null)
    const expId = openExpectationIssue(db, {
      sector_id: sector.id,
      orb_id: null,
      mission_id: null,
      key: "expectation:sec:stop_resting_seconds",
      kind: "expectation",
      summary: "Stop-loss placement latency took 20s (limit 15s) on block 1.4.1",
      blocked: null,
      by: { kind: "host" },
    })!;
    const kill = raiseFinding(db, expId, { scope: "sector", level: "reduce", why: "Sector reduce finding" });
    const findingIssue = openIssues(db, sector.id).find((i) => i.kind === "finding")!;
    expect(findingIssue.orb_id).toBeNull();
    expect(findingIssue.mission_id).toBeNull();

    // issueView exposes kill_id for the Lift kill button
    const view = issueView(db, findingIssue.id);
    expect(view.kill_id).toBe(kill.id);

    // Chat on the sector-level finding wakes officer with explicit scope + connected orb venue tools
    append(db, {
      sector_id: sector.id,
      mission_id: null,
      type: "issue.chat",
      by: { kind: "user" },
      cause: `issue:${findingIssue.id}`,
      content: { issue_id: findingIssue.id, text: "Check live SOL price please." },
    });

    let capturedPrompt = "";
    let capturedInstructions = "";
    let capturedTools: string[] = [];
    const fakeRunner: Runner = {
      available: () => true,
      async run(r) {
        capturedInstructions = r.instructions;
        capturedPrompt = String(r.messages[r.messages.length - 1]?.content ?? "");
        capturedTools = Object.keys(r.tools ?? {});
        return { text: "Checked sector journal and paper-net quote.", toolCalls: [] };
      },
      async judge() {
        return null;
      },
    };

    const officer = createOfficer({
      db: () => db,
      runner: fakeRunner,
      sandboxes: { statementOf: async () => { throw new Error("unused"); } },
      tools: () => null,
      valuation: { value: async () => { throw new Error("unused"); } },
      log: () => {},
    });
    officer.tick(sector.id);
    await officer.drain();

    expect(capturedInstructions).toContain("NEVER a mission_id");
    expect(capturedPrompt).toContain(`Issue #${findingIssue.id} (kind: finding, scope: sector ${sector.id})`);
    expect(capturedTools).toContain("paper_net_quote");
    expect(capturedTools).toContain("paper_net_bars");
    db.close();
  });
});
