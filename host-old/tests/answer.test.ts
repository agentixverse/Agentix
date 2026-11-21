// A block asking you (agent-channel rule 10), host side: POST /missions/:id/answer's
// function, the deadline passing as a no, and the scout not waking on a question to you.
// In-process, like checkins.test.ts: the clock is stepped by passing `now`.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

const { migrate } = await import("../src/infrastructure/database");
const { append } = await import("../src/trading/journal");
const { closeMission } = await import("../src/trading/positions");
const { createMissionScouts } = await import("../src/agents/scout");
const { answerUserQuestion, expireUserAnswers } = await import("../src/composer/checkins");
const { Refusal } = await import("../src/tradespace/errors");

const T0 = 1_700_000_000_000;

function world() {
  const db = new Database(":memory:");
  migrate(db);
  db.exec("PRAGMA foreign_keys = OFF;");
  db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's1', 'h', 1)").run();
  db.query("INSERT INTO orbs (id, sector_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Main', 'paper-net', 'connected', '{}', 'o1', 'h', 1)").run();
  db.query("INSERT INTO missions (id, sector_id, orb_id, thread_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 1, 'user', 'exploring', 'm1', 'h', 1)").run();
  const ask = (to: string, deadline: number, block = "1.1") =>
    append(db, { sector_id: 1, mission_id: 1, type: "block.asked", by: { kind: "host" }, content: { block, to, deadline, title: "pick size", directions: "Ask whether to trade at all.", values: {} } });
  const answered = () =>
    (db.query("SELECT content FROM journal WHERE mission_id = 1 AND type = 'user.answered' ORDER BY seq").all() as { content: string }[]).map((r) => JSON.parse(r.content));
  const scouts = createMissionScouts({
    db: () => db,
    tools: () => null,
    log: () => {},
    runner: { available: () => true, judge: async () => null, run: async () => ({ text: "checked in" }) } as never,
  });
  const said = () => (db.query("SELECT COUNT(*) AS n FROM journal WHERE mission_id = 1 AND type = 'scout.said'").get() as { n: number }).n;
  return { db, ask, answered, scouts, said };
}

// proves: composer/agent-channel.10
describe("answering a block that asks you", () => {
  test("your yes writes user.answered and delivers a fill of go true", async () => {
    const { db, ask, answered } = world();
    ask("user", T0 + 10_000);
    const calls: unknown[][] = [];
    const deliver = async (...args: unknown[]) => {
      calls.push(args);
    };
    const r = await answerUserQuestion(db, 1, "1.1", "yes", { deliver, now: T0 });
    expect(r).toMatchObject({ late: false });
    expect(answered()).toEqual([{ block: "1.1", answer: "yes" }]);
    expect(calls).toEqual([[1, "fill", { selector: '[number="1.1"]', name: "go", value: true }]]);
  });

  test("a second press writes no second entry", async () => {
    const { db, ask, answered } = world();
    ask("user", T0 + 10_000);
    await answerUserQuestion(db, 1, "1.1", "no", { deliver: async () => {}, now: T0 });
    await expect(answerUserQuestion(db, 1, "1.1", "yes", { deliver: async () => {}, now: T0 })).rejects.toThrow(Refusal);
    expect(answered()).toHaveLength(1);
  });

  test("no question from that block is a 404-shaped refusal", async () => {
    const { db } = world();
    await expect(answerUserQuestion(db, 1, "1.1", "yes", { deliver: async () => {}, now: T0 })).rejects.toThrow(Refusal);
  });

  test("after the deadline your answer is recorded as a no and delivers nothing", async () => {
    const { db, ask, answered } = world();
    ask("user", T0 + 10_000);
    const calls: unknown[][] = [];
    const r = await answerUserQuestion(db, 1, "1.1", "yes", { deliver: async (...a: unknown[]) => void calls.push(a), now: T0 + 10_000 });
    expect(r).toMatchObject({ late: true });
    expect(answered()).toEqual([{ block: "1.1", answer: "no" }]);
    expect(calls).toEqual([]);
  });

  test("the deadline passing with no answer writes your no, once", () => {
    const { db, ask, answered } = world();
    ask("user", T0 + 10_000);
    expect(expireUserAnswers(db, T0 + 9_999)).toBe(0);
    expect(expireUserAnswers(db, T0 + 10_000)).toBe(1);
    expect(expireUserAnswers(db, T0 + 20_000)).toBe(0);
    expect(answered()).toEqual([{ block: "1.1", answer: "no" }]);
  });

  test("expiry leaves answered questions and closed missions alone", async () => {
    const { db, ask, answered } = world();
    ask("user", T0 + 10_000);
    await answerUserQuestion(db, 1, "1.1", "yes", { deliver: async () => {}, now: T0 });
    expect(expireUserAnswers(db, T0 + 20_000)).toBe(0);
    expect(answered()).toEqual([{ block: "1.1", answer: "yes" }]);
    ask("user", T0 + 10_000, "1.2");
    closeMission(db, 1);
    expect(expireUserAnswers(db, T0 + 20_000)).toBe(0);
    expect(answered()).toHaveLength(1);
  });

  test("the scout does not wake on a question to you, but still wakes on one to it", async () => {
    const { ask, scouts, said } = world();
    ask("user", T0 + 10_000);
    scouts.tick();
    await scouts.drain();
    expect(said()).toBe(0);
    ask("scout", T0 + 10_000, "1.3");
    scouts.tick();
    await scouts.drain();
    expect(said()).toBe(1);
  });

  test("a failed delivery writes no user.answered, so the retry answers the same question", async () => {
    const { db, ask, answered } = world();
    ask("user", T0 + 10_000);
    await expect(answerUserQuestion(db, 1, "1.1", "yes", { deliver: async () => { throw new Error("venue unreachable"); }, now: T0 })).rejects.toThrow("venue unreachable");
    expect(answered()).toHaveLength(0);
    const calls: unknown[][] = [];
    const r = await answerUserQuestion(db, 1, "1.1", "yes", { deliver: async (...args: unknown[]) => { calls.push(args); }, now: T0 });
    expect(r).toMatchObject({ late: false });
    expect(calls).toHaveLength(1);
    expect(answered()).toEqual([{ block: "1.1", answer: "yes" }]);
  });

  test("answering on a closed mission is a 409 and writes nothing", async () => {
    const { db, ask, answered } = world();
    ask("user", T0 + 10_000);
    closeMission(db, 1);
    const calls: unknown[][] = [];
    await expect(answerUserQuestion(db, 1, "1.1", "yes", { deliver: async (...args: unknown[]) => { calls.push(args); }, now: T0 })).rejects.toThrow(Refusal as never);
    expect(calls).toHaveLength(0);
    expect(answered()).toHaveLength(0);
  });
});
