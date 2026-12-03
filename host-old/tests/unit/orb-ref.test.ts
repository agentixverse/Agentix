// A strategy names its orb by id (composer/orb-ref.ts): `"main": { "orb": 1 }` runs through orb 1's network thread,
// the id is its lane, and a version stores the id as written.
import { Database } from "bun:sqlite";
import { sha256 } from "@agentix/kernel";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bindOrbs, orbIdsOfFile, withOrbIds } from "../../src/composer/orb-ref";
import { migrate } from "../../src/infrastructure/database";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { Refusal } from "../../src/tradespace/errors";
import { createOrb } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { createSector } from "../../src/tradespace/sectors";

const THREADS = join(import.meta.dir, "../../../threads");

function world() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  for (const name of ["paper-net"]) {
    const m = JSON.parse(readFileSync(join(THREADS, name, "agx.json"), "utf8"));
    admit(db, Manifest.parse(m), {}, sha256(JSON.stringify(m)), () => {});
  }
  const sector = createSector(db, { command_id: "s", name: "S", mode: "paper" }).sector;
  installSectorThread(db, sector.id, "paper-net");
  installSectorThread(db, sector.id, "paper-net");
  const orb = createOrb(db, { command_id: "o", sector_id: sector.id, name: "gg", network: "paper-net" }).orb;
  return { db, orb: orb.id };
}

const file = (orb: unknown) => JSON.stringify({ agentix: 2, name: "x", uses: { main: { orb }, ind: { thread: "indicators" } }, tree: { id: "r", kind: "line", children: [] } });

describe("orb ids in a strategy file", () => {
  test("an id binds to its orb's network thread, and the bindings come back", () => {
    const { db, orb } = world();
    const bound = bindOrbs(db, file(orb));
    expect(JSON.parse(bound.file).uses).toEqual({ main: { orb: "paper-net" }, ind: { thread: "indicators" } });
    expect(bound.orbs).toEqual({ main: orb });
  });

  test("a thread name passes through untouched", () => {
    const { db } = world();
    const f = file("paper-net");
    expect(bindOrbs(db, f)).toEqual({ file: f, orbs: {} });
  });

  test("an id with no orb is refused, by handle", () => {
    const { db } = world();
    expect(() => bindOrbs(db, file(99))).toThrow(Refusal);
    expect(() => bindOrbs(db, file(99))).toThrow("uses.main: there is no orb 99");
  });

  test("a checked file gets its ids back, so the version stores what was written", () => {
    const { db, orb } = world();
    const bound = bindOrbs(db, file(orb));
    expect(orbIdsOfFile(withOrbIds(bound.file, bound.orbs))).toEqual({ main: orb });
  });
});
