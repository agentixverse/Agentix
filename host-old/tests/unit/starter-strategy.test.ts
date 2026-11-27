import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { discoverReleases, listReleases, trustRelease } from "../../src/threads/releases";
import { composerCheck } from "../../src/composer/wasm";
import { installedSurface } from "../../src/composer/surface";
import { approveDeployment, createDeployment, createTemplateFile, readDeployment } from "../../src/reflex/commands";
import * as sectors from "../../src/tradespace/sectors";
import * as orbs from "../../src/tradespace/orbs";
import { batchEvents, inTestOfFile, unsuppliedConnections } from "../../src/reflex/studio";
import { replayBatch } from "../../src/reflex/replay";
import { Manifest } from "../../src/threads/manifest";
import { venueSupportsStopLoss } from "../../src/trading/expectations";

const THREADS_DIR = resolve(import.meta.dir, "../../../threads");
const SAMPLE_STRATEGY_PATH = resolve(import.meta.dir, "../../../templates/sol-pullback.json");
const SAMPLE_STRATEGY = JSON.parse(readFileSync(SAMPLE_STRATEGY_PATH, "utf8"));

function trustBundled(db: ReturnType<typeof openDatabase>) {
  for (const name of ["paper-net", "paper-dex", "indicators", "binance-testnet"]) {
    const rel = listReleases(db).find((r) => r.name === name && r.state === "scanned");
    if (rel) trustRelease(db, rel.hash);
  }
}

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), "agx-starter-test-"));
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

function collectNodes(node: any, out: any[] = []): any[] {
  out.push(node);
  for (const child of node.children ?? []) collectNodes(child, out);
  return out;
}

describe("Full starter strategy (sol-pullback on paper-dex)", () => {
  test("templates/sol-pullback.json passes Composer checks with 0 refusals and deploys cleanly with open values", async () => {
    const { db, cleanup } = freshDb();
    try {
      trustBundled(db);
      const { sector } = sectors.createSector(db, { command_id: "t:sec", name: "Paper Trading", mode: "paper" });
      const { orb } = orbs.createOrb(db, {
        command_id: "t:orb",
        sector_id: sector.id,
        name: "Paper Desk",
        network: "paper-net",
        extensions: ["paper-dex"],
        starting: [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }],
      });
      orbs.connected(db, orb.id, null);

      const { surface } = installedSurface(db);
      const file = JSON.stringify(SAMPLE_STRATEGY);
      const check = composerCheck(file, surface) as { passed: boolean; refusals?: unknown[] };
      expect(check.refusals ?? []).toEqual([]);
      expect(check.passed).toBe(true);

      const { template } = createTemplateFile(db, { command_id: "t:tpl", name: "SOL Pullback Starter", file });
      const { deployment } = createDeployment(db, {
        command_id: "t:dep",
        version_id: template.version_id,
        orb_id: orb.id,
        interval: "1m",
        values: { max_hold_ms: 1_800_000 },
      });
      approveDeployment(db, deployment.id, deployment.values_hash);

      const dep = readDeployment(db, deployment.id);
      expect(dep.state).toBe("deployed");
      expect(dep.interval).toBe("1m");
      const rawRow = db.query("SELECT fitted FROM deployments WHERE id = ?").get(deployment.id) as { fitted: string | null };
      expect(JSON.parse(rawRow.fitted ?? "{}")?.values?.max_hold_ms).toBe(1_800_000);
    } finally {
      cleanup();
    }
  });

  test("exercises every group type (line, if, all), every block type (logic, listen, order), and every connection kind", () => {
    const nodes = collectNodes(SAMPLE_STRATEGY.tree);
    const types = new Set(nodes.map((n) => n.type).filter(Boolean));
    expect(types.has("line")).toBe(true);
    expect(types.has("if")).toBe(true);
    expect(types.has("all")).toBe(true);
    expect(types.has("logic")).toBe(true);
    expect(types.has("listen")).toBe(true);
    expect(types.has("order")).toBe(true);

    // Branch with guard + else branch without guard
    const ifNode = nodes.find((n) => n.type === "if");
    expect(ifNode?.children?.length).toBe(2);
    expect(typeof ifNode.children[0].guard).toBe("string");
    expect(ifNode.children[1].guard).toBeUndefined();

    // Key block capabilities
    expect(nodes.some((n) => n.keep && Object.keys(n.keep).length >= 3)).toBe(true);
    expect(nodes.some((n) => n.asks_scout === "go")).toBe(true);
    expect(nodes.some((n) => n.asks_user === "go")).toBe(true);
    expect(nodes.some((n) => n.type === "listen" && n.notify === true && n.on === "quotes")).toBe(true);
    expect(nodes.some((n) => n.type === "order" && n.no_return === true)).toBe(true);
    expect(nodes.some((n) => n.type === "order" && n.fields?.type === "stop_loss" && n.fields?.qty === "held")).toBe(true);
    expect(nodes.some((n) => Array.isArray(n.on_pass) && n.on_pass.length > 0)).toBe(true);

    // All connection kinds: room (x2), function (x3), value (written/scout/open), trade (with modifiers.out)
    const conns = Object.values(SAMPLE_STRATEGY.connections) as Record<string, any>[];
    expect(conns.filter((c) => typeof c.room === "string").length).toBeGreaterThanOrEqual(2);
    expect(conns.filter((c) => typeof c.function === "string").length).toBe(3);
    const setBys = new Set(conns.filter((c) => "value" in c).map((c) => c.set_by));
    expect(setBys.has("written")).toBe(true);
    expect(setBys.has("scout")).toBe(true);
    expect(setBys.has("open")).toBe(true);
    const tradeConn = conns.find((c) => typeof c.trade === "string");
    expect(tradeConn?.trade).toBe("paper-dex");
    expect(tradeConn?.assets).toEqual(["paper:sol", "paper:usdc"]);
    expect(Array.isArray(tradeConn?.modifiers?.out) && tradeConn.modifiers.out.length).toBe(1);
  });

  test("replays cleanly through Studio / Composer with zero CEL or missing-asset errors", async () => {
    const { db, cleanup } = freshDb();
    try {
      trustBundled(db);

    const { surface } = installedSurface(db);
    const file = JSON.stringify(SAMPLE_STRATEGY);
    const paperManifest = Manifest.parse(JSON.parse(readFileSync(`${THREADS_DIR}/paper-dex/agx.json`, "utf8")));
    const indicatorsManifest = Manifest.parse(JSON.parse(readFileSync(`${THREADS_DIR}/indicators/agx.json`, "utf8")));

      // Check in_test disarming for live quote room
      const { disarmed } = inTestOfFile(file, { market: paperManifest, trade: paperManifest.capabilities.trade ?? {}, dataThreads: [indicatorsManifest] });
    expect(disarmed.some((d) => d.block === "quotes" && d.in_test === "block")).toBe(true);

    // Build 80 1h bars with an uptrend followed by a pullback and recovery
    const T0 = Date.UTC(2026, 0, 1);
    const H = 3_600_000;
    const bars: [number, number, number, number, number, number][] = [];
    for (let i = 0; i < 80; i++) {
      // Gentle uptrend from 180 -> 220, dip around bar 55-60, then rally to 245
      let close = 180 + i * 0.7;
      if (i >= 55 && i <= 60) close -= (i - 54) * 2.5;
      else if (i > 60) close = 212 + (i - 60) * 2.0;
      const open = i === 0 ? close : bars[i - 1]![4];
      const high = Math.max(open, close) + 1.5;
      const low = Math.min(open, close) - 1.5;
      bars.push([T0 + i * H, +open.toFixed(2), +high.toFixed(2), +low.toFixed(2), +close.toFixed(2), 1_000_000]);
    }

    const events = batchEvents({
      file,
      interval: "1m",
      from: T0,
      to: T0 + 80 * H,
      ms: H,
      bars,
      others: {},
      data: {},
      thread: "paper-dex",
      assets: ["paper:sol", "paper:usdc"],
      missions: [],
    });

    const unsupplied = unsuppliedConnections(file, events, ["paper:sol", "paper:usdc"]);
    expect(unsupplied).toContain("quotes");

    const instrument = {
      assets: ["paper:sol", "paper:usdc"],
      display: "SOL/USDC",
      kind: "spot",
      base: "paper:sol",
      quote: "paper:usdc",
      quote_decimals: 6,
      settle: "paper:usdc",
      price_asset: "paper:usdc",
      qty_asset: "paper:sol",
      qty_decimals: 18,
      contract_size: "1",
      contract_asset: "paper:sol",
      lot_step: "0.000000000000000001",
      min_qty: "0.000000000000000001",
      tick_size: "0.000001",
    };

    const batch = {
      assets: ["paper:sol", "paper:usdc"],
      thread: "paper-dex",
      trade: {
        spot: {
          assets: ["paper:sol", "paper:usdc"],
          side: "buy",
          type: "market",
          qty: { amount: "1000000000000000000", asset: "paper:sol", decimals: 18 },
        },
      },
      bars,
      ms: H,
      first: 0,
      others: {},
      data: {},
      fingerprint: "starter-test",
      blocks: [],
      entry: {},
      rules: { orb: {}, sector: {} },
      allowed: { modes: ["spot"], stop: true, oco: false, kinds: ["spot"] },
      instrument,
      starting: [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }],
      thresholds: [],
      usd: null,
      hasUsdLimit: false,
      recorded: [],
      disarmed,
      gaps: [],
      costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10000 }],
      feeIn: "received",
      values: { max_hold_ms: 86_400_000 },
      sweep: [],
      cost_sources: {},
      file,
      surface,
      events,
      toolAnswered: {},
      scoutAnswered: {},
      scout_pass: true,
      unsupplied,
    } as any;

      const [result] = await replayBatch(batch);

      // Zero order refusals or CEL/asset errors during replay
      expect(result).toBeDefined();
      expect(result!.refused).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("guards sp_11 stop_loss with an above-stop check and pairs it with an immediate market exit lane", () => {
    const nodes = collectNodes(SAMPLE_STRATEGY.tree);
    const stopLane = nodes.find((n) => n.id === "sp_11_lane" && n.type === "line");
    const breachLane = nodes.find((n) => n.id === "sp_11_breach_lane" && n.type === "line");
    expect(stopLane).toBeDefined();
    expect(stopLane.children[0].type).toBe("logic");
    expect(stopLane.children[1].id).toBe("sp_11");
    expect(stopLane.children[1].fields.type).toBe("stop_loss");
    expect(breachLane).toBeDefined();
    expect(breachLane.children[0].type).toBe("logic");
    expect(breachLane.children[1].fields.type).toBe("market");
    expect(breachLane.children[1].fields.side).toBe("sell");
  });

  test("venueSupportsStopLoss gates stop_resting_seconds on native stop_loss capability", () => {
    const { db, cleanup } = freshDb();
    try {
      trustBundled(db);
      const { sector } = sectors.createSector(db, { command_id: "t:sec2", name: "Cap Test", mode: "paper" });
      const { orb } = orbs.createOrb(db, {
        command_id: "t:orb2",
        sector_id: sector.id,
        name: "Paper Desk 2",
        network: "paper-net",
        extensions: ["paper-dex"],
        starting: [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }],
      });
      const paperThread = db.query("SELECT id FROM threads WHERE orb_id = ? AND name = 'paper-dex'").get(orb.id) as { id: number };
      expect(venueSupportsStopLoss(db, paperThread.id)).toBe(true);

      // Register a swap-only AMM thread with only `market` order_types
      const swapHash = "swap-only-test-hash";
      db.query(
        "INSERT INTO thread_registry (hash, name, version, state, manifest, found_at) VALUES (?, 'swap-amm', '1.0.0', 'trusted', ?, ?)",
      ).run(
        swapHash,
        JSON.stringify({
          name: "swap-amm",
          version: "1.0.0",
          capabilities: { trade: { spot: { order_types: ["market"] } } },
        }),
        Date.now(),
      );
      const swapThread = db
        .query("INSERT INTO threads (orb_id, name, role, release_hash, state, created_at) VALUES (?, 'swap-amm', 'extension', ?, 'attached', ?) RETURNING id")
        .get(orb.id, swapHash, Date.now()) as { id: number };
      expect(venueSupportsStopLoss(db, swapThread.id)).toBe(false);
    } finally {
      cleanup();
    }
  });
});
