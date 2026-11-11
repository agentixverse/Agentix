import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "../src/infrastructure/database";
import { STORED, sandboxMachine } from "../src/lifecycle/machines";

function migrated() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  return db;
}
const newBoot = (db: Database, state = "recovering") =>
  (db.query("INSERT INTO boots (state, pid, started_at) VALUES (?, 1, 1) RETURNING id").get(state) as { id: number }).id;

describe("machine", () => {
  test("the real database rejects a state the machine doesn't have", () => {
    const db = migrated();
    expect(() => newBoot(db, "paused")).toThrow();
  });

  test("every machine in code is the one drawn on the docs page", () => {
    const page = readFileSync(join(import.meta.dir, "../../docs/reference/laws/state-machine.mdx"), "utf8");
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
