import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { discoverReleases, listReleases, trustRelease } from "../../src/threads/releases";
import { createTemplateFile, listTemplateFiles } from "../../src/reflex/commands";
import * as sectors from "../../src/tradespace/sectors";
import * as orbs from "../../src/tradespace/orbs";
import { createTrading } from "../../src/trading/trading";
import { standingKills } from "../../src/trading/kills";
import { missionsOfSector } from "../../src/trading/mission-list";
import { installEverything } from "../fixtures/install";

const THREADS_DIR = resolve(import.meta.dir, "../../../threads");
const SMC_FILE = readFileSync(resolve(import.meta.dir, "../../../templates/sol-smc-sweep.json"), "utf8");

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), "agx-tpl-orb-iso-"));
  const db = openDatabase(join(dir, "agentix.db"));
  migrate(db);
  discoverReleases(db, THREADS_DIR, dir, () => {});
  for (const name of ["paper-net", "binance-testnet", "indicators"]) {
    const rel = listReleases(db).find((r) => r.name === name && r.state === "scanned");
    if (rel) trustRelease(db, rel.hash);
  }
  return {
    db,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("Undeployed template visibility & unconnected orb login_refused isolation", () => {
  test("listTemplateFiles immediately returns undeployed templates created via createTemplateFile", () => {
    const { db, cleanup } = freshDb();
    try {
      const { template } = createTemplateFile(db, {
        command_id: "iso:tpl:smc",
        name: "SOL SMC Sweep (5m)",
        file: SMC_FILE,
      });
      const listed = listTemplateFiles(db);
      const found = listed.find((e) => e.template_id === template.id);
      expect(found).toBeDefined();
      expect(found!.name).toBe("SOL SMC Sweep (5m)");
      expect(found!.sectors).toEqual([]);
      expect(found!.pairs).toEqual([{ via: "main", assets: ["binance:SOL", "binance:USDT"], mode: "spot" }]);
    } finally {
      cleanup();
    }
  });

  test("threadSaid('unauthorized') does NOT raise login_refused on a created orb, but DOES on a connected orb", () => {
    const { db, cleanup } = freshDb();
    try {
      const { sector } = sectors.createSector(db, { command_id: "iso:sec", name: "Paper", mode: "paper" });
      installEverything(db, sector.id);
      const { orb } = orbs.createOrb(db, {
        command_id: "iso:orb",
        sector_id: sector.id,
        name: "Binance Testnet",
        network: "binance-testnet",
      });
      expect(orb.state).toBe("created");

      const trading = createTrading({
        db: () => db,
        log: () => {},
        sandboxes: {} as never,
        drainMs: 0,
        valuation: {} as never,
        evaluate: (async () => ({ kind: "ok", value: false })) as never,
        dataDir: tmpdir(),
      });

      // Created (unconnected) orb must NOT raise login_refused
      trading.threadSaid({ kind: "instance", instance_id: orb.instance_id!, sector_id: sector.id, orb_id: orb.id, thread: "binance-testnet", release_hash: "" }, "unauthorized", true);
      expect(standingKills(db, sector.id)).toEqual([]);

      // Once connected, an unauthorized reply MUST raise login_refused
      orbs.connected(db, orb.id, null);
      trading.threadSaid({ kind: "instance", instance_id: orb.instance_id!, sector_id: sector.id, orb_id: orb.id, thread: "binance-testnet", release_hash: "" }, "unauthorized", true);
      const kills = standingKills(db, sector.id);
      expect(kills.length).toBe(1);
      expect(kills[0]!.reason).toBe("login_refused");
      expect(kills[0]!.scope).toEqual({ kind: "orb", id: orb.id });
    } finally {
      cleanup();
    }
  });

  test("missionsOfSector strictly attributes Orb #1 and Orb #2 missions via actions and deployment_bindings", async () => {
    const { db, cleanup } = freshDb();
    try {
      const { sector } = sectors.createSector(db, { command_id: "iso:m:sec", name: "Paper", mode: "paper" });
      installEverything(db, sector.id);
      const { orb: orb1 } = orbs.createOrb(db, {
        command_id: "iso:m:orb1",
        sector_id: sector.id,
        name: "Paper Desk",
        network: "paper-net",
        starting: [{ asset: "fiat:usd", amount: "100000000000", decimals: 8 }],
      });
      const { orb: orb2 } = orbs.createOrb(db, {
        command_id: "iso:m:orb2",
        sector_id: sector.id,
        name: "Binance Testnet",
        network: "binance-testnet",
      });

      const { template } = createTemplateFile(db, {
        command_id: "iso:m:tpl",
        name: "SOL SMC Sweep (5m)",
        file: SMC_FILE,
      });
      expect(template.id).toBeGreaterThan(0);

      // Create two deployments in the same sector: one bound to orb1, one bound to orb2
      db.query(
        "INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, created_at) VALUES (10, ?, ?, 'deployed', 'dep:10', 'h10', 1000)",
      ).run(sector.id, template.version_id);
      db.query(
        "INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (10, 'main', ?)",
      ).run(orb1.instance_id!);

      db.query(
        "INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, created_at) VALUES (20, ?, ?, 'deployed', 'dep:20', 'h20', 2000)",
      ).run(sector.id, template.version_id);
      db.query(
        "INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (20, 'main', ?)",
      ).run(orb2.instance_id!);

      // Mission 101 on orb1 (exploring, attributed via deployment_bindings)
      db.query(
        "INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (101, ?, 10, ?, 'composer', 'exploring', 'm:101', 'hm101', 1100)",
      ).run(sector.id, template.version_id);

      // Mission 102 on orb2 (exploring, attributed via deployment_bindings)
      db.query(
        "INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (102, ?, 20, ?, 'composer', 'exploring', 'm:102', 'hm102', 2200)",
      ).run(sector.id, template.version_id);

      const list = await missionsOfSector(db, sector.id, null);
      // Newest-first ordering
      expect(list.map((m) => m.id)).toEqual([102, 101]);

      const m2 = list.find((m) => m.id === 102)!;
      expect(m2.orb_id).toBe(orb2.id);
      expect(m2.orb_ids).toEqual([orb2.id]);
      expect(m2.created_at).toBe(2200);

      const m1 = list.find((m) => m.id === 101)!;
      expect(m1.orb_id).toBe(orb1.id);
      expect(m1.orb_ids).toEqual([orb1.id]);
      expect(m1.created_at).toBe(1100);
    } finally {
      cleanup();
    }
  });
});
