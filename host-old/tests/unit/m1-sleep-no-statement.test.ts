import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "../../src/infrastructure/database";
import { noticeClockGap, noticeSilence } from "../../src/reflex/reconcile";
import { standingKills } from "../../src/trading/kills";

function setupDb() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'sec-1', 'Paper', 'paper', 'active', 1)");
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'orb-1', 'paper', 'Orb1', 'connected', 1)");
  return db;
}

const sb = {
  statementGateSince: () => null,
  gateMaxMs: 300_000,
};

describe("M1: no no_statement spam after machine sleep", () => {
  test("a 900s clock gap (machine sleep) restarts heard and raises no kill; real 61s of silence across normal ticks raises one", () => {
    const db = setupDb();
    const orb = { id: 1, sector_id: 1 };
    const tickMs = 5_000;
    const dueMs = 60_000;
    let now = 1_800_000_000_000;

    // Initial normal tick establishes `heard` and `lastTick`
    noticeClockGap(db, tickMs, now);
    noticeSilence(db, sb, orb, dueMs, now);
    expect(standingKills(db, 1)).toHaveLength(0);

    // Jump `now` by 900s with no tick in between (laptop sleep)
    now += 900_000;
    expect(noticeClockGap(db, tickMs, now)).toBe(true);
    noticeSilence(db, sb, orb, dueMs, now);
    expect(standingKills(db, 1)).toHaveLength(0);

    // Now simulate normal 5s ticks for 61s with no statement arriving
    for (let elapsed = 5_000; elapsed <= 55_000; elapsed += 5_000) {
      now += 5_000;
      expect(noticeClockGap(db, tickMs, now)).toBe(false);
      noticeSilence(db, sb, orb, dueMs, now);
      expect(standingKills(db, 1)).toHaveLength(0);
    }

    // At 60s+ of real silence across normal ticks, `no_statement` must be raised
    now += 6_000;
    expect(noticeClockGap(db, tickMs, now)).toBe(false);
    noticeSilence(db, sb, orb, dueMs, now);
    const kills = standingKills(db, 1);
    expect(kills).toHaveLength(1);
    expect(kills[0]!.reason).toBe("no_statement");
  });
});
