// An orb's thread follows its name's installed release (state machine, Attachment): the pin only moves to a newer
// release, and never to one that makes a different network. proves: threads/manifest.1
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { Manifest } from "../../src/threads/manifest";
import { admit, followInstalled, installedRelease, trustRelease } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { installSectorThread } from "../../src/tradespace/sector-threads";

const net = (version: string, more: object = {}) =>
  Manifest.parse({ name: "pin-net", version, author: "t", hosts: [], permissions: [], account: "A test venue.", network: { id: "pin", custody: "thread" }, capabilities: { simulated: true }, ...more });

function world() {
  const db = new Database(":memory:");
  migrate(db);
  admit(db, net("1.0.0"), {}, sha256("pin-1"), () => {});
  const { sector } = createSector(db, { command_id: "s", name: "S", mode: "paper" });
  installSectorThread(db, sector.id, "pin-net");
  const { orb } = createOrb(db, { command_id: "o", sector_id: sector.id, name: "O", network: "pin-net" });
  const pin = () => (db.query("SELECT i.release_hash FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.id = ?").get(orb.id) as { release_hash: string }).release_hash;
  return { db, orb, pin };
}

describe("an orb's thread follows its installed release", () => {
  test("an update that installs on its own moves the orb's thread to it", () => {
    const { db, pin } = world();
    admit(db, net("1.1.0"), {}, sha256("pin-2"), () => {});
    expect(pin()).toBe(sha256("pin-2"));
  });

  test("an update that waits for you moves nothing until you trust it", () => {
    const { db, pin } = world();
    admit(db, net("2.0.0", { permissions: ["store"] }), {}, sha256("pin-3"), () => {});
    expect(pin()).toBe(sha256("pin-1"));
    trustRelease(db, sha256("pin-3"));
    expect(pin()).toBe(sha256("pin-3"));
  });

  test("a release that would make a different network moves nothing", () => {
    const { db, pin } = world();
    db.query("UPDATE orbs SET state = 'connected'").run();
    const other = installedRelease(db, "pin-net")!;
    expect(followInstalled(db, { ...other, hash: "elsewhere", manifest: { ...other.manifest, network: { id: "other", custody: "thread" } } })).toEqual([]);
    expect(pin()).toBe(sha256("pin-1"));
  });
});
