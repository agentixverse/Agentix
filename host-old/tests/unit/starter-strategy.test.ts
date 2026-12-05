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
import { installEverything } from "../fixtures/install";

const THREADS_DIR = resolve(import.meta.dir, "../../../threads");
const SAMPLE_STRATEGY_PATH = resolve(import.meta.dir, "../../../templates/sol-pullback-paper.json");
const SAMPLE_STRATEGY = JSON.parse(readFileSync(SAMPLE_STRATEGY_PATH, "utf8"));
const ONE_TRADE_PATH = resolve(import.meta.dir, "../../../templates/one-trade.json");
const ONE_TRADE_STRATEGY = JSON.parse(readFileSync(ONE_TRADE_PATH, "utf8"));

function trustBundled(db: ReturnType<typeof openDatabase>) {
  for (const name of ["paper-net", "indicators", "binance-testnet"]) {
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
  if (!node || typeof node !== "object") return out;
  out.push(node);
  for (const child of node.children ?? []) collectNodes(child, out);
  for (const child of node.then ?? []) collectNodes(child, out);
  for (const child of node.else ?? []) collectNodes(child, out);
  return out;
}

describe("Full starter strategy (sol-pullback on paper-net)", () => {
  test("templates/sol-pullback-paper.json passes Composer checks with 0 refusals and deploys cleanly with deploy inputs", async () => {
    const { db, cleanup } = freshDb();
    try {
      trustBundled(db);
      const { sector } = sectors.createSector(db, { command_id: "t:sec", name: "Paper Trading", mode: "paper" });
      installEverything(db, sector.id);
      const { orb } = orbs.createOrb(db, {
        command_id: "t:orb",
        sector_id: sector.id,
        name: "Paper Desk",
        network: "paper-net",
        starting: [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }],
      });
      orbs.connected(db, orb.id, null);

      const { surface } = installedSurface(db);
      const file = JSON.stringify(SAMPLE_STRATEGY);
      const check = composerCheck(file, surface) as {
        passed: boolean;
        refusals?: unknown[];
        protection?: { posture: string; survives_offline: boolean; venue_stop_updates_on?: string }[];
      };
      expect(check.refusals ?? []).toEqual([]);
      expect(check.passed).toBe(true);
      expect(check.protection?.[0]?.posture).toBe("venue_and_harness");
      expect(check.protection?.[0]?.survives_offline).toBe(true);
      expect(check.protection?.[0]?.venue_stop_updates_on).toBe("bars");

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

  test("templates/one-trade.json passes Composer checks with venue protection posture", () => {
    const { db, cleanup } = freshDb();
    try {
      trustBundled(db);
      const { surface } = installedSurface(db);
      const check = composerCheck(JSON.stringify(ONE_TRADE_STRATEGY), surface) as {
        passed: boolean;
        refusals?: unknown[];
        protection?: { posture: string; survives_offline: boolean }[];
      };
      expect(check.refusals ?? []).toEqual([]);
      expect(check.passed).toBe(true);
      expect(check.protection?.[0]?.posture).toBe("venue");
      expect(check.protection?.[0]?.survives_offline).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("exercises agentix: 2 combinators, leaves, uses, inputs, rooms, scout try-call, trailing stop watch, and universal close", () => {
    expect(SAMPLE_STRATEGY.agentix).toBe(2);
    const nodes = collectNodes(SAMPLE_STRATEGY.tree);
    const kinds = new Set(nodes.map((n) => n.kind).filter(Boolean));
    expect(kinds.has("line")).toBe(true);
    expect(kinds.has("if")).toBe(true);
    expect(kinds.has("race")).toBe(true);
    expect(kinds.has("watch")).toBe(true);
    expect(kinds.has("wait")).toBe(true);
    expect(kinds.has("let")).toBe(true);
    expect(kinds.has("set")).toBe(true);
    expect(kinds.has("call")).toBe(true);

    // Uptrend + pullback wait gate, volatility-sized default_qty, and scout try-call
    const pullback = nodes.find((n) => n.id === "pullback" && n.kind === "wait");
    expect(pullback?.if).toContain("indicators.ema");
    expect(pullback?.if).toContain("indicators.rsi");
    const capture = nodes.find((n) => n.id === "capture_pullback" && n.kind === "let");
    expect(capture?.values?.default_qty).toContain("? base_qty : base_qty / 2.0");

    // Key agentix: 2 constructs: scoped state, try-call scout, quote shock wait, trailing stop watch + amend, cancel + universal close
    expect(nodes.some((n) => n.id === "manage" && n.state && typeof n.state.high_water === "string")).toBe(true);
    expect(nodes.some((n) => n.id === "scout_check" && n.kind === "call" && n.tool === "sys.scout.ask" && n.try === true)).toBe(true);
    expect(nodes.some((n) => n.id === "shock_exit" && n.kind === "wait" && n.if?.includes("quotes.body[0].bid"))).toBe(true);
    expect(nodes.some((n) => n.id === "levels" && n.kind === "let" && typeof n.values?.stop === "string" && typeof n.values?.target === "string")).toBe(true);
    expect(nodes.some((n) => n.id === "place_stop" && n.kind === "call" && n.tool === "main.trade" && n.input?.spot?.type === "stop_loss")).toBe(true);
    expect(nodes.some((n) => n.id === "trail_stop" && n.kind === "watch" && n.on === "bars")).toBe(true);
    expect(nodes.some((n) => n.id === "amend_stop" && n.kind === "call" && n.tool === "main.amend")).toBe(true);
    expect(nodes.some((n) => n.id === "close_pos" && n.kind === "call" && n.tool === "main.close" && n.input?.spot?.fraction === 1.0)).toBe(true);

    // Top-level uses, inputs, rooms
    expect(SAMPLE_STRATEGY.uses.main).toEqual({ orb: "paper-net" });
    expect(SAMPLE_STRATEGY.uses.indicators).toEqual({ thread: "indicators" });
    expect(SAMPLE_STRATEGY.uses.scout).toBeUndefined(); // the Scout is the system's (sys.scout.ask)
    expect(SAMPLE_STRATEGY.inputs.pair.default).toEqual(["paper:sol", "paper:usdc"]);
    expect(SAMPLE_STRATEGY.inputs.max_hold_ms.by).toBe("deploy");
    expect(Object.keys(SAMPLE_STRATEGY.rooms).sort()).toEqual(["bars", "quotes"]);
    expect(SAMPLE_STRATEGY.rooms.quotes.in_test).toBe("block");
  });

  test("replays cleanly through Studio / Composer with zero CEL or missing-asset errors", async () => {
    const { db, cleanup } = freshDb();
    try {
      trustBundled(db);

      const { surface } = installedSurface(db);
      const file = JSON.stringify(SAMPLE_STRATEGY);
      const paperManifest = Manifest.parse(JSON.parse(readFileSync(`${THREADS_DIR}/paper-net/agx.json`, "utf8")));
      const indicatorsManifest = Manifest.parse(JSON.parse(readFileSync(`${THREADS_DIR}/indicators/agx.json`, "utf8")));

      // Check in_test disarming for live quote room
      const { disarmed } = inTestOfFile(file, { market: paperManifest, trade: paperManifest.capabilities.trade ?? {}, dataThreads: [indicatorsManifest] });
      expect(disarmed.some((d) => d.block === "quotes" && d.in_test === "block")).toBe(true);

      // Build 80 1h bars with an uptrend followed by a pullback and recovery
      const T0 = Date.UTC(2026, 0, 1);
      const H = 3_600_000;
      const bars: [number, number, number, number, number, number][] = [];
      for (let i = 0; i < 80; i++) {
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
        thread: "paper-net",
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
        thread: "paper-net",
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

      // Also verify numeric-qty resting stop_loss replays with 0 refusals
      const numericStopDoc = structuredClone(SAMPLE_STRATEGY);
      const placeStop = collectNodes(numericStopDoc.tree).find((n) => n.id === "place_stop");
      placeStop.input.spot.qty = { cel: "0.5" };
      const numericFile = JSON.stringify(numericStopDoc);
      const numericEvents = batchEvents({
        file: numericFile,
        interval: "1m",
        from: T0,
        to: T0 + 80 * H,
        ms: H,
        bars,
        others: {},
        data: {},
        thread: "paper-net",
        assets: ["paper:sol", "paper:usdc"],
        missions: [],
      });
      const [numericResult] = await replayBatch({ ...batch, file: numericFile, events: numericEvents });
      expect(numericResult).toBeDefined();
      expect(numericResult!.refused).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("places resting venue stop_loss before the race of exit waits and trailing stop watch", () => {
    const nodes = collectNodes(SAMPLE_STRATEGY.tree);
    const manage = nodes.find((n) => n.id === "manage" && n.kind === "line");
    expect(manage).toBeDefined();
    expect(manage.children[0].id).toBe("levels");
    expect(manage.children[1].id).toBe("place_stop");
    expect(manage.children[1].input.spot.type).toBe("stop_loss");
    expect(manage.children[2].id).toBe("exits");
    expect(manage.children[2].kind).toBe("race");
    expect(manage.children[2].children.length).toBe(4);
    expect(manage.children[2].children.some((c: any) => c.id === "trail_stop" && c.kind === "watch" && c.on === "bars")).toBe(true);
    expect(manage.children[3].id).toBe("exit_cleanup");
    expect(manage.children[3].kind).toBe("if");
  });

  test("venueSupportsStopLoss gates stop_resting_seconds on native stop_loss capability", () => {
    const { db, cleanup } = freshDb();
    try {
      trustBundled(db);
      const { sector } = sectors.createSector(db, { command_id: "t:sec2", name: "Cap Test", mode: "paper" });
      installEverything(db, sector.id);
      const { orb } = orbs.createOrb(db, {
        command_id: "t:orb2",
        sector_id: sector.id,
        name: "Paper Desk 2",
        network: "paper-net",
        starting: [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }],
      });
      const paperThread = db.query("SELECT i.id FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.id = ? AND i.thread = 'paper-net'").get(orb.id) as { id: number };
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
      // On an orb of its own: an orb has one thread.
      const swapOrb = db.query("INSERT INTO orbs (sector_id, command_id, network, name, state, created_at) VALUES (?, 't:orb-swap', 'swap', 'Swap', 'connected', ?) RETURNING id").get(sector.id, Date.now()) as { id: number };
      const swapThread = db
        .query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES ((SELECT sector_id FROM orbs WHERE id = ?), 'swap-amm', ?, 'attached', ?) RETURNING id")
        .get(swapOrb.id, swapHash, Date.now()) as { id: number };
      expect(venueSupportsStopLoss(db, swapThread.id)).toBe(false);
    } finally {
      cleanup();
    }
  });

  test("stop-closed mission in replay retires cleanly with zero 'has no trade to close' refusals when downstream exit wakes later", async () => {
    const H = 60_000;
    const T0 = 1_700_000_000_000;
    const bars: [number, number, number, number, number, number][] = [
      [T0 + 0 * H, 100, 101, 99, 100, 1000],
      [T0 + 1 * H, 100, 101, 99, 100, 1000],
      [T0 + 2 * H, 99, 100, 90, 92, 1000],
      [T0 + 3 * H, 95, 115, 94, 114, 1000],
      [T0 + 4 * H, 114, 120, 113, 119, 1000],
      [T0 + 5 * H, 119, 122, 118, 121, 1000],
    ];
    const strategy = {
      agentix: 2,
      name: "stop-retire-regression",
      explore: "once",
      uses: {
        main: { orb: "paper-net" },
      },
      inputs: {
        pair: {
          schema: { type: "assets", mode: "spot" },
          by: "fixed",
          default: ["paper:sol", "paper:usdc"],
        },
      },
      rooms: {
        bars: { from: "main", room: "market.{assets}.bar.1m", assets: ["pair"], last: 5, wake: "each" },
      },
      tree: {
        id: "g_root",
        kind: "line",
        children: [
          { id: "b_entry_gate", kind: "wait", title: "enter", if: "bars.body[0].close <= 101.0" },
          {
            id: "b_buy",
            kind: "call",
            title: "buy",
            tags: ["entry"],
            tool: "main.trade",
            deadline: "30s",
            input: {
              spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" } },
            },
            as: "entry",
          },
          {
            id: "b_stop",
            kind: "call",
            title: "stop",
            tags: ["stop"],
            tool: "main.trade",
            deadline: "30s",
            input: {
              spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", trigger_price: { cel: "95.0" }, qty: { cel: "entry.qty" } },
            },
            as: "stop_ord",
          },
          {
            id: "b_exits",
            kind: "race",
            children: [
              { id: "b_stop_filled", kind: "wait", title: "stop filled", if: "stop_ord.state == 'filled'" },
              { id: "b_target_gate", kind: "wait", title: "target", if: "bars.body[0].close >= 110.0" },
            ],
          },
          {
            id: "b_cleanup",
            kind: "if",
            if: "stop_ord.state != 'filled'",
            then: [
              {
                id: "b_close",
                kind: "call",
                title: "close",
                tags: ["exit"],
                tool: "main.close",
                deadline: "30s",
                input: { spot: { assets: { cel: "pair" }, fraction: 1.0 } },
              },
            ],
          },
        ],
      },
    };
    const file = JSON.stringify(strategy);
    const surface = JSON.stringify({
      rooms: {
        "market.paper-net.paper:sol-paper:usdc.bar.1m": {
          item: {
            type: "object",
            properties: {
              time: { type: "number" },
              open: { type: "number" },
              high: { type: "number" },
              low: { type: "number" },
              close: { type: "number" },
              volume: { type: "number" },
            },
          },
        },
      },
      doors: {
        "paper-net": { modes: ["spot"], order_types: { spot: ["market", "limit", "stop_loss"] } },
      },
    });
    const events = batchEvents({
      file,
      interval: "1m",
      from: T0,
      to: T0 + 6 * H,
      ms: H,
      bars,
      others: {},
      data: {},
      thread: "paper-net",
      assets: ["paper:sol", "paper:usdc"],
      missions: [{ at: T0, mission: 23 }],
    });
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
    const [result] = await replayBatch({
      assets: ["paper:sol", "paper:usdc"],
      thread: "paper-net",
      trade: { spot: { assets: ["paper:sol", "paper:usdc"], side: "buy", type: "market", qty: { amount: "1000000000000000000", asset: "paper:sol", decimals: 18 } } },
      bars,
      ms: H,
      first: 0,
      others: {},
      data: {},
      fingerprint: "stop-retire-test",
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
      disarmed: [],
      gaps: [],
      costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10000 }],
      feeIn: "received",
      values: {},
      sweep: [],
      cost_sources: {},
      file,
      surface,
      events,
      toolAnswered: {},
      scoutAnswered: {},
      scout_pass: true,
      unsupplied: [],
    } as any);

    expect(result).toBeDefined();
    expect(result!.fills.length).toBe(2);
    expect(result!.fills[1]!.basis).toBe("stop");
    expect(result!.refused.filter((r) => r.reason.includes("has no trade to close"))).toEqual([]);
  });
});
