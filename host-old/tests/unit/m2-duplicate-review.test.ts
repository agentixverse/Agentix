import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "../../src/infrastructure/database";
import { openIssues, raiseReview, syncIssues } from "../../src/reflex/adjustments";
import { raiseKill } from "../../src/trading/kills";
import { rows } from "@agentix/kernel";
import { z } from "zod";

function setupDb() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'sec-1', 'Paper', 'paper', 'active', 1)");
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'orb-1', 'paper', 'Orb1', 'connected', 1)");
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'orb-2', 'paper', 'Orb2', 'connected', 1)");
  return db;
}

describe("M2: duplicate review issues", () => {
  test("(a) second review on the same open subject appends issue.said instead of opening a new issue", () => {
    const db = setupDb();
    const r1 = raiseReview(db, 1, { orbId: 1, missionId: null, why: "First wording about orb 1 slippage" });
    const r2 = raiseReview(db, 1, { orbId: 1, missionId: null, why: "Completely different wording about the same orb 1" });

    const open = openIssues(db, 1);
    expect(open).toHaveLength(1);
    expect(open[0]!.key).toBe("review:orb-1:mission-none");
    expect(r1).toMatchObject({ outcome: "opened", issue_id: open[0]!.id });
    expect(r2).toMatchObject({ outcome: "appended", issue_id: open[0]!.id });

    const said = rows(
      z.object({ type: z.string(), content: z.string() }),
      db.query("SELECT type, content FROM journal WHERE sector_id = 1 AND type = 'issue.said'").all(),
    );
    expect(said).toHaveLength(1);
    expect(JSON.parse(said[0]!.content)).toMatchObject({
      issue_id: open[0]!.id,
      text: "Completely different wording about the same orb 1",
    });
  });

  test("(b) when an open no_statement issue covers that orb and review has no mission, it is covered AND appends issue.said", () => {
    const db = setupDb();
    raiseKill(db, 1, { reason: "no_statement", scope: { kind: "orb", id: 1 }, why: "no statement for 65 seconds" }, { kind: "host" });
    syncIssues(db, 1);
    const hostIssue = openIssues(db, 1)[0]!;
    expect(hostIssue.kind).toBe("no_statement");

    const res = raiseReview(db, 1, { orbId: 1, missionId: null, why: "Orb 1 has not sent a statement" });
    expect(res).toEqual({
      outcome: "covered",
      issue_id: hostIssue.id,
      message: `already open as issue #${hostIssue.id}`,
    });
    expect(openIssues(db, 1)).toHaveLength(1);

    const said = rows(
      z.object({ type: z.string(), content: z.string() }),
      db.query("SELECT type, content FROM journal WHERE sector_id = 1 AND type = 'issue.said'").all(),
    );
    expect(said).toHaveLength(1);
    expect(JSON.parse(said[0]!.content)).toMatchObject({
      issue_id: hostIssue.id,
      text: "Orb 1 has not sent a statement",
    });
  });

  test("(b2) an open unexplained_money on orb 1 does NOT swallow a review on orb 1", () => {
    const db = setupDb();
    raiseKill(db, 1, { reason: "unexplained_money", scope: { kind: "orb", id: 1 }, why: "10 USDC unexplained" }, { kind: "host" });
    syncIssues(db, 1);
    expect(openIssues(db, 1)).toHaveLength(1);

    const res = raiseReview(db, 1, { orbId: 1, missionId: null, why: "Fees look unusually high" });
    expect(res.outcome).toBe("opened");
    expect(openIssues(db, 1)).toHaveLength(2);
  });

  test("(b3) an open no_statement on orb 1 does NOT swallow a review with missionId 7", () => {
    const db = setupDb();
    raiseKill(db, 1, { reason: "no_statement", scope: { kind: "orb", id: 1 }, why: "no statement for 65 seconds" }, { kind: "host" });
    syncIssues(db, 1);
    expect(openIssues(db, 1)).toHaveLength(1);

    const res = raiseReview(db, 1, { orbId: 1, missionId: 7, why: "Mission 7 fill price looks off" });
    expect(res.outcome).toBe("opened");
    const open = openIssues(db, 1);
    expect(open).toHaveLength(2);
    expect(open.some((i) => i.key === "review:orb-1:mission-7")).toBe(true);
  });

  test("(c) a review on a different orb still opens its own issue", () => {
    const db = setupDb();
    raiseReview(db, 1, { orbId: 1, missionId: null, why: "Orb 1 looks odd" });
    raiseReview(db, 1, { orbId: 2, missionId: null, why: "Orb 2 also looks odd" });

    const open = openIssues(db, 1);
    expect(open).toHaveLength(2);
    expect(open.map((i) => i.key)).toEqual(["review:orb-1:mission-none", "review:orb-2:mission-none"]);
  });
});
