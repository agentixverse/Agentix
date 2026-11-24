// 9.6b live-run catch: runner.run() returns { text, toolCalls } when the compliance officer calls
// read tools; issueSaid() and reviewed() must pass explicit text/reason fields so journal schema
// validation (additionalProperties: false) never rejects the officer's reply.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import { issueSaid, openIssues, raiseReview, reviewed } from "../../src/reflex/adjustments";
import { createSector } from "../../src/tradespace/sectors";

describe("compliance officer journal writes with toolCalls (9.6b live catch)", () => {
  test("issueSaid succeeds when runner.run returns { text, toolCalls }", () => {
    const db = new Database(":memory:");
    migrate(db);
    const { sector } = createSector(db, { command_id: "s1", name: "S", mode: "paper" });
    raiseReview(db, sector.id, {
      orbId: null,
      missionId: null,
      why: "binance:ETH is 119240000, and the record explains 118240000",
    });
    const issue = openIssues(db, sector.id)[0]!;
    const saidWithTools = {
      text: "I found a 0.01 ETH gap alongside a matching USDT difference.",
      toolCalls: [{ toolName: "journal", input: { limit: 10 }, output: [] }],
    };
    expect(() => issueSaid(db, issue, saidWithTools as any, 8)).not.toThrow();
    const row = db.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'issue.said'").get(sector.id) as { content: string } | null;
    expect(row).toBeTruthy();
    expect(JSON.parse(row!.content)).toEqual({
      issue_id: issue.id,
      text: saidWithTools.text,
      through_seq: 8,
    });
  });

  test("reviewed success and issueSaid failure paths strip extra keys", () => {
    const db = new Database(":memory:");
    migrate(db);
    const { sector } = createSector(db, { command_id: "s2", name: "S2", mode: "paper" });
    raiseReview(db, sector.id, { orbId: null, missionId: null, why: "gap" });
    const issue = openIssues(db, sector.id)[0]!;
    expect(() => issueSaid(db, issue, { reason: "timeout", extra: 1 } as any, 9)).not.toThrow();
    expect(() => reviewed(db, sector.id, 10, { text: "All fills look clean.", toolCalls: [{ toolName: "journal" }] } as any)).not.toThrow();
  });
});
