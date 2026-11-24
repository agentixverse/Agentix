// strategies.mdx, a test's table: "No past, and nothing said: the test is refused, by name. Quietly passing is how a
// test flatters you." Bars at an interval the thread doesn't serve have no past, so POST /tests (createTest) refuses
// the test, naming the interval and the thread, and makes no row (Manager ruling M3 Q1, 2026-11-23).
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { createTest } from "../../src/reflex/studio";
import { Refusal } from "../../src/tradespace/errors";

const FAULT_DEX = readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8");

const world = () => {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel', 'fault-dex', '1.0.0', ?, 'installed', ?)", [FAULT_DEX, now]);
  db.run("INSERT INTO template_versions (id, template_id, hash, blocks, created_at) VALUES (1, 1, 'v', '[]', ?)", [now]);
  return { db, now };
};
const trade = { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 18 } } };

describe("a test at an interval its thread doesn't serve", () => {
  test("is refused, naming the interval and the thread, and makes no row", () => {
    const { db, now } = world();
    const thrown = (() => { try { createTest(db, { command_id: "t-1s", version_id: 1, thread: "fault-dex", trade: trade as never, interval: "1s", from: now - 60_000, to: now - 1000 }); return null; } catch (e) { return e as Error; } })();
    expect(thrown).toBeInstanceOf(Refusal);
    expect((thrown as Refusal).message).toContain("1s");
    expect((thrown as Refusal).message).toContain("fault-dex");
    expect(db.query("SELECT * FROM tests").all()).toEqual([]);
  });

  test("one it serves is taken", () => {
    const { db, now } = world();
    expect(createTest(db, { command_id: "t-1m", version_id: 1, thread: "fault-dex", trade: trade as never, interval: "1m", from: now - 3_600_000, to: now - 60_000 }).created).toBe(true);
  });
});
