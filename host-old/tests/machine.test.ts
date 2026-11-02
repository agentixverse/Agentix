import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "../src/infrastructure/database";
import { IllegalMove, StaleMove, machine, move } from "../src/lifecycle/machine";
import { STORED, hostMachine, sandboxMachine } from "../src/lifecycle/machines";

function migrated() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  return db;
}
const newBoot = (db: Database, state = "recovering") =>
  (db.query("INSERT INTO boots (state, pid, started_at) VALUES (?, 1, 1) RETURNING id").get(state) as { id: number }).id;

describe("machine", () => {
  test("refuses a move the table doesn't list", () => {
    expect(() => hostMachine.assert("down", "open")).toThrow(IllegalMove);
    expect(hostMachine.can("recovering", "open")).toBe(true);
    expect(hostMachine.can("open", "recovering")).toBe(false);
  });

  test("move applies a listed move and its extra columns", () => {
    const db = migrated();
    const id = newBoot(db);
    move(db, hostMachine, "boots", id, "recovering", "open", { opened_at: 42 });
    expect(db.query("SELECT state, opened_at FROM boots").get()).toEqual({ state: "open", opened_at: 42 });
  });

  test("move refuses if the row already moved, and changes nothing", () => {
    const db = migrated();
    const id = newBoot(db, "open");
    expect(() => move(db, hostMachine, "boots", id, "recovering", "open")).toThrow(StaleMove);
    expect(db.query("SELECT state FROM boots").get()).toEqual({ state: "open" });
  });

  test("the real database rejects a state the machine doesn't have", () => {
    const db = migrated();
    expect(() => newBoot(db, "paused")).toThrow();
  });

  test("the check text is built from the table", () => {
    expect(machine("m", { a: ["b"], b: [] }).check("state")).toBe("CHECK (state IN ('a', 'b'))");
  });

  test("every machine in code is the one drawn on the docs page", () => {
    const page = readFileSync(join(import.meta.dir, "../../docs/project/state-machine.mdx"), "utf8");
    const blocks = [...page.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((m) => m[1]!);
    for (const m of [...STORED.map((s) => s.machine), sandboxMachine]) {
      const block = blocks.find((b) => b.includes(`%% machine: ${m.name}\n`))!;
      const drawn = [...block.matchAll(/^\s*(\w+) --> (\w+)/gm)].map((x) => `${x[1]}>${x[2]}`).sort();
      const states = m.states as readonly string[];
      const can = m.can as (a: string, b: string) => boolean;
      const code = states.flatMap((a) => states.filter((b) => can(a, b)).map((b) => `${a}>${b}`)).sort();
      expect(code).toEqual(drawn);
    }
  });
});
