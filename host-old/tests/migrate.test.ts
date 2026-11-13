import { Database } from "bun:sqlite";
import { readTrade } from "../src/modes";
import { describe, expect, test } from "bun:test";
import { assertChecksMatch, migrate } from "../src/infrastructure/database";
import { machine } from "@agentix/kernel";
import { MIGRATIONS, type Migration } from "../src/infrastructure/migrations";

const fresh = () => new Database(":memory:", { strict: true });
const a: Migration = { id: "a", sql: "CREATE TABLE a (x INTEGER)", verify() {} };
const b: Migration = { id: "b", sql: "CREATE TABLE b (x INTEGER)", verify() {} };
const tables = (db: Database) =>
  (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);

describe("migrate", () => {
  test("the real migrations run on an empty database and match the machines", () => {
    const db = fresh();
    expect(migrate(db)).toEqual(["0001-boots", "0002-tradespace", "0003-thread-storage", "0004-permutation-fixes", "0005-door", "0006-reflex", "0007-agents", "0008-recipes", "0009-kill-switch", "0010-books", "0011-no-stored-bars", "0012-bus-log", "0013-price-source", "0014-paper-account", "0015-statement", "0016-reflex", "0017-needs", "0018-issues",
      "0019-secrets",
      "0020-revoking",
      "0021-assets",
      "0022-trade", "0023-no-bus-log", "0024-thread-store", "0025-spot-order-words"]);
    expect(tables(db)).toContain("boots");
    expect(() => assertChecksMatch(db)).not.toThrow();
  });

  test("running again does nothing", () => {
    const db = fresh();
    migrate(db);
    expect(migrate(db)).toEqual([]);
  });

  test("a later boot runs only the new one", () => {
    const db = fresh();
    expect(migrate(db, [a])).toEqual(["a"]);
    expect(migrate(db, [a, b])).toEqual(["b"]);
  });

  test("a failed verify rolls that migration back and stops", () => {
    const db = fresh();
    const bad: Migration = {
      ...b,
      verify() {
        throw new Error("no good");
      },
    };
    expect(() => migrate(db, [a, bad])).toThrow("no good");
    expect(tables(db)).toContain("a");
    expect(tables(db)).not.toContain("b");
    expect(db.query("SELECT id FROM schema_migrations").all()).toEqual([{ id: "a" }]);
  });

  test("bad SQL stops the boot, it isn't swallowed", () => {
    expect(() => migrate(fresh(), [{ id: "x", sql: "CREATE NONSENSE", verify() {} }])).toThrow();
  });

  test("refuses a migration edited after it ran", () => {
    const db = fresh();
    migrate(db, [a]);
    expect(() => migrate(db, [{ ...a, sql: "CREATE TABLE a (y INTEGER)" }])).toThrow("edited after it ran");
  });

  test("refuses a database from newer code", () => {
    const db = fresh();
    migrate(db, [a, b]);
    expect(() => migrate(db, [a])).toThrow("doesn't know");
  });
});

describe("code and database agree on states", () => {
  const m = machine("thing", { on: ["off"], off: [] });
  const stored = [{ machine: m, table: "t", column: "state" }];

  test("passes when they match", () => {
    const db = fresh();
    db.run("CREATE TABLE t (state TEXT CHECK (state IN ('off', 'on')))");
    expect(() => assertChecksMatch(db, stored)).not.toThrow();
  });

  test("refuses when the code has a state the database forbids: the PAUSED bug", () => {
    const db = fresh();
    db.run("CREATE TABLE t (state TEXT CHECK (state IN ('on')))");
    expect(() => assertChecksMatch(db, stored)).toThrow("allows [on]");
  });

  test("refuses a column with no CHECK at all", () => {
    const db = fresh();
    db.run("CREATE TABLE t (state TEXT)");
    expect(() => assertChecksMatch(db, stored)).toThrow("anything");
  });

  test("0021 waits while anything is open, since a pair can't become ids without a guess", () => {
    const db = new Database(":memory:", { strict: true });
    db.run("PRAGMA foreign_keys = ON");
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0021-assets")));
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o', 'n', 'o', 'connected', 1)");
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'n', '1', '{}', 'installed', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'n', 'network', 'attached', 1)");
    db.run("INSERT INTO missions (sector_id, orb_id, thread_id, pair, side, started_by, state, entry_tried, command_id, command_hash, created_at) VALUES (1, 1, 1, 'ETH/USDC', 'buy', 'user', 'live', 1, 'c1', 'h', 1)");
    expect(() => migrate(db)).toThrow("close every open mission and stop every deployment before upgrading: 1 still open");
    db.run("UPDATE missions SET state = 'closed'");
    migrate(db);
    expect(db.query("SELECT assets, display FROM missions").get()).toEqual({ assets: '["ETH/USDC"]', display: "ETH/USDC" });
  });

  test("0022 keeps every trade whole as spot's JSON, with open missions and their history, and drops allow_short", () => {
    const db = new Database(":memory:", { strict: true });
    db.run("PRAGMA foreign_keys = ON");
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0022-trade")));
    db.run(`INSERT INTO sectors (id, user_id, command_id, name, mode, state, policy, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', '{"allow_short":true,"max_open_missions":2}', 1)`);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o', 'n', 'o', 'connected', 1)");
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'n', '1', '{}', 'installed', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'n', 'network', 'attached', 1)");
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't', 'h', 'T', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, blocks, created_at) VALUES (1, 1, 'v', '[]', 1)");
    const eth = '["x:ETH","x:USDC"]';
    db.run(`INSERT INTO missions (sector_id, orb_id, thread_id, assets, display, side, started_by, state, entry_tried, command_id, command_hash, created_at) VALUES (1, 1, 1, '${eth}', 'ETH/USDC', 'buy', 'user', 'live', 1, 'c1', 'h', 1)`);
    const action = (id: string, effect: string, side: string | null, amount: string, trigger: string | null) =>
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, assets, display, side, qty_amount, qty_asset, qty_decimals, trigger_price, state, started_by, created_at) VALUES (?, 1, 1, 1, 1, 'trade', ?, ?, 'ETH/USDC', ?, ?, 'x:ETH', 18, ?, 'done', 'user', 1)", [id, effect, effect === "cancel" ? null : eth, side, amount, trigger]);
    action("act_open", "open", "buy", "5", null);
    action("act_stop", "stop", "sell", "5", "90.5");
    action("act_cancel", "cancel", null, "0", null);
    db.run(`INSERT INTO deployments (id, sector_id, orb_id, version_id, assets, interval, qty, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 1, '${eth}', '1m', '{"amount":"5","asset":"x:ETH","decimals":18}', 'deployed', 'd', 'h', 1)`);
    migrate(db);
    const trade = (id: string) => JSON.parse((db.query("SELECT trade FROM actions WHERE id = ?").get(id) as { trade: string | null }).trade ?? "null");
    const qty = { amount: "5", asset: "x:ETH", decimals: 18 };
    expect(trade("act_open")).toEqual({ spot: { assets: ["x:ETH", "x:USDC"], side: "buy", qty, type: "market" } });
    expect(trade("act_stop")).toEqual({ spot: { assets: ["x:ETH", "x:USDC"], side: "sell", qty, type: "stop_loss", trigger_price: "90.5" } });
    expect(trade("act_cancel")).toBeNull();
    // What was converted is a trade its mode reads, so nothing open is stranded.
    expect(readTrade(trade("act_stop")).mode.name).toBe("spot");
    expect(JSON.parse((db.query("SELECT trade FROM deployments").get() as { trade: string }).trade)).toEqual({ spot: { assets: ["x:ETH", "x:USDC"], side: "buy", qty, type: "market" } });
    expect(db.query("SELECT state FROM missions").get()).toEqual({ state: "live" });
    expect(JSON.parse((db.query("SELECT policy FROM sectors").get() as { policy: string }).policy)).toEqual({ max_open_missions: 2 });
  });
});
