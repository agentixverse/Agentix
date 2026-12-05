import { Database } from "bun:sqlite";
import { readTrade } from "../../src/modes";
import { describe, expect, test } from "bun:test";
import { assertChecksMatch, migrate } from "../../src/infrastructure/database";
import { machine } from "@agentix/kernel";
import { MIGRATIONS, type Migration } from "../../src/infrastructure/migrations";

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
      "0022-trade", "0023-no-bus-log", "0024-thread-store", "0025-spot-order-words", "0026-journal-mission", "0027-mission-exploring", "0028-drop-managers", "0029-door-counts-trades", "0030-deployment-file", "0031-action-ask", "0032-ask-sell", "0033-drop-briefs-and-scout-on", "0034-template-file", "0035-mission-checkins", "0036-deployment-explore", "0037-fitting", "0038-deployment-lanes", "0039-drop-legacy-orb-columns", "0040-tradespace-policy", "0041-action-ask-stop", "0042-order-expectations", "0043-old-template-shape", "0044-q5-drop-legacy-data", "0045-sector-threads", "0046-network-and-data-threads", "0047-treasury-and-wallets", "0048-wallet-folders", "0049-solana-networks", "0050-hsk-orders-and-request-id", "0051-instances-and-bindings", "0052-versioned-store", "0053-wiring-approvals"]);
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
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0022-trade")));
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

  test("0038 gives one lane per trade connection on the old orb, and keeps every old column", () => {
    const db = new Database(":memory:", { strict: true });
    db.run("PRAGMA foreign_keys = ON");
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0038-deployment-lanes")));
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, policy, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', '{}', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o', 'n', 'o', 'connected', 1)");
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't', 'h', 'T', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, blocks, created_at) VALUES (1, 1, 'v', '[]', 1)");
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'n', '1', '{}', 'installed', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'n', 'network', 'attached', 1)");
    const strategy = JSON.stringify({
      agentix: 1,
      name: "two-trades",
      connections: {
        eth: { trade: "binance", mode: "spot", assets: ["paper:eth", "paper:usdc"] },
        sol: { trade: "binance", mode: "spot", assets: ["paper:sol", "paper:usdc"] },
        bars: { room: "market.x.bar", last: 1, wake: "each" },
      },
    });
    db.run("INSERT INTO deployments (id, sector_id, orb_id, version_id, trade, interval, state, command_id, command_hash, created_at, file) VALUES (1, 1, 1, 1, '{}', '1m', 'deployed', 'c-d', 'h', 1, ?)", [strategy]);
    db.run("INSERT INTO deployments (id, sector_id, orb_id, version_id, trade, interval, state, command_id, command_hash, created_at) VALUES (2, 1, 1, 1, '{}', '1m', 'stopped', 'c-e', 'h', 1)");
    db.run("INSERT INTO missions (sector_id, orb_id, thread_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 1, 1, 'host', 'exploring', 'c-m', 'h', 1)");
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0039-drop-legacy-orb-columns")));
    const lanes = db.query("SELECT deployment_id, connection, orb_id, stopped_at FROM deployment_lanes ORDER BY deployment_id, connection").all();
    expect(lanes).toEqual([
      { deployment_id: 1, connection: "eth", orb_id: 1, stopped_at: null },
      { deployment_id: 1, connection: "sol", orb_id: 1, stopped_at: null },
      { deployment_id: 2, connection: "trade", orb_id: 1, stopped_at: 1 },
    ]);
    const cols = (t: string) => (db.query(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((c) => c.name);
    expect(cols("deployments")).toContain("orb_id");
    expect(cols("missions")).toContain("orb_id");
    expect(cols("missions")).toContain("thread_id");
    // 0039 drops the columns; lanes hold what they said.
    migrate(db);
    expect(cols("deployments")).not.toContain("orb_id");
    expect(cols("missions")).not.toContain("orb_id");
    expect(cols("missions")).not.toContain("thread_id");
    // 0040 adds the tradespace policy row.
    expect(db.query("SELECT policy FROM tradespace_policy WHERE id = 1").get()).toEqual({ policy: "{}" });
    db.close();
  });
});

describe("0026 journal mission", () => {
  // Build plan 6.7a. Fills journal.mission_id from content.mission_id, or from cause where the entry type's writer
  // put the mission there, and changes no content (journal rules 6 and 14). An entry with neither has no mission.
  const T = 1_793_106_000_000;
  function fixture() {
    const db = new Database(":memory:", { strict: true });
    db.run("PRAGMA foreign_keys = ON");
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0026-journal-mission")));
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s1', 'S1', 'paper', 'active', ?)", [T]);
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (2, 1, 'c-s2', 'S2', 'paper', 'active', ?)", [T]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'n', 'o', 'connected', ?)", [T]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 2, 'c-o2', 'n', 'o', 'connected', ?)", [T]);
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'n', '1', '{}', 'installed', ?)", [T]);
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'n', 'network', 'attached', ?)", [T]);
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (2, 2, 'h', 'n', 'network', 'attached', ?)", [T]);
    for (const [id, sector, orb] of [[7, 1, 1], [8, 1, 1], [9, 2, 2]] as const) {
      db.run(
        "INSERT INTO missions (id, sector_id, orb_id, thread_id, deployment_id, assets, display, started_by, state, entry_tried, command_id, command_hash, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, 'user', 'live', 1, ?, 'x', ?)",
        [id, sector, orb, orb, JSON.stringify([`x:${id}`]), `m${id}`, `c-m${id}`, T]
      );
    }
    const put = (sector: number, seq: number, type: string, byKind: string, cause: string | null, content: string) =>
      db.run("INSERT INTO journal (sector_id, seq, type, at, visible_at, by_kind, by_id, cause, content) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)", [sector, seq, type, T + seq, T + seq, byKind, cause, content]);
    put(1, 1, "manager.said", "manager", "7", '{"mission_id":7,"text":"hi","through_seq":0}'); // the writer put the mission in both
    put(1, 2, "fill", "thread", "act_1", '{"action_id":"act_1","mission_id":7,"assets":["x:ETH"]}'); // content only
    put(1, 3, "position.dust", "door", "8", '{"moved":"0","why":"dust"}'); // cause only, a type whose writer uses cause
    put(1, 4, "refused", "door", null, '{"mission_id":null,"effect":"open","step":"x","reason":"y"}'); // names no mission
    put(1, 5, "policy.changed", "user", null, '{"scope":{"kind":"sector","id":1},"policy":{}}'); // a sector entry
    put(1, 6, "agent.read", "scout", null, '{"thread":"t","tool":"quote"}'); // names no mission at all
    put(1, 7, "mission.started", "host", "c-m7", '{"mission_id":7,"orb_id":1,"assets":["x:ETH"],"trade":{}}'); // cause is a command id, not the mission
    put(1, 8, "block.unknown", "composer", "7", '{"block":"1.2","reason":"x"}'); // a number in cause, but this type's writer never put a mission there
    put(2, 1, "chat", "user", "9", '{"text":"x"}');
    return db;
  }

  test("fills mission_id from content, or from cause for the types whose writer put the mission there, and changes no content", () => {
    const db = fixture();
    const before = db.query("SELECT id, content FROM journal ORDER BY id").all();
    migrate(db);
    expect(db.query("SELECT seq, mission_id FROM journal WHERE sector_id = 1 ORDER BY seq").all()).toEqual([
      { seq: 1, mission_id: 7 },
      { seq: 2, mission_id: 7 },
      { seq: 3, mission_id: 8 },
      { seq: 4, mission_id: null },
      { seq: 5, mission_id: null },
      { seq: 6, mission_id: null },
      { seq: 7, mission_id: 7 },
      { seq: 8, mission_id: null },
    ]);
    expect(db.query("SELECT mission_id FROM journal WHERE sector_id = 2").all()).toEqual([{ mission_id: 9 }]);
    expect(db.query("SELECT id, content FROM journal ORDER BY id").all()).toEqual(before);
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'journal_by_mission'").get()).toBeTruthy();
    // The journal stays append-only after the migration drops and restores its trigger.
    expect(() => db.run("UPDATE journal SET type = 'x'")).toThrow("append-only");
  });

  // proves: threads/rooms/journal.14
  test("finds action-related entries through the action's mission", () => {
    const db = fixture();
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, trade, state, started_by, created_at) VALUES ('act_1', 1, 1, 7, 1, 'order', 'open', '{}', 'done', 'host', ?)", [T]);
    for (const [seq, type] of [[9, "fill.not_applied"], [10, "action.written_off"]] as const) {
      db.run("INSERT INTO journal (sector_id, seq, type, at, visible_at, by_kind, cause, content) VALUES (1, ?, ?, ?, ?, 'door', 'act_1', '{}')", [seq, type, T, T]);
    }
    const before = db.query("SELECT content FROM journal WHERE seq IN (9, 10) ORDER BY seq").all();
    migrate(db);
    expect(db.query("SELECT mission_id FROM journal WHERE sector_id = 1 AND seq IN (9, 10) ORDER BY seq").all()).toEqual([{ mission_id: 7 }, { mission_id: 7 }]);
    expect(db.query("SELECT content FROM journal WHERE seq IN (9, 10) ORDER BY seq").all()).toEqual(before);
  });

  test("refuses, and changes nothing, when an entry names a mission of another sector", () => {
    const db = fixture();
    db.run("INSERT INTO journal (sector_id, seq, type, at, visible_at, by_kind, by_id, cause, content) VALUES (1, 9, 'mission.closed', ?, ?, 'host', NULL, '9', '{\"mission_id\":9,\"realized\":null,\"by\":\"user\"}')", [T, T]);
    expect(() => migrate(db)).toThrow("another sector");
    expect(db.query("SELECT name FROM pragma_table_info('journal') WHERE name = 'mission_id'").get()).toBeNull();
  });
});

describe("0027 mission exploring", () => {
  test("moves opening to exploring, drops entry_tried, adds actions.usd, and keeps children", () => {
    const db = new Database(":memory:", { strict: true });
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0026-journal-mission") + 1));
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s1', 's', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'n', 'o', 'connected', 1)");
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'n', '1', '{}', 'installed', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'n', 'network', 'attached', 1)");
    db.run(
      "INSERT INTO missions (sector_id, orb_id, thread_id, display, assets, started_by, state, entry_tried, command_id, command_hash, created_at) VALUES (1, 1, 1, 'BTC-USD', '[\"BTC-USD\"]', 's', 'opening', 1, 'c1', 'h1', 1)",
    );
    db.run(
      "INSERT INTO missions (sector_id, orb_id, thread_id, display, assets, started_by, state, entry_tried, command_id, command_hash, created_at) VALUES (1, 1, 1, 'ETH-USD', '[\"ETH-USD\"]', 's', 'live', 1, 'c2', 'h2', 2)",
    );
    db.run(
      "INSERT INTO missions (sector_id, orb_id, thread_id, display, assets, started_by, state, entry_tried, command_id, command_hash, created_at) VALUES (1, 1, 1, 'SOL-USD', '[\"SOL-USD\"]', 's', 'closed', 0, 'c3', 'h3', 3)",
    );
    db.run(
      "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, effect, kind, trade, state, started_by, created_at) VALUES ('a1', 1, 1, 1, 1, 'open', 'limit', '{}', 'done', 'scout', 1)",
    );

    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0027-mission-exploring") + 1));

    const states = db.query("SELECT id, state FROM missions ORDER BY id").all() as { id: number; state: string }[];
    expect(states).toEqual([
      { id: 1, state: "exploring" },
      { id: 2, state: "live" },
      { id: 3, state: "closed" },
    ]);
    expect(db.query("SELECT name FROM pragma_table_info('missions') WHERE name = 'entry_tried'").get()).toBeNull();
    expect(db.query("SELECT name FROM pragma_table_info('actions') WHERE name = 'usd'").get()).not.toBeNull();
    expect(db.query("SELECT mission_id FROM actions WHERE id = 'a1'").get()).toEqual({ mission_id: 1 });
    expect(db.query("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'one_open_mission_per_position'").get()).not.toBeNull();
    expect(db.query("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'mission_closed_stays'").get()).not.toBeNull();
  });
});

describe("0028 drop managers", () => {
  test("drops the managers table", () => {
    const db = new Database(":memory:", { strict: true });
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0027-mission-exploring") + 1));
    expect(db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'managers'").get()).not.toBeNull();
    migrate(db);
    expect(db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'managers'").get()).toBeNull();
  });
});

describe("0029 door counts trades", () => {
  test("backfills trade_id, drops effect, assets, display and the one-per-coin index, and keeps children", () => {
    const db = new Database(":memory:", { strict: true });
    db.run("PRAGMA foreign_keys = ON");
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0028-drop-managers") + 1));
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s1', 's', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'n', 'o', 'connected', 1)");
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'n', '1', '{}', 'installed', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'n', 'network', 'attached', 1)");
    db.run("INSERT INTO missions (id, sector_id, orb_id, thread_id, display, assets, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 1, 'ETH-USD', '[\"ETH-USD\"]', 'user', 'live', 'c-m1', 'h1', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, trade, state, started_by, created_at) VALUES ('act-open', 1, 1, 1, 1, 'trade', 'open', '{}', 'done', 'user', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, trade, state, started_by, created_at) VALUES ('act-close', 1, 1, 1, 1, 'trade', 'close', '{}', 'done', 'user', 2)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, trade, state, started_by, created_at) VALUES ('act-stop', 1, 1, 1, 1, 'trade', 'stop', '{}', 'done', 'user', 3)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, target_id, trade, state, started_by, created_at) VALUES ('act-cancel', 1, 1, 1, 1, 'cancel', 'cancel', 'act-stop', NULL, 'done', 'user', 4)");
    db.run("INSERT INTO journal (sector_id, seq, type, at, visible_at, by_kind, cause, content, mission_id) VALUES (1, 1, 'fill', 1, 1, 'door', 'act-open', '{\"mission_id\":1}', 1), (1, 2, 'fill', 2, 2, 'door', 'act-close', '{\"mission_id\":1}', 1)");
    migrate(db);
    expect(db.query("SELECT id, trade_id FROM actions ORDER BY created_at").all()).toEqual([
      { id: "act-open", trade_id: "act-open" },
      { id: "act-close", trade_id: "act-open" },
      { id: "act-stop", trade_id: "act-open" },
      { id: "act-cancel", trade_id: "act-open" },
    ]);
    expect(db.query("SELECT name FROM pragma_table_info('missions') WHERE name IN ('assets', 'display')").get()).toBeNull();
    expect(db.query("SELECT name FROM pragma_table_info('actions') WHERE name = 'effect'").get()).toBeNull();
    expect(db.query("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'one_open_mission_per_position'").get()).toBeNull();
    expect(db.query("SELECT mission_id FROM journal ORDER BY seq").all()).toEqual([{ mission_id: 1 }, { mission_id: 1 }]);
  });
});

describe("0030 deployment file", () => {
  test("adds file, save, surface and surface_hash, null on old rows", () => {
    const db = fresh();
    migrate(db);
    const cols = (db.query("SELECT name FROM pragma_table_info('deployments')").all() as { name: string }[]).map((c) => c.name);
    for (const c of ["file", "save", "surface", "surface_hash"]) expect(cols).toContain(c);
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 's', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'n', 'o', 'connected', 1)");
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 't', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v', 1)");
    db.run("INSERT INTO deployments (sector_id, version_id, trade, interval, state, command_id, command_hash, created_at) VALUES (1, 1, '{}', '1m', 'deployed', 'c-d', 'h', 1)");
    expect(db.query("SELECT file, save, surface, surface_hash FROM deployments").get()).toEqual({
      file: null,
      save: null,
      surface: null,
      surface_hash: null,
    });
  });
});

describe("0031 action ask", () => {
  test("adds ask_id, null on old rows, and refuses a second action of one ask on the same trade", () => {
    const db = fresh();
    migrate(db);
    const cols = (db.query("SELECT name FROM pragma_table_info('actions')").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("ask_id");
    db.exec("PRAGMA foreign_keys = OFF");
    const insert = (id: string, ask: string | null, trade: string) =>
      db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, trade_id, state, started_by, created_at, ask_id) VALUES (?, 1, 1, 1, 1, 'trade', NULL, NULL, ?, 'requested', 'composer', 1, ?)").run(id, trade, ask);
    insert("a", "ask-1", "t1");
    insert("b", "ask-1", "t2");
    insert("c", null, "t1");
    insert("d", null, "t1");
    expect(() => insert("e", "ask-1", "t1")).toThrow();
  });
});

describe("0043 old template shape", () => {
  test("drops blocks, entry, defaults, and needs while preserving rows and file", () => {
    const db = fresh();
    const idx = MIGRATIONS.findIndex((m) => m.id === "0043-old-template-shape");
    migrate(db, MIGRATIONS.slice(0, idx));
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 't', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, blocks, file, created_at) VALUES (1, 1, 'v-old', '[]', NULL, 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, blocks, file, created_at) VALUES (2, 1, 'v-new', '[]', '{\"tree\":{}}', 2)");
    expect(migrate(db, MIGRATIONS.slice(0, idx + 1))).toEqual(["0043-old-template-shape"]);
    const cols = (db.query("SELECT name FROM pragma_table_info('template_versions')").all() as { name: string }[]).map((c) => c.name);
    for (const gone of ["blocks", "entry", "defaults", "needs"]) expect(cols).not.toContain(gone);
    expect(cols).toContain("file");
    const rows = db.query("SELECT id, hash, file FROM template_versions ORDER BY id").all();
    expect(rows).toEqual([
      { id: 1, hash: "v-old", file: null },
      { id: 2, hash: "v-new", file: '{"tree":{}}' },
    ]);
  });
});

describe("0044 q5 drop legacy data", () => {
  test("rewrites legacy flat deployments.save into a version-hash-keyed map", () => {
    const db = fresh();
    const before = MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0044-q5-drop-legacy-data"));
    migrate(db, before);
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 's', 'paper', 'active', 1)");
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 't', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v-hash', '{\"tree\":{}}', 1)");
    db.run("INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, save, created_at) VALUES (1, 1, 1, 'deployed', 'c-d', 'h', '{\"version\":1,\"missions\":{}}', 1)");
    expect(migrate(db)).toEqual(["0044-q5-drop-legacy-data", "0045-sector-threads", "0046-network-and-data-threads", "0047-treasury-and-wallets", "0048-wallet-folders", "0049-solana-networks", "0050-hsk-orders-and-request-id", "0051-instances-and-bindings", "0052-versioned-store", "0053-wiring-approvals"]);
    const saved = (db.query("SELECT save FROM deployments WHERE id = 1").get() as { save: string }).save;
    expect(JSON.parse(saved)).toEqual({ "v-hash": '{"version":1,"missions":{}}' });
  });
});

describe("0050 hsk orders and request_id", () => {
  test("splits shared hsk-chain:orders:v1 into per-orb thread_storage, drops orphans, deletes old key, and adds wallet_sends.request_id", () => {
    const db = fresh();
    db.run("PRAGMA foreign_keys = ON");
    const before = MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0050-hsk-orders-and-request-id"));
    migrate(db, before);

    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'S', 'live', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (10, 1, 'c-oa', 'hsk-chain', 'Orb A', 'connected', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (20, 1, 'c-ob', 'hsk-chain', 'Orb B', 'connected', 1)");
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'hsk-chain', '1', '{}', 'installed', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (10, 10, 'h', 'hsk-chain', 'network', 'attached', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (20, 20, 'h', 'hsk-chain', 'network', 'attached', 1)");
    db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'c-m1', 'h', 1)");

    const addAction = (id: string, orbId: number, threadId: number) =>
      db.run(
        "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, ?, 1, ?, 'trade', '{}', ?, 'done', 'host', 1)",
        [id, orbId, threadId, `t-${id}`],
      );
    addAction("act-a-1", 10, 10);
    addAction("act-a-burned", 10, 10);
    addAction("act-b-1", 20, 20);

    // Pre-existing thread_storage on Orb A should be preserved & version incremented
    db.run(
      "INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES ('hsk-chain', 10, ?, 1, 3)",
      [JSON.stringify({ extra: "keep-me" })],
    );

    const legacy = JSON.stringify({
      orders: {
        "act-a-1": { batch_id: "0xaaa", state: "filled" },
        "act-b-1": { batch_id: "0xbbb", state: "resting" },
        "act-orphan": { batch_id: "0xdead", state: "resting" },
      },
      burned: {
        "act-a-burned": true,
        "act-orphan-burned": true,
      },
    });
    db.run(
      "INSERT INTO thread_store (thread, key, value, size, updated_at) VALUES ('hsk-chain', 'hsk-chain:orders:v1', ?, ?, 1)",
      [legacy, legacy.length],
    );

    const through50 = MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0050-hsk-orders-and-request-id") + 1);
    expect(migrate(db, through50)).toEqual(["0050-hsk-orders-and-request-id"]);

    const rowA = db.query("SELECT data, version FROM thread_storage WHERE thread = 'hsk-chain' AND orb_id = 10").get() as { data: string; version: number };
    expect(rowA.version).toBe(4);
    expect(JSON.parse(rowA.data)).toEqual({
      extra: "keep-me",
      orders: { "act-a-1": { batch_id: "0xaaa", state: "filled" } },
      burned: { "act-a-burned": true },
    });

    const rowB = db.query("SELECT data, version FROM thread_storage WHERE thread = 'hsk-chain' AND orb_id = 20").get() as { data: string; version: number };
    expect(rowB.version).toBe(1);
    expect(JSON.parse(rowB.data)).toEqual({
      orders: { "act-b-1": { batch_id: "0xbbb", state: "resting" } },
      burned: {},
    });

    expect(db.query("SELECT 1 FROM thread_store WHERE thread = 'hsk-chain' AND key = 'hsk-chain:orders:v1'").get()).toBeNull();
    const cols = (db.query("SELECT name FROM pragma_table_info('wallet_sends')").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("request_id");
    expect(db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'wallet_sends_request_id_idx'").get()).toBeTruthy();
  });
});

describe("0051 instances and bindings", () => {
  test("migrates threads, actions FK, sector_threads 0-orb survival, legacy_aad, template orb-id rewrite, and drops legacy tables", () => {
    const db = fresh();
    const before = MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === "0051-instances-and-bindings"));
    migrate(db, before);

    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s1', 's1', 'live', 'active', 1)");
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h-net', 'hsk-chain', '1.0.0', '{\"kind\":\"network\"}', 'installed', 1)");
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h-net2', 'binance-testnet', '1.0.0', '{\"kind\":\"network\"}', 'installed', 1)");
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h-data', 'reactive', '1.0.0', '{\"kind\":\"data\"}', 'installed', 1)");
    // Network thread with 0 orbs + network thread with 1 orb + data thread
    db.run("INSERT INTO sector_threads (sector_id, name, state, installed_at) VALUES (1, 'binance-testnet', 'installed', 1)");
    db.run("INSERT INTO sector_threads (sector_id, name, state, installed_at) VALUES (1, 'hsk-chain', 'installed', 1)");
    db.run("INSERT INTO sector_threads (sector_id, name, state, installed_at) VALUES (1, 'reactive', 'installed', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, name, network, state, created_at) VALUES (10, 1, 'c-o10', 'o10', 'hsk', 'connected', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (7, 10, 'h-net', 'hsk-chain', 'network', 'attached', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, thread_id, kind, trade_id, state, started_by, created_at) VALUES ('act-1', 1, 10, 7, 'trade', 't-1', 'done', 'door', 1)");
    db.run("INSERT INTO secrets (thread, orb_id, name, value, size, set_at) VALUES ('hsk-chain', 10, 'api_key', ?, 4, 1)", [new Uint8Array([1, 2, 3, 4])]);
    db.run("INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES ('hsk-chain', 10, '{\"k\":1}', 1, 2)");
    db.run("INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES ('orphan', 0, '{}', 1, 1)");
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t1', 'ht', 't1', 1)");
    const rawFile = JSON.stringify({ uses: { main: { orb: 10 }, feed: { thread: "reactive" } }, tree: {} });
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'old-hash', ?, 1)", [rawFile]);
    db.run("INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, file, created_at) VALUES (1, 1, 1, 'deployed', 'c-d1', 'hd', ?, 1)", [rawFile]);
    db.run("INSERT INTO deployment_lanes (deployment_id, connection, orb_id) VALUES (1, 'main', 10)");

    expect(migrate(db)).toEqual(["0051-instances-and-bindings", "0052-versioned-store", "0053-wiring-approvals"]);

    // Exact threads.id preserved on instances and orbs.instance_id
    const inst = db.query("SELECT id, sector_id, thread, release_hash, state FROM instances WHERE id = 7").get() as { id: number; sector_id: number; thread: string; release_hash: string; state: string };
    expect(inst).toEqual({ id: 7, sector_id: 1, thread: "hsk-chain", release_hash: "h-net", state: "attached" });
    const orb = db.query("SELECT instance_id FROM orbs WHERE id = 10").get() as { instance_id: number };
    expect(orb.instance_id).toBe(7);

    // Data thread instance created above MAX(threads.id); network thread with 0 orbs stays in sector_threads
    const dataInst = db.query("SELECT id, thread, release_hash FROM instances WHERE thread = 'reactive'").get() as { id: number; thread: string; release_hash: string };
    expect(dataInst.id).toBeGreaterThan(7);
    expect(dataInst.release_hash).toBe("h-data");
    const zeroOrbSt = db.query("SELECT state FROM sector_threads WHERE sector_id = 1 AND name = 'binance-testnet'").get() as { state: string };
    expect(zeroOrbSt.state).toBe("installed");

    // Secrets copied with exact legacy_aad
    const sec = db.query("SELECT instance_id, name, legacy_aad FROM instance_secrets WHERE instance_id = 7 AND name = 'api_key'").get() as { instance_id: number; name: string; legacy_aad: string };
    expect(sec.legacy_aad).toBe(JSON.stringify(["hsk-chain", 10, "api_key"]));

    // Storage copied; orphan orb_id=0 skipped
    const sto = db.query("SELECT data, version FROM instance_storage WHERE instance_id = 7").get() as { data: string; version: number };
    expect(sto).toEqual({ data: '{"k":1}', version: 2 });

    // deployment_bindings has both main (orb) and feed (data thread)
    const bindings = db.query("SELECT handle, instance_id FROM deployment_bindings WHERE deployment_id = 1 ORDER BY handle").all() as { handle: string; instance_id: number }[];
    expect(bindings).toEqual([
      { handle: "feed", instance_id: dataInst.id },
      { handle: "main", instance_id: 7 },
    ]);

    // Template version orb id rewritten to network thread name and rehashed
    const tv = db.query("SELECT file, hash FROM template_versions WHERE id = 1").get() as { file: string; hash: string };
    expect(JSON.parse(tv.file).uses.main).toEqual({ orb: "hsk-chain" });
    expect(tv.hash).not.toBe("old-hash");
  });
});
