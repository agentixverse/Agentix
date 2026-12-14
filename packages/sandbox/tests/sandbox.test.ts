import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { migrate, openDatabase } from "../../../host/src/infrastructure/database/connection";
import {
  autoInstallBundledThreads,
  installedRelease,
  sandboxesWithKit,
  socketFolderPath,
  spawnComposer,
  type ComposerHandle,
} from "../src/index";

setDefaultTimeout(30_000);

const REPO_ROOT = join(import.meta.dir, "../../..");
const THREADS_DIR = join(REPO_ROOT, "threads");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

function setupPaperSector(db: Database): { userId: number; sectorId: number } {
  const now = Date.now();
  const { id: userId } = db
    .query("INSERT INTO users (created_at) VALUES (?) RETURNING id")
    .get(now) as { id: number };
  const { id: sectorId } = db
    .query(
      "INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, policy, created_at) VALUES (?, ?, '', 'Paper', 'paper', 'active', '{}', ?) RETURNING id",
    )
    .get(userId, `cmd-sector-${now}-${Math.random()}`, now) as { id: number };
  return { userId, sectorId };
}

describe("@agentix/sandbox real workerd integration", () => {
  test("indicators thread spawns in workerd with globalOutbound=blocked and computes rsi, ema, atr", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "agx-sb-ind-"));
    const db = openDatabase(":memory:");
    migrate(db);
    const { sectorId } = setupPaperSector(db);

    const logs: Array<{ event: string; detail?: Record<string, unknown> }> = [];
    const log = (event: string, detail?: Record<string, unknown>) => logs.push({ event, detail });

    const installed = autoInstallBundledThreads(db, sectorId, THREADS_DIR, dataDir, log);
    const indicators = installedRelease(db, "indicators");
    expect(indicators).not.toBeNull();
    expect(indicators!.trusted_by).toBe("bundled");
    expect(indicators!.state).toBe("installed");
    expect(installed.some((r) => r.name === "indicators")).toBe(true);

    const sectorThreadRow = db
      .query("SELECT state FROM sector_threads WHERE sector_id = ? AND name = 'indicators'")
      .get(sectorId) as { state: string } | null;
    expect(sectorThreadRow?.state).toBe("installed");

    const { sandboxes, tools } = sandboxesWithKit({
      dataDir,
      db: () => db,
      log,
    });
    cleanups.push(async () => {
      await sandboxes.stopAll();
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    const target = {
      kind: "public" as const,
      thread: "indicators",
      releaseHash: indicators!.hash,
    };

    // Sample 40-bar series with realistic upward drift + oscillations
    const closes = Array.from({ length: 40 }, (_, i) => 100 + i * 0.8 + Math.sin(i * 0.7) * 3);
    const highs = closes.map((c, i) => c + 1.5 + (i % 3) * 0.4);
    const lows = closes.map((c, i) => c - 1.4 - (i % 2) * 0.3);

    const rsi = (await tools.call("indicators.rsi", { real: closes, time_period: 14 }, { host: true, target })) as number[];
    expect(Array.isArray(rsi)).toBe(true);
    expect(rsi.length).toBeGreaterThan(0);
    const lastRsi = rsi[rsi.length - 1]!;
    expect(lastRsi).toBeGreaterThan(0);
    expect(lastRsi).toBeLessThan(100);

    const ema = (await tools.call("indicators.ema", { real: closes, time_period: 10 }, { host: true, target })) as number[];
    expect(Array.isArray(ema)).toBe(true);
    expect(ema.length).toBeGreaterThan(0);
    expect(ema[ema.length - 1]!).toBeGreaterThan(100);

    const atr = (await tools.call(
      "indicators.atr",
      { high: highs, low: lows, close: closes, time_period: 14 },
      { host: true, target },
    )) as number[];
    expect(Array.isArray(atr)).toBe(true);
    expect(atr.length).toBeGreaterThan(0);
    expect(atr[atr.length - 1]!).toBeGreaterThan(0);

    // Verify workerd config enforces globalOutbound = "blocked"
    const configPath = join(dataDir, "sandboxes", `public-${indicators!.hash}`, "config.capnp");
    expect(existsSync(configPath)).toBe(true);
    const capnp = readFileSync(configPath, "utf8");
    expect(capnp).toContain('globalOutbound = "blocked"');
  });

  test("paper-net spawns in workerd wrapped by paper-kit.js and executes market buy", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "agx-sb-paper-"));
    const db = openDatabase(":memory:");
    migrate(db);
    const { sectorId } = setupPaperSector(db);

    const logs: Array<{ event: string; detail?: Record<string, unknown> }> = [];
    const log = (event: string, detail?: Record<string, unknown>) => logs.push({ event, detail });

    autoInstallBundledThreads(db, sectorId, THREADS_DIR, dataDir, log);
    const paperNet = installedRelease(db, "paper-net");
    expect(paperNet).not.toBeNull();
    expect(paperNet!.trusted_by).toBe("bundled");
    expect(paperNet!.state).toBe("installed");

    const now = Date.now();
    const { id: instanceId } = db
      .query(
        "INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, 'paper-net', ?, 'attached', ?) RETURNING id",
      )
      .get(sectorId, paperNet!.hash, now) as { id: number };

    const paperSeed = {
      starting: [
        { asset: "paper:usdc", decimals: 6, amount: "10000000000" }, // 10,000 USDC
      ],
    };
    const { id: orbId } = db
      .query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, network, name, context, state, policy, paper, instance_id, created_at)
         VALUES (?, ?, '', 'paper', 'Paper Account', '', 'connected', '{}', ?, ?, ?) RETURNING id`,
      )
      .get(sectorId, `cmd-orb-${now}`, JSON.stringify(paperSeed), instanceId, now) as { id: number };

    const { sandboxes, tools } = sandboxesWithKit({
      dataDir,
      db: () => db,
      log,
    });
    cleanups.push(async () => {
      await sandboxes.stopAll();
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    const target = {
      kind: "instance" as const,
      instanceId,
      sectorId,
      thread: "paper-net",
      releaseHash: paperNet!.hash,
      orbId,
    };

    // 1. instruments
    const instruments = (await tools.call("paper-net.instruments", {}, { host: true, target })) as Array<{
      assets: [string, string];
      kind: string;
    }>;
    expect(Array.isArray(instruments)).toBe(true);
    expect(instruments.length).toBeGreaterThan(0);
    const ethUsdc = instruments.find((i) => i.assets[0] === "paper:eth" && i.assets[1] === "paper:usdc") ?? instruments[0]!;
    const pair = ethUsdc.assets;

    // 2. quote
    const quote = (await tools.call("paper-net.quote", { assets: pair }, { host: true, target })) as {
      bid: string;
      ask: string;
      as_of: number;
    };
    expect(Number(quote.bid)).toBeGreaterThan(0);
    expect(Number(quote.ask)).toBeGreaterThanOrEqual(Number(quote.bid));

    // 3. bars
    const bars = (await tools.call(
      "paper-net.bars",
      { assets: pair, interval: "1h", from: now - 24 * 3600_000, to: now },
      { host: true, target },
    )) as { items: Array<{ time: number; body: { open: number; high: number; low: number; close: number; volume: number } }> };
    expect(Array.isArray(bars.items)).toBe(true);
    expect(bars.items.length).toBeGreaterThan(0);

    // 4. open_account (through paper-kit.js)
    await sandboxes.openPaperAccount(orbId);

    // 5. statement before trade
    const before = await sandboxes.statementOf(orbId, null);
    const usdcBefore = before.balances.find((b) => b.asset === "paper:usdc");
    expect(usdcBefore).toBeDefined();
    expect(BigInt(usdcBefore!.amount)).toBe(10_000_000_000n);

    // Verify paper-entry.js is wrapping worker.js
    const kitEntry = readFileSync(join(dataDir, "sandboxes", `instance-${instanceId}`, "logic", "kit-entry.js"), "utf8");
    expect(kitEntry).toContain("./paper-entry.js");

    // 6. Execute a market buy through trade (caller must be door)
    const report = (await tools.call(
      "paper-net.trade",
      {
        action_id: `act-buy-${now}`,
        spot: {
          assets: pair,
          side: "buy",
          type: "market",
          qty: { asset: pair[0], decimals: 18, amount: "100000000000000000" }, // 0.1 ETH
        },
      },
      { door: true, target },
    )) as { state: string; moved?: Array<{ asset: string; amount: string }> };
    expect(report.state).toBe("filled");

    // 7. statement after trade reflects ETH gained and USDC spent
    const after = await sandboxes.statementOf(orbId, null);
    const ethAfter = after.balances.find((b) => b.asset === pair[0]);
    const usdcAfter = after.balances.find((b) => b.asset === "paper:usdc");
    expect(ethAfter).toBeDefined();
    expect(BigInt(ethAfter!.amount)).toBeGreaterThan(0n);
    expect(usdcAfter).toBeDefined();
    expect(BigInt(usdcAfter!.amount)).toBeLessThan(10_000_000_000n);
  });

  test("spawnComposer runs composer.wasm in workerd with globalOutbound=blocked and cleans up", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "agx-sb-comp-"));
    let handle: ComposerHandle | null = null;
    cleanups.push(async () => {
      if (handle) await handle.stop();
      rmSync(dataDir, { recursive: true, force: true });
    });

    const seen: string[] = [];
    handle = await spawnComposer({
      deploymentId: 42,
      dataDir,
      handlers: {
        bus: async (p) => {
          seen.push("bus");
          return { ok: "bus", p };
        },
        trade: async (p) => {
          seen.push("trade");
          return { ok: "trade", p };
        },
        storage: async (p) => {
          seen.push("storage");
          return { ok: "storage", p };
        },
        agent: async (p) => {
          seen.push("agent");
          return { ok: "agent", p };
        },
      },
    });

    const capnp = readFileSync(join(handle.dir, "config.capnp"), "utf8");
    expect(capnp).toContain('globalOutbound = "blocked"');

    // Minimal agentix: 2 strategy
    const strategyFile = JSON.stringify({
      agentix: 2,
      name: "clock-smoke",
      directions: "Take a clock tick inside workerd.",
      uses: { source: { thread: "clock" } },
      rooms: { tick: { from: "source", room: "clock.1s", last: 1, wake: "each" } },
      tree: {
        id: "root",
        kind: "line",
        children: [{ id: "ready", kind: "let", values: { ready: "true" } }],
      },
    });

    const loaded = await handle.load(strategyFile, "null");
    expect(loaded.refused ?? []).toEqual([]);
    expect(loaded.rooms.some((r) => r.room === "clock.1s")).toBe(true);

    const idle = await handle.next();
    expect(idle.answer).toBe("idle");

    await handle.take({ kind: "clock", id: "clk-1", room: "clock.1s", time: 1_700_000_000_000 });
    const commit = await handle.next();
    expect(commit.answer).toBe("commit");

    const socketsDir = handle.sockets;
    const composerDir = handle.dir;
    expect(existsSync(socketsDir)).toBe(true);

    // Shutdown cleanly and verify zero orphan processes or socket dirs
    await handle.stop();
    handle = null;

    expect(existsSync(socketsDir)).toBe(false);
    expect(existsSync(socketFolderPath(dataDir))).toBe(false);

    const ps = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout;
    const orphans = ps.split("\n").filter((line) => line.includes(`workerd serve ${composerDir}`));
    expect(orphans).toEqual([]);
  });
});
