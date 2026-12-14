import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { IllegalMove, StaleMove, isOneOf, machine, move, row, rows, sqlList, stateSchema } from "@agentix/kernel";

const boot = machine("boot", { recovering: ["open", "down"], open: ["down"], down: [] });

function table(state = "recovering") {
  const db = new Database(":memory:", { strict: true });
  db.run(`CREATE TABLE boots (id INTEGER PRIMARY KEY, state TEXT NOT NULL ${boot.check("state")}, opened_at INTEGER) STRICT`);
  const { id } = db.query("INSERT INTO boots (state) VALUES (?) RETURNING id").get(state) as { id: number };
  return { db, id };
}

describe("machine", () => {
  test("refuses a move the table doesn't list", () => {
    expect(() => boot.assert("down", "open")).toThrow(IllegalMove);
    expect(boot.can("recovering", "open")).toBe(true);
    expect(boot.can("open", "recovering")).toBe(false);
  });

  test("move applies a listed move and its extra columns", () => {
    const { db, id } = table();
    move(db, boot, "boots", id, "recovering", "open", { opened_at: 42 });
    expect(db.query("SELECT state, opened_at FROM boots").get()).toEqual({ state: "open", opened_at: 42 });
  });

  test("move refuses if the row already moved, and changes nothing", () => {
    const { db, id } = table("open");
    expect(() => move(db, boot, "boots", id, "recovering", "open")).toThrow(StaleMove);
    expect(db.query("SELECT state FROM boots").get()).toEqual({ state: "open" });
  });

  test("the check text is built from the table", () => {
    expect(machine("m", { a: ["b"], b: [] }).check("state")).toBe("CHECK (state IN ('a', 'b'))");
  });
});

describe("named sets of states", () => {
  test("final and into are read from the moves, so they can't drift from them", () => {
    expect(boot.final).toEqual(["down"]);
    expect(boot.into("down")).toEqual(["recovering", "open"]);
    expect(boot.into("recovering")).toEqual([]);
  });

  test("a set narrows a state and becomes SQL", () => {
    const s: string = "open";
    expect(isOneOf(boot.into("down"), s)).toBe(true);
    expect(isOneOf(boot.final, s)).toBe(false);
    expect(sqlList(boot.into("down"))).toBe("('recovering', 'open')");
  });

  test("rows are parsed, and a stored state that isn't the machine's is refused", () => {
    const Boot = z.object({ id: z.number(), state: stateSchema(boot) });
    const { db, id } = table();
    expect(row(Boot, db.query("SELECT id, state FROM boots WHERE id = ?").get(id))).toEqual({ id, state: "recovering" });
    expect(row(Boot, db.query("SELECT id, state FROM boots WHERE id = ?").get(id + 1))).toBeNull();
    expect(rows(Boot, db.query("SELECT id, state FROM boots").all())).toHaveLength(1);
    expect(() => row(Boot, { id: 1, state: "asleep" })).toThrow();
  });
});
