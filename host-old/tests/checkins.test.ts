// Check-ins you schedule (build plan 9.5): POST/DELETE checkins, checkin.due waking the
// scout, and a closed mission's check-ins ending. In-process, like agents.test.ts: the
// clock is stepped by calling tickCheckins with a `now`, never by sleeping.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

const { migrate } = await import("../src/infrastructure/database");
const { append } = await import("../src/trading/journal");
const { closeMission } = await import("../src/trading/positions");
const { createMissionScouts } = await import("../src/agents/scout");
const { setCheckin, stopCheckin, tickCheckins } = await import("../src/composer/checkins");
const { Refusal } = await import("../src/tradespace/errors");
const { missionsOfSector } = await import("../src/trading/mission-list");

const T0 = 1_700_000_000_000;

function world() {
  const db = new Database(":memory:");
  migrate(db);
  db.exec("PRAGMA foreign_keys = OFF;");
  db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's1', 'h', 1)").run();
  db.query("INSERT INTO orbs (id, sector_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Main', 'paper-net', 'connected', '{}', 'o1', 'h', 1)").run();
  for (const id of [1, 2]) {
    db.query("INSERT INTO missions (id, sector_id, orb_id, thread_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, 1, 1, 'user', 'exploring', ?, 'h', 1)").run(id, `m${id}`);
  }
  const scouts = createMissionScouts({
    db: () => db,
    tools: () => null,
    log: () => {},
    runner: { available: () => true, judge: async () => null, run: async () => ({ text: "checked in" }) } as never,
  });
  const dues = (missionId: number) =>
    (db.query("SELECT content FROM journal WHERE mission_id = ? AND type = 'checkin.due' ORDER BY seq").all(missionId) as { content: string }[]).map((r) => JSON.parse(r.content));
  const said = (missionId: number) =>
    (db.query("SELECT COUNT(*) AS n FROM journal WHERE mission_id = ? AND type = 'scout.said'").get(missionId) as { n: number }).n;
  return { db, scouts, dues, said };
}

describe("check-ins", () => {
  test("a 60s check-in writes two checkin.due entries and wakes the scout twice in two minutes", async () => {
    const { db, scouts, dues, said } = world();
    setCheckin(db, 1, 60_000, T0);
    tickCheckins(db, T0 + 59_999);
    expect(dues(1)).toHaveLength(0);
    tickCheckins(db, T0 + 60_000);
    scouts.tick();
    await scouts.drain();
    expect(dues(1)).toEqual([{ every_ms: 60_000 }]);
    expect(said(1)).toBe(1);
    tickCheckins(db, T0 + 120_000);
    scouts.tick();
    await scouts.drain();
    expect(dues(1)).toEqual([{ every_ms: 60_000 }, { every_ms: 60_000 }]);
    expect(said(1)).toBe(2);
    // The other mission was never scheduled: nothing of this writes there.
    expect(dues(2)).toHaveLength(0);
    expect(said(2)).toBe(0);
  });

  test("closing the mission ends its check-ins", async () => {
    const { db, scouts, dues, said } = world();
    setCheckin(db, 1, 60_000, T0);
    tickCheckins(db, T0 + 60_000);
    scouts.tick();
    await scouts.drain();
    closeMission(db, 1);
    tickCheckins(db, T0 + 120_000);
    tickCheckins(db, T0 + 180_000);
    expect(dues(1)).toHaveLength(1);
    expect(db.query("SELECT COUNT(*) AS n FROM mission_checkins WHERE mission_id = 1").get() as { n: number }).toMatchObject({ n: 0 });
    expect(() => setCheckin(db, 1, 60_000, T0 + 180_000)).toThrow(Refusal);
  });

  test("below 60s is refused, a second set replaces, and delete stops it", () => {
    const { db, dues } = world();
    expect(() => setCheckin(db, 1, 59_999, T0)).toThrow(Refusal);
    setCheckin(db, 2, 60_000, T0);
    setCheckin(db, 2, 120_000, T0);
    tickCheckins(db, T0 + 60_000);
    expect(dues(2)).toHaveLength(0);
    tickCheckins(db, T0 + 120_000);
    expect(dues(2)).toEqual([{ every_ms: 120_000 }]);
    stopCheckin(db, 2);
    tickCheckins(db, T0 + 240_000);
    expect(dues(2)).toHaveLength(1);
  });

  test("a long gap writes at most 8 dues, then jumps to the next slot", () => {
    const { db, dues } = world();
    setCheckin(db, 1, 60_000, T0);
    tickCheckins(db, T0 + 20 * 60_000);
    expect(dues(1)).toHaveLength(8);
    tickCheckins(db, T0 + 20 * 60_000 + 59_999);
    expect(dues(1)).toHaveLength(8);
    tickCheckins(db, T0 + 21 * 60_000);
    expect(dues(1)).toHaveLength(9);
  });

  test("append accepts checkin.due and user.answered, and still refuses template.proposed", () => {
    const { db } = world();
    append(db, { sector_id: 1, mission_id: 1, type: "checkin.due", by: { kind: "host" }, content: { every_ms: 60_000 } });
    append(db, { sector_id: 1, mission_id: 1, type: "user.answered", by: { kind: "user" }, content: { block: "1.1", answer: "yes" } });
    // @ts-expect-error a type the host doesn't write yet
    expect(() => append(db, { sector_id: 1, mission_id: 1, type: "template.proposed", by: { kind: "host" }, content: {} })).toThrow();
  });

  test("the sidebar row is marked while a block asks you, and not after", async () => {
    const { db } = world();
    const rows = () => missionsOfSector(db, 1, null);
    expect((await rows()).find((m) => m.id === 1)?.asks_user).toBe(false);
    append(db, { sector_id: 1, mission_id: 1, type: "block.asked", by: { kind: "host" }, content: { block: "1.1", to: "user", deadline: Date.now() + 10_000, values: {} } });
    expect((await rows()).find((m) => m.id === 1)?.asks_user).toBe(true);
    expect((await rows()).find((m) => m.id === 2)?.asks_user).toBe(false);
    append(db, { sector_id: 1, mission_id: 1, type: "user.answered", by: { kind: "user" }, content: { block: "1.1", answer: "yes" } });
    expect((await rows()).find((m) => m.id === 1)?.asks_user).toBe(false);
  });

  test("the sidebar mark survives an answered newer ask when an older ask is still open", async () => {
    const { db } = world();
    // block 1.2 asked and got its answer; block 1.1 asked before it and is still open.
    append(db, { sector_id: 1, mission_id: 1, type: "block.asked", by: { kind: "host" }, content: { block: "1.1", to: "user", deadline: Date.now() + 10_000, values: {} } });
    append(db, { sector_id: 1, mission_id: 1, type: "block.asked", by: { kind: "host" }, content: { block: "1.2", to: "user", deadline: Date.now() + 10_000, values: {} } });
    append(db, { sector_id: 1, mission_id: 1, type: "user.answered", by: { kind: "user" }, content: { block: "1.2", answer: "yes" } });
    expect((await missionsOfSector(db, 1, null)).find((m) => m.id === 1)?.asks_user).toBe(true);
    append(db, { sector_id: 1, mission_id: 1, type: "user.answered", by: { kind: "user" }, content: { block: "1.1", answer: "no" } });
    expect((await missionsOfSector(db, 1, null)).find((m) => m.id === 1)?.asks_user).toBe(false);
  });
});
