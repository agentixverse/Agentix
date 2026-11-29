import { describe, expect, test } from "bun:test";
import { batchEvents, journalForDeployment } from "../../src/reflex/studio";
import type { Bar } from "../../src/reflex/bars";
import { Refusal } from "../../src/tradespace/errors";

const MS = 60_000;
const thread = "parity-net";
const assets = ["x:OPEN", "x:USDC"] as const;
const room = "market.parity-net.x:OPEN-x:USDC.bar.1m";
const bar = (t: number, close = 100): Bar => [t, 100, 101, 99, close, 1];
const base = (file: unknown) => ({
  file: JSON.stringify(file),
  interval: "1m",
  from: 0,
  to: 300_000,
  ms: MS,
  bars: [bar(0), bar(60_000), bar(120_000), bar(180_000)],
  others: {},
  data: {},
  thread,
  assets: [...assets],
  missions: [],
});
const strategy = {
  agentix: 2,
  name: "batch-events-test",
  uses: { main: { orb: thread } },
  inputs: { pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: [...assets] } },
  rooms: { bars: { from: "main", room: "market.{assets}.bar.1m", assets: ["pair"], last: 2 } },
  tree: { id: "root", kind: "wait", if: "size(bars.body) > 0" },
};

describe("batchEvents (6.10a R2)", () => {
  test("a data item whose visible_at comes after its time arrives after a bar that closed between them", () => {
    const input = {
      ...base({
        agentix: 2,
        name: "batch-events-data",
        uses: { main: { orb: thread } },
        inputs: { pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: [...assets] } },
        rooms: {
          bars: { from: "main", room: "market.{assets}.bar.1m", assets: ["pair"], last: 2 },
          data_scores: { from: "main", room: "data.news-eth", last: 1 },
        },
        tree: { id: "root", kind: "wait", if: "size(bars.body) > 0" },
      }),
      data: { scores: [{ visible_at: 150_000, fields: { score: 1 } }] },
    } as never;
    const all = batchEvents(input as never);
    const timeOf = (kind: string, t: number) => all.findIndex((e) => e.kind === kind && e.time === t);
    // The item happened before the bars closing at 60k/120k
    // but only became visible at 150k, so it arrives after them.
    expect(timeOf("data", 150_000)).toBeGreaterThan(timeOf("data", 120_000));
    expect(timeOf("data", 150_000)).toBeGreaterThan(timeOf("data", 60_000));
    expect(timeOf("data", 150_000)).toBeLessThan(timeOf("data", 180_000));
  });

  // A strategy names its room with `{assets}` (rooms rule 4); its `last` still holds, so a block
  // reading close(1) sees the bar before (threads/rooms: a room's message is its newest `last` items, newest first).
  test("a room written with {assets} gets its last items, newest first", () => {
    const all = batchEvents(base(strategy) as never);
    const bodies = all.filter((e) => e.kind === "data").map((e) => (e as { body: { time: number }[] }).body.map((b) => b.time));
    expect(bodies).toEqual([[0], [60_000, 0], [120_000, 60_000], [180_000, 120_000]]);
  });

  test("a clock strategy fires on the same boundaries as live", () => {
    const all = batchEvents(base(strategy) as never);
    const clocks = all.filter((e) => e.kind === "clock").map((e) => e.time);
    expect(clocks).toEqual([0, 60_000, 120_000, 180_000, 240_000]);
    expect(all.every((e) => e.kind === "connection" || e.room === (e.kind === "clock" ? "clock.1m" : room))).toBe(true);
  });

  test("a connection with no past and no in_test refuses by name; in_test silences it", () => {
    const file = {
      agentix: 2,
      name: "batch-events-no-past",
      uses: { main: { orb: thread } },
      inputs: { pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: [...assets] } },
      rooms: {
        bars: { from: "main", room: "market.{assets}.bar.1m", assets: ["pair"], last: 1 },
        data_scores: { from: "main", room: "data.news-eth", last: 1 },
      },
      tree: { id: "root", kind: "wait", if: "size(bars.body) > 0" },
    };
    let error: unknown;
    try {
      batchEvents({ ...base(file), data: { scores: [] } } as never);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Refusal);
    expect((error as Error).message).toBe("the data_scores room has no past to replay");
    expect(() =>
      batchEvents({
        ...base({
          ...file,
          rooms: {
            bars: { from: "main", room: "market.{assets}.bar.1m", assets: ["pair"], last: 1 },
            data_scores: { from: "main", room: "data.news-eth", last: 1, in_test: "block" },
          },
        }),
        data: { scores: [] },
      } as never),
    ).not.toThrow();
  });

  test("bar bodies are the window newest-first capped at the connection last", () => {
    const all = batchEvents(base(strategy) as never).filter((e) => e.kind === "data");
    const third = all[2]!;
    expect(third.body).toHaveLength(2);
    expect((third.body[0] as { time: number }).time).toBe(120_000);
    expect((third.body[1] as { time: number }).time).toBe(60_000);
  });

  test("two deployments in one sector: the batch holds only its own deployment's missions and answers", async () => {
    const { Database } = await import("bun:sqlite");
    const { migrate } = await import("../../src/infrastructure/database");
    const { append } = await import("../../src/trading/journal");
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'x', 'live', 'active', '{}', 's', 'h', 1)").run();
    db.query("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at, deployment_id) VALUES (1, 1, 'host', 'live', 'a', 'h', 1, 7), (2, 1, 'host', 'live', 'b', 'h', 1, 8)").run();
    append(db, { sector_id: 1, mission_id: 1, type: "mission.started", by: { kind: "host" }, content: { deployment_id: 7, version: "1", lane: {} } });
    append(db, { sector_id: 1, mission_id: 2, type: "mission.started", by: { kind: "host" }, content: { deployment_id: 8, version: "1", lane: {} } });
    append(db, { sector_id: 1, mission_id: 1, type: "tool.answered", by: { kind: "host" }, cause: "ask-1", content: { connection: "news", tool: "fetch", input: {}, answer: { ok: true } } });
    append(db, { sector_id: 1, mission_id: 2, type: "tool.answered", by: { kind: "host" }, cause: "ask-2", content: { connection: "news", tool: "fetch", input: {}, answer: { ok: false } } });
    append(db, { sector_id: 1, mission_id: 1, type: "scout.answered", by: { kind: "scout" }, cause: "scout-1", content: { tool: "x", input: {}, changed: [], refused: [] } });
    append(db, { sector_id: 1, mission_id: 2, type: "scout.answered", by: { kind: "scout" }, cause: "scout-2", content: { tool: "x", input: {}, changed: [], refused: [] } });
    const got = journalForDeployment(db, 7, 0, Date.now() + 1); // the window is half-open, [from, to): rows written this millisecond fall inside it only when to is after them
    expect(got.missions).toEqual([{ at: expect.any(Number), mission: 1 }]);
    expect(Object.keys(got.toolAnswered)).toEqual(["ask-1"]);
    expect(Object.keys(got.scoutAnswered)).toEqual(["scout-1"]);
    expect(got.toolAnswered["ask-1"]!.answer).toEqual({ ok: true });
    const other = journalForDeployment(db, 8, 0, Date.now() + 1);
    expect(other.missions).toEqual([{ at: expect.any(Number), mission: 2 }]);
    expect(Object.keys(other.toolAnswered)).toEqual(["ask-2"]);
  });

  test("scout rows that share a cause are all kept, in journal order", async () => {
    const { Database } = await import("bun:sqlite");
    const { migrate } = await import("../../src/infrastructure/database");
    const { append } = await import("../../src/trading/journal");
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'x', 'live', 'active', '{}', 's', 'h', 1)").run();
    db.query("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at, deployment_id) VALUES (1, 1, 'host', 'live', 'a', 'h', 1, 7)").run();
    append(db, { sector_id: 1, mission_id: 1, type: "mission.started", by: { kind: "host" }, content: { deployment_id: 7, version: "1", lane: {} } });
    const from = Date.now();
    append(db, { sector_id: 1, mission_id: 1, at: 1, type: "scout.answered", by: { kind: "scout" }, cause: "scout-1", content: { tool: "a", input: { n: 1 }, changed: [], refused: [] } });
    append(db, { sector_id: 1, mission_id: 1, type: "scout.answered", by: { kind: "scout" }, cause: "scout-1", content: { tool: "b", input: { n: 2 }, changed: [], refused: [] } });
    const got = journalForDeployment(db, 7, from, Date.now() + 1);
    expect(Object.keys(got.scoutAnswered)).toEqual(["scout-1"]);
    expect(got.scoutAnswered["scout-1"]!.map((r) => r.tool)).toEqual(["a", "b"]);
    expect(got.scoutAnswered["scout-1"]![0]!.at).toBe(1);
    expect(got.scoutAnswered["scout-1"]![0]!.visible_at).toBeGreaterThanOrEqual(from);
  });
});
