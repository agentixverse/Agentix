// Build plan 6.8b, the host's control half: a deployed strategy file is stored with its
// surface hash, and the deploy-time check runs the composer's composer_check in Bun.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { migrate } from "../src/infrastructure/database";
import { deploymentProgram, writeSave } from "../src/composer/store";
import { composerCheck } from "../src/composer/wasm";

const trendTrade = (): string => {
  const cases: { refused_by?: string; step?: string; strategy: unknown; name: string }[] = JSON.parse(
    readFileSync(new URL("../../packages/spec/cases/strategy-trend-trade.json", import.meta.url), "utf8")
  );
  const found = cases.find((c) => !c.refused_by && !c.step);
  if (!found) throw new Error("no passing trend-trade case");
  return JSON.stringify(found.strategy);
};

function world(): Database {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', ?)", [now]);
  db.run("INSERT INTO template_versions (id, template_id, hash, blocks, created_at) VALUES (1, 1, 'v', '[]', ?)", [now]);
  db.run(
    "INSERT INTO deployments (id, sector_id, orb_id, version_id, trade, interval, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 1, '{}', '1m', 'deployed', 'c-d', 'h', ?)",
    [now]
  );
  return db;
}

describe("a deployment's program", () => {
  test("an old row with no file is no program", () => {
    expect(deploymentProgram(world(), 1)).toBeNull();
    expect(deploymentProgram(world(), 999)).toBeNull();
  });

  test("a stored file, surface, hash and save read back", () => {
    const db = world();
    db.run("UPDATE deployments SET file = ?, surface = ?, surface_hash = ?, save = ? WHERE id = 1", ["f", "s", "h", null]);
    expect(deploymentProgram(db, 1)).toEqual({ file: "f", surface: "s", surface_hash: "h", save: null });
    writeSave(db, 1, '{"v":2}');
    expect(deploymentProgram(db, 1)).toEqual({ file: "f", surface: "s", surface_hash: "h", save: '{"v":2}' });
  });
});

describe("composer_check in Bun", () => {
  test("a passing strategy passes, and what is not JSON does not", () => {
    expect((composerCheck(trendTrade(), "{}") as { passed: unknown }).passed).toBe(true);
    expect((composerCheck("not json", "{}") as { passed: unknown }).passed).toBe(false);
  });
});
