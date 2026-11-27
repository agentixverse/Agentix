import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "../../src/infrastructure/database";
import { append } from "../../src/trading/journal";
import { createMissionScouts } from "../../src/agents/scout";
import type { Runner } from "../../src/agents/runner";

function setupDb() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  const user = db.query("INSERT INTO users (created_at) VALUES (?) RETURNING id").get(now) as { id: number };
  const sector = db
    .query("INSERT INTO sectors (user_id, name, mode, state, command_id, command_hash, created_at) VALUES (?, 'Paper', 'paper', 'active', 'sec:1', 'sh1', ?) RETURNING id")
    .get(user.id, now) as { id: number };
  const mission = db
    .query(
      "INSERT INTO missions (sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 'composer', 'exploring', 'test:1', 'h1', ?) RETURNING id",
    )
    .get(sector.id, now) as { id: number };
  return { db, sector, mission };
}

describe("scout block tools & composer agent.read journal", () => {
  test("journal accepts composer agent.read shape ({ tool, input, answer }) alongside reads.ts shape", () => {
    const { db, sector, mission } = setupDb();
    const seq1 = append(db, {
      sector_id: sector.id,
      mission_id: mission.id,
      type: "agent.read",
      by: { kind: "composer" },
      cause: "scout:1",
      content: {
        tool: "select",
        input: { selector: "*" },
        answer: [{ number: "1.3", title: "scout check", type: "logic", state: "waiting" }],
      },
    });
    const seq2 = append(db, {
      sector_id: sector.id,
      mission_id: mission.id,
      type: "agent.read",
      by: { kind: "scout" },
      content: { thread: "agentix", tool: "journal", input: { limit: 10 }, hash: "abc", bytes: 42 },
    });
    expect(seq1).toBeGreaterThan(0);
    expect(seq2).toBeGreaterThan(seq1);
    db.close();
  });

  test("block.asked wake includes directions, selector hint, typed block tools, and delivers fill(go=true)", async () => {
    const { db, sector, mission } = setupDb();
    append(db, {
      sector_id: sector.id,
      mission_id: mission.id,
      type: "mission.started",
      by: { kind: "host" },
      content: { deployment_id: 1, version: "v1", lane: { venue: 1 } },
    });
    append(db, {
      sector_id: sector.id,
      mission_id: mission.id,
      type: "block.asked",
      by: { kind: "composer" },
      cause: "ask-1",
      content: {
        block: "1.3",
        title: "scout check",
        directions: "Confirm the SOL pullback entry inside the uptrend.",
        values: {},
        deadline: Date.now() + 30_000,
        to: "scout",
        id: "sp_4",
      },
    });

    const delivered: Array<{ missionId: number; name: string; input: Record<string, unknown> }> = [];
    let capturedPrompt = "";
    let capturedToolNames: string[] = [];
    let capturedSteps: number | undefined;

    const fakeRunner: Runner = {
      available: () => true,
      async run(r) {
        capturedPrompt = String(r.messages[r.messages.length - 1]?.content ?? "");
        capturedToolNames = Object.keys(r.tools ?? {});
        capturedSteps = r.steps;
        const fillTool = r.tools?.fill as { execute?: (input: Record<string, unknown>) => Promise<unknown> } | undefined;
        const fillResult = await fillTool?.execute?.({ selector: '[number="1.3"]', name: "go", value: true });
        return {
          text: "Confirmed pullback, approved entry.",
          toolCalls: [{ toolName: "fill", input: { selector: '[number="1.3"]', name: "go", value: true }, output: fillResult }],
        };
      },
      async judge() {
        return null;
      },
    };

    const scouts = createMissionScouts({
      db: () => db,
      runner: fakeRunner,
      tools: () => null,
      blockTool: async (missionId, name, input) => {
        delivered.push({ missionId, name, input });
        if (name === "read") {
          return {
            tool: "read",
            answer: [
              { number: "1.1", title: "uptrend", state: "passed", store: {} },
              { number: "1.2", title: "pullback", state: "passed", store: { low: 209.5, atr: 0.85 } },
              { number: "1.3", title: "scout check", state: "waiting", store: {} },
            ],
          };
        }
        return { tool: name, changed: ["1.3"], refused: [] };
      },
      log: () => {},
    });

    scouts.tick();
    await scouts.drain();

    expect(capturedPrompt).toContain("Confirm the SOL pullback entry inside the uptrend.");
    expect(capturedPrompt).toContain('[number="1.3"]');
    expect(capturedPrompt).toContain("Upstream gates in this lane have already passed");
    expect(capturedPrompt).toContain("1.2 (pullback): passed");
    expect(capturedPrompt).toContain('"atr":0.85');
    expect(capturedToolNames).toEqual(expect.arrayContaining(["select", "read", "fill", "set"]));
    expect(capturedSteps).toBe(6);
    expect(delivered).toEqual([
      { missionId: mission.id, name: "read", input: { selector: '[state="passed"], [state="waiting"]' } },
      { missionId: mission.id, name: "fill", input: { selector: '[number="1.3"]', name: "go", value: true } },
    ]);
    db.close();
  });
});
