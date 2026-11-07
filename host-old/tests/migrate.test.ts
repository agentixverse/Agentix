import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { assertChecksMatch, migrate } from "../src/infrastructure/database";
import { machine } from "@agentix/kernel";
import type { Migration } from "../src/infrastructure/migrations";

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
      "0020-revoking"]);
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
});
