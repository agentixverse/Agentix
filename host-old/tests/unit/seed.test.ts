import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig } from "../../src/infrastructure/config";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { discoverReleases, listReleases } from "../../src/threads/releases";
import { seedDefaults } from "../../src/composition/seed";
import { createMoneyViews } from "../../src/trading/figures";
import * as sectors from "../../src/tradespace/sectors";
import * as orbs from "../../src/tradespace/orbs";
import { listDeployments, listTemplateFiles } from "../../src/reflex/commands";

const THREADS_DIR = resolve(import.meta.dir, "../../../threads");

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), "agx-seed-test-"));
  const db = openDatabase(join(dir, "agentix.db"));
  migrate(db);
  discoverReleases(db, THREADS_DIR, dir, () => {});
  return {
    db,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("seedDefaults", () => {
  test("is off by default in loadConfig", () => {
    expect(loadConfig({}).seedDefaults).toBe(false);
    expect(loadConfig({ AGENTIX_SEED_DEFAULTS: "0" }).seedDefaults).toBe(false);
    expect(loadConfig({ AGENTIX_SEED_DEFAULTS: "1" }).seedDefaults).toBe(true);
  });

  test("seeds bundled threads, paper sector, connected orb, template, and approved deployment on fresh DB", async () => {
    const { db, cleanup } = freshDb();
    try {
      const connected: number[] = [];
      const first = await seedDefaults(db, { onOrbCreated: async (id) => { connected.push(id); } });
      expect(first.seeded).toBe(true);
      if (!first.seeded) return;

      const installed = listReleases(db).filter((r) => r.state === "installed").map((r) => r.name);
      expect(installed).toContain("paper-net");
      expect(installed).toContain("paper-dex");
      expect(installed).toContain("indicators");
      expect(installed).toContain("binance-testnet");

      const allSectors = sectors.listSectors(db);
      expect(allSectors).toHaveLength(1);
      expect(allSectors[0]!.name).toBe("Paper Trading");
      expect(allSectors[0]!.mode).toBe("paper");

      const allOrbs = orbs.listOrbs(db, first.sectorId);
      expect(allOrbs).toHaveLength(1);
      expect(allOrbs[0]!.name).toBe("Paper Desk");
      expect(allOrbs[0]!.state).toBe("connected");
      expect(connected).toEqual([first.orbId]);

      const templates = listTemplateFiles(db, { sectorId: first.sectorId });
      expect(templates).toHaveLength(1);
      expect(templates[0]!.name).toBe("sol-pullback");

      const deployments = listDeployments(db, { sectorId: first.sectorId });
      expect(deployments).toHaveLength(1);
      expect(deployments[0]!.state).toBe("deployed");

      // Seeded paper orb balances are immediately readable from orbBalances().
      const views = createMoneyViews({ db, price: async () => null });
      const orbBals = await views.orbBalances(first.orbId);
      expect(orbBals.map((b) => ({ asset: b.asset, amount: b.amount.amount, decimals: b.amount.decimals }))).toEqual([
        { asset: "paper:usdc", amount: "10000000000", decimals: 6 },
        { asset: "fiat:usd", amount: "100000000000", decimals: 8 },
      ]);

      // Idempotent on second boot: no duplicates.
      const second = await seedDefaults(db, { onOrbCreated: async (id) => { connected.push(id); } });
      expect(second.seeded).toBe(false);
      expect(sectors.listSectors(db)).toHaveLength(1);
      expect(orbs.listOrbs(db, first.sectorId)).toHaveLength(1);
      expect(listTemplateFiles(db, { sectorId: first.sectorId })).toHaveLength(1);
      expect(listDeployments(db, { sectorId: first.sectorId })).toHaveLength(1);
    } finally {
      cleanup();
    }
  });
});
