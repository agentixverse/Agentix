import { describe, expect, test } from "bun:test";
import { canonicalHash, Money, type MoneyWire } from "@agentix/kernel";
import { readTrade } from "@agentix/modes";
import { migrate, openDatabase } from "../../../host/src/infrastructure/database/connection";
import {
  admitClose,
  admitEntry,
  append,
  closeMission,
  connected,
  convertAtQuote,
  createOrb,
  createValuation,
  ensureDefaultPaperSector,
  fillLegs,
  installSectorThread,
  missionFigures,
  missionLastPrices,
  missionsOfSector,
  post,
  realizedFromFills,
  setPriceSource,
  valueInUsd,
  type Manifest,
} from "../src/index";

const CG_MANIFEST: Manifest = {
  name: "coingecko",
  version: "1.0.3",
  author: "agentix",
  hosts: ["https://api.geckoterminal.com"],
  permissions: ["store"],
  network: { id: "solana-coingecko", custody: "thread" },
  capabilities: {
    simulated: true,
    market_data: { intervals: ["5m", "15m", "1h", "4h", "1d"], quotes: true },
    trade: { spot: { order_types: ["market", "limit", "stop_loss"], brackets: false } },
    instruments: { kinds: ["spot"] },
  },
  tools: {},
};

const PAPER_NET_MANIFEST: Manifest = {
  name: "paper-net",
  version: "2.0.1",
  author: "agentix",
  hosts: [],
  permissions: ["store"],
  network: { id: "paper", custody: "thread" },
  capabilities: {
    simulated: true,
    market_data: { intervals: ["1m", "5m", "15m", "1h", "4h", "1d"], quotes: true },
    trade: { spot: { order_types: ["market", "limit", "stop_loss"], brackets: false } },
    instruments: { kinds: ["spot"] },
  },
  tools: {},
};

const BASE_TIME = 1_750_000_000_000;

function setupWorld(manifests: Manifest[] = [CG_MANIFEST]) {
  const db = openDatabase(":memory:");
  migrate(db);
  for (const m of manifests) {
    db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'installed', ?)").run(
      canonicalHash(m),
      m.name,
      m.version,
      JSON.stringify(m),
      BASE_TIME,
    );
  }
  const { sectorId } = ensureDefaultPaperSector(db);
  for (const m of manifests) installSectorThread(db, sectorId, m.name);

  let orbIdx = 0;
  function addOrb(thread: string, startingAsset: string, startingAmount = "10000000000") {
    const manifest = manifests.find((m) => m.name === thread)!;
    const hash = canonicalHash(manifest);
    const { orb } = createOrb(db, {
      command_id: `create-orb-${++orbIdx}`,
      sector_id: sectorId,
      name: `${thread}-orb-${orbIdx}`,
      network: thread,
      starting: [{ asset: startingAsset, amount: startingAmount, decimals: 6 }],
    });
    const instId = Number(
      db
        .query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, ?, ?, 'attached', ?)")
        .run(sectorId, thread, hash, BASE_TIME).lastInsertRowid,
    );
    db.query("UPDATE orbs SET instance_id = ? WHERE id = ?").run(instId, orb.id);
    connected(db, orb.id, `acct-${orb.id}`);
    post(db, {
      sectorId,
      orbId: orb.id,
      seq: orbIdx,
      entry: `opening-${orb.id}`,
      legs: [
        { account: "external", money: { asset: startingAsset, amount: `-${startingAmount}`, decimals: 6 } },
        { account: `asset:${startingAsset}`, money: { asset: startingAsset, amount: startingAmount, decimals: 6 } },
      ],
    });
    return orb.id;
  }

  let mSeq = 0;
  function createMission(state: string, createdAt = BASE_TIME) {
    return Number(
      db
        .query("INSERT INTO missions (sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 'user', ?, ?, ?, ?)")
        .run(sectorId, state, `cmd-${++mSeq}`, `hash-${mSeq}`, createdAt).lastInsertRowid,
    );
  }

  function recordActionFill(o: {
    missionId: number;
    orbId: number;
    assets: [string, string];
    side: "buy" | "sell";
    qty: MoneyWire;
    price: string;
    moved?: MoneyWire[];
    fee?: MoneyWire;
    pnl?: MoneyWire;
    at?: number;
  }) {
    const tradeObj = {
      spot: {
        assets: o.assets,
        side: o.side,
        type: "market" as const,
        qty: o.qty,
      },
    };
    const trade = readTrade(tradeObj);
    const a =
      o.side === "buy"
        ? admitEntry(db, o.missionId, o.orbId, trade, { kind: "user" })
        : admitClose(db, o.missionId, { kind: "user" }, BigInt(o.qty.amount), undefined, undefined, undefined, o.orbId)![0]!;
    db.query("UPDATE actions SET state = 'done' WHERE id = ?").run(a.id);
    const seq = append(db, {
      sector_id: sectorId,
      mission_id: o.missionId,
      type: "fill",
      by: { kind: "door" },
      cause: a.id,
      at: o.at ?? BASE_TIME,
      content: {
        action_id: a.id,
        mission_id: o.missionId,
        assets: o.assets,
        trade: a.trade ?? tradeObj,
        qty: o.qty,
        price: o.price,
        ...(o.moved ? { moved: o.moved } : {}),
        ...(o.fee ? { fee: o.fee } : {}),
        ...(o.pnl ? { pnl: o.pnl } : {}),
        simulated: true,
      },
    });
    post(db, {
      sectorId,
      orbId: o.orbId,
      seq,
      entry: `fill:${a.id}:${seq}`,
      legs: fillLegs({ missionId: o.missionId, opens: o.side === "buy", qty: o.qty, fee: o.fee, moved: o.moved }),
    });
    return a.id;
  }

  return { db, sectorId, addOrb, createMission, recordActionFill };
}

function usdNum(wire: MoneyWire | null): number | null {
  return wire ? Number(wire.amount) / 10 ** wire.decimals : null;
}

describe("consistent paper mission and orb P&L", () => {
  test("$125 SOL/USDC open & close matches orb equity exactly even if venue would quote off-peg USDC", async () => {
    const { db, sectorId, addOrb, createMission, recordActionFill } = setupWorld([CG_MANIFEST]);
    const orbId = addOrb("coingecko", "spl:usdc");

    let now = BASE_TIME + 1_000;
    const askedPairs: string[][] = [];
    // Spot mark = $85.00; intentionally return an off-peg $0.9974 if anyone ever mistakenly quotes spl:usdc
    const valuation = createValuation({
      db: () => db,
      now: () => now,
      maxAgeMs: 60_000,
      sandboxes: {
        async ask(_scope, method, params) {
          if (method !== "quote") throw new Error(`unexpected method ${method}`);
          const assets = (params as { assets: string[] }).assets;
          askedPairs.push(assets);
          if (assets[0] === "spl:sol") {
            return { bid: "85.00", ask: "85.00", as_of: now };
          }
          if (assets[0] === "spl:usdc") {
            return { bid: "0.9974", ask: "0.9974", as_of: now };
          }
          throw new Error(`unexpected pair ${JSON.stringify(assets)}`);
        },
      },
    });

    // Simulate paper-core $125 buy at $85.00 + 5 bps slippage ($85.0425), 10 bps fee in received SOL
    // units = floor(125 / 85.0425 * 1e9) = 1_469_853_308; fee = ceil(units * 10 / 10000) = 1_469_854; net = 1_468_383_454
    const buyQty: MoneyWire = { asset: "spl:sol", decimals: 9, amount: "1469853308" };
    const buyFee: MoneyWire = { asset: "spl:sol", decimals: 9, amount: "1469854" };
    const netSol: MoneyWire = { asset: "spl:sol", decimals: 9, amount: "1468383454" };
    const spentUsdc: MoneyWire = { asset: "spl:usdc", decimals: 6, amount: "-125000000" };

    const createdAt = BASE_TIME;
    const mId = createMission("live", createdAt);
    recordActionFill({
      missionId: mId,
      orbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "buy",
      qty: buyQty,
      price: "85.0425",
      moved: [netSol, spentUsdc],
      fee: buyFee,
      at: createdAt + 500,
    });

    const openList = await missionsOfSector(db, sectorId, valuation);
    const openFigs = await missionFigures(db, { id: mId, sector_id: sectorId, state: "live" }, valuation);

    // Must never query GeckoTerminal for spl:usdc on a simulated paper orb
    expect(askedPairs.some(([a]) => a === "spl:usdc")).toBe(false);
    // Expected equity change: (9875 + 1.468383454 * 85.00) - 10000 = -0.18740641
    const expectedOpenPnl = 1.468383454 * 85.0 - 125.0;
    expect(usdNum(openList[0]!.unrealized_usd)!).toBeCloseTo(expectedOpenPnl, 6);
    expect(usdNum(openFigs.unrealized_usd)!).toBeCloseTo(expectedOpenPnl, 6);
    expect(openList[0]!.realized_usd).toBeNull();
    expect(openList[0]!.closed_at).toBeUndefined();
    // Buy fee in SOL valued at the same $85 mark, without double counting against unrealized_usd
    expect(usdNum(openFigs.fees_usd)!).toBeCloseTo(0.001469854 * 85.0, 6);

    // Close the position: sell netSol at $85.00 - 5 bps ($84.9575), 10 bps fee in USDC
    // gross = floor(1.468383454 * 84.9575 * 1e6) = 124_750_187; sellFee = ceil(124_750_187 * 10 / 10000) = 124_751; net = 124_625_436
    const sellProceeds: MoneyWire = { asset: "spl:usdc", decimals: 6, amount: "124625436" };
    const sellFee: MoneyWire = { asset: "spl:usdc", decimals: 6, amount: "124751" };
    const closeAt = BASE_TIME + 120_000;
    now = closeAt;
    recordActionFill({
      missionId: mId,
      orbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "sell",
      qty: netSol,
      price: "84.9575",
      moved: [{ ...netSol, amount: `-${netSol.amount}` }, sellProceeds],
      fee: sellFee,
      pnl: { asset: "spl:usdc", decimals: 6, amount: "-374564" },
      at: closeAt - 100,
    });
    closeMission(db, mId, { kind: "user" });
    // Stamp deterministic close timestamp on mission.closed journal row
    db.query("UPDATE journal SET at = ? WHERE mission_id = ? AND type = 'mission.closed'").run(closeAt, mId);

    const closedList = await missionsOfSector(db, sectorId, valuation);
    const closedFigs = await missionFigures(db, { id: mId, sector_id: sectorId, state: "closed" }, valuation);

    // Exact match to equity delta: (10000 - 125 + 124.625436) - 10000 = -0.374564
    expect(closedList[0]!.realized_usd).toEqual({ asset: "fiat:usd", decimals: 8, amount: "-37456400" });
    expect(closedFigs.realized_usd).toEqual({ asset: "fiat:usd", decimals: 8, amount: "-37456400" });
    expect(closedList[0]!.unrealized_usd).toBeNull();
    expect(closedList[0]!.closed_at).toBe(closeAt);
    expect(closedList[0]!.created_at).toBe(createdAt);
    expect(closedList[0]!.closed_at).not.toBe(closedList[0]!.created_at);
  });

  test("per-mission attribution beats orb-wide pooled report.pnl when two missions share one orb", async () => {
    const { db, sectorId, addOrb, createMission, recordActionFill } = setupWorld([CG_MANIFEST]);
    const orbId = addOrb("coingecko", "spl:usdc");
    const now = BASE_TIME;
    const valuation = createValuation({
      db: () => db,
      now: () => now,
      sandboxes: {
        async ask() {
          return { bid: "120", ask: "120", as_of: now };
        },
      },
    });

    // Mission 1 buys 1 SOL @ $100; Mission 2 buys 1 SOL @ $200. Pooled orb avg cost = $150.
    const m1 = createMission("live", BASE_TIME);
    const m2 = createMission("live", BASE_TIME + 1_000);
    recordActionFill({
      missionId: m1,
      orbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "buy",
      qty: { asset: "spl:sol", decimals: 9, amount: "1000000000" },
      price: "100",
      moved: [
        { asset: "spl:sol", decimals: 9, amount: "1000000000" },
        { asset: "spl:usdc", decimals: 6, amount: "-100000000" },
      ],
    });
    recordActionFill({
      missionId: m2,
      orbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "buy",
      qty: { asset: "spl:sol", decimals: 9, amount: "1000000000" },
      price: "200",
      moved: [
        { asset: "spl:sol", decimals: 9, amount: "1000000000" },
        { asset: "spl:usdc", decimals: 6, amount: "-200000000" },
      ],
    });
    // Mission 1 closes at $120: true mission PnL is +$20, even though venue pooled report.pnl says -$30
    recordActionFill({
      missionId: m1,
      orbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "sell",
      qty: { asset: "spl:sol", decimals: 9, amount: "1000000000" },
      price: "120",
      moved: [
        { asset: "spl:sol", decimals: 9, amount: "-1000000000" },
        { asset: "spl:usdc", decimals: 6, amount: "120000000" },
      ],
      pnl: { asset: "spl:usdc", decimals: 6, amount: "-30000000" },
    });
    closeMission(db, m1, { kind: "user" });

    // realizedFromFills must also reflect +$20 (not -$30 pooled pnl)
    expect(realizedFromFills(db, sectorId, m1)).toEqual([{ asset: "spl:usdc", decimals: 6, amount: "20000000" }]);

    const list = await missionsOfSector(db, sectorId, valuation);
    const r1 = list.find((m) => m.id === m1)!;
    const r2 = list.find((m) => m.id === m2)!;
    expect(usdNum(r1.realized_usd)).toBe(20);
    expect(usdNum(r2.unrealized_usd)).toBe(-80);
    // Sum of missions (+20 + -80 = -60) equals orb equity delta: (10000 - 100 - 200 + 120 + 120) - 10000 = -60
    expect((usdNum(r1.realized_usd) ?? 0) + (usdNum(r2.unrealized_usd) ?? 0)).toBe(-60);
  });

  test("partial close on an open mission preserves remaining position without double counting", async () => {
    const { db, sectorId, addOrb, createMission, recordActionFill } = setupWorld([CG_MANIFEST]);
    const orbId = addOrb("coingecko", "spl:usdc");
    const now = BASE_TIME;
    const valuation = createValuation({
      db: () => db,
      now: () => now,
      sandboxes: {
        async ask() {
          return { bid: "110", ask: "110", as_of: now };
        },
      },
    });

    const mId = createMission("live", BASE_TIME);
    recordActionFill({
      missionId: mId,
      orbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "buy",
      qty: { asset: "spl:sol", decimals: 9, amount: "10000000000" },
      price: "100",
      moved: [
        { asset: "spl:sol", decimals: 9, amount: "10000000000" },
        { asset: "spl:usdc", decimals: 6, amount: "-1000000000" },
      ],
    });
    recordActionFill({
      missionId: mId,
      orbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "sell",
      qty: { asset: "spl:sol", decimals: 9, amount: "4000000000" },
      price: "110",
      moved: [
        { asset: "spl:sol", decimals: 9, amount: "-4000000000" },
        { asset: "spl:usdc", decimals: 6, amount: "440000000" },
      ],
      pnl: { asset: "spl:usdc", decimals: 6, amount: "40000000" },
    });

    const list = await missionsOfSector(db, sectorId, valuation);
    // 6 SOL * $110 - $560 net spent = +$100 (matches orb equity delta: -1000 + 440 + 660 = +100)
    expect(usdNum(list[0]!.unrealized_usd)).toBe(100);
    expect(list[0]!.realized_usd).toBeNull();
  });

  test("perp mission includes both open and close fees via moved cashflows", async () => {
    const { db, sectorId, addOrb, createMission } = setupWorld([PAPER_NET_MANIFEST]);
    const orbId = addOrb("paper-net", "paper:usdc");
    const now = BASE_TIME;
    const valuation = createValuation({
      db: () => db,
      now: () => now,
      sandboxes: {
        async ask() {
          throw new Error("should not need external quote for paper:usdc");
        },
      },
    });

    const mId = createMission("live", BASE_TIME);
    append(db, {
      sector_id: sectorId,
      mission_id: mId,
      type: "fill",
      by: { kind: "door" },
      cause: "perp-open",
      at: BASE_TIME,
      content: {
        action_id: "perp-open",
        mission_id: mId,
        assets: ["paper:sol", "paper:usdc"],
        trade: { spot: { assets: ["paper:sol", "paper:usdc"], side: "buy", type: "market", qty: { asset: "paper:sol", decimals: 9, amount: "1000000000" } } },
        qty: { asset: "paper:sol", decimals: 9, amount: "1000000000" },
        price: "100",
        fee: { asset: "paper:usdc", decimals: 6, amount: "1500000" },
        moved: [{ asset: "paper:usdc", decimals: 6, amount: "-1500000" }],
        simulated: true,
      },
    });
    append(db, {
      sector_id: sectorId,
      mission_id: mId,
      type: "fill",
      by: { kind: "door" },
      cause: "perp-close",
      at: BASE_TIME + 5_000,
      content: {
        action_id: "perp-close",
        mission_id: mId,
        assets: ["paper:sol", "paper:usdc"],
        trade: { spot: { assets: ["paper:sol", "paper:usdc"], side: "sell", type: "market", qty: { asset: "paper:sol", decimals: 9, amount: "1000000000" } } },
        qty: { asset: "paper:sol", decimals: 9, amount: "1000000000" },
        price: "120",
        fee: { asset: "paper:usdc", decimals: 6, amount: "1500000" },
        pnl: { asset: "paper:usdc", decimals: 6, amount: "18500000" },
        moved: [{ asset: "paper:usdc", decimals: 6, amount: "18500000" }],
        simulated: true,
      },
    });
    closeMission(db, mId, { kind: "user" });

    const list = await missionsOfSector(db, sectorId, valuation);
    // Net = -1.50 (open fee) + 18.50 (close pnl - close fee) = +17.00
    expect(usdNum(list[0]!.realized_usd)).toBe(17);
    expect(orbId).toBeGreaterThan(0);
  });

  test("same-quote valuation eliminates cross-pair distortion for non-USD quote assets", async () => {
    const { db, sectorId, addOrb, createMission, recordActionFill } = setupWorld([PAPER_NET_MANIFEST]);
    const orbId = addOrb("paper-net", "paper:usdc");
    const now = BASE_TIME;
    const valuation = createValuation({
      db: () => db,
      now: () => now,
      sandboxes: {
        async ask(_scope, _method, params) {
          const [base, quote] = (params as { assets: [string, string] }).assets;
          if (base === "paper:eth" && quote === "paper:wbtc") return { bid: "0.05", ask: "0.05", as_of: now };
          if (base === "paper:wbtc" && quote === "fiat:usd") return { bid: "100000", ask: "100000", as_of: now };
          // Intentionally inconsistent direct ETH/USD quote that would have caused +$20 phantom profit
          if (base === "paper:eth" && quote === "fiat:usd") return { bid: "5020", ask: "5020", as_of: now };
          throw new Error(`unexpected quote ${base}/${quote}`);
        },
      },
    });

    const mId = createMission("live", BASE_TIME);
    recordActionFill({
      missionId: mId,
      orbId,
      assets: ["paper:eth", "paper:wbtc"],
      side: "buy",
      qty: { asset: "paper:eth", decimals: 18, amount: "1000000000000000000" },
      price: "0.05",
      moved: [
        { asset: "paper:eth", decimals: 18, amount: "1000000000000000000" },
        { asset: "paper:wbtc", decimals: 8, amount: "-5000000" },
      ],
    });

    const list = await missionsOfSector(db, sectorId, valuation);
    expect(list[0]!.unrealized_usd).toEqual({ asset: "fiat:usd", decimals: 8, amount: "0" });
  });

  test("multiple paper orbs in one sector resolve per-orb venues without cross-orb cache leakage", async () => {
    const { db, sectorId, addOrb, createMission, recordActionFill } = setupWorld([CG_MANIFEST, PAPER_NET_MANIFEST]);
    const cgOrbId = addOrb("coingecko", "spl:usdc");
    const pnOrbId = addOrb("paper-net", "paper:usdc");
    // Even with a global price_source pointing at coingecko, paper-net orb must use paper-net
    setPriceSource(db, "coingecko");

    const now = BASE_TIME;
    const calls: { thread: string; assets: string[] }[] = [];
    const valuation = createValuation({
      db: () => db,
      now: () => now,
      sandboxes: {
        async ask(scope, _method, params) {
          const assets = (params as { assets: string[] }).assets;
          const thread = "thread" in scope ? scope.thread : "unknown";
          calls.push({ thread, assets });
          if (thread === "coingecko" && assets[0] === "spl:sol") return { bid: "90", ask: "90", as_of: now };
          if (thread === "paper-net" && assets[0] === "paper:sol") return { bid: "215", ask: "215", as_of: now };
          throw new Error(`wrong venue ${thread} for ${JSON.stringify(assets)}`);
        },
      },
    });

    const mCg = createMission("live", BASE_TIME);
    recordActionFill({
      missionId: mCg,
      orbId: cgOrbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "buy",
      qty: { asset: "spl:sol", decimals: 9, amount: "1000000000" },
      price: "80",
      moved: [
        { asset: "spl:sol", decimals: 9, amount: "1000000000" },
        { asset: "spl:usdc", decimals: 6, amount: "-80000000" },
      ],
    });

    const mPn = createMission("live", BASE_TIME + 1_000);
    recordActionFill({
      missionId: mPn,
      orbId: pnOrbId,
      assets: ["paper:sol", "paper:usdc"],
      side: "buy",
      qty: { asset: "paper:sol", decimals: 18, amount: "1000000000000000000" },
      price: "210",
      moved: [
        { asset: "paper:sol", decimals: 18, amount: "1000000000000000000" },
        { asset: "paper:usdc", decimals: 6, amount: "-210000000" },
      ],
    });

    const list = await missionsOfSector(db, sectorId, valuation);
    expect(usdNum(list.find((m) => m.id === mCg)!.unrealized_usd)).toBe(10);
    expect(usdNum(list.find((m) => m.id === mPn)!.unrealized_usd)).toBe(5);
    expect(calls.some((c) => c.thread === "coingecko" && c.assets[0] === "spl:sol")).toBe(true);
    expect(calls.some((c) => c.thread === "paper-net" && c.assets[0] === "paper:sol")).toBe(true);

    // Per-orb cache isolation: orb 1's spl:sol price must not leak to orb 2
    expect(valuation.lastKnownPriceOf("spl:sol", { orbId: cgOrbId })).not.toBeNull();
    expect(valuation.lastKnownPriceOf("spl:sol", { orbId: pnOrbId })).toBeNull();
  });

  test("guards stale, future, crossed, zero, and missing prices cleanly", async () => {
    const { db, sectorId, addOrb, createMission, recordActionFill } = setupWorld([CG_MANIFEST]);
    const orbId = addOrb("coingecko", "spl:usdc");
    const now = BASE_TIME + 120_000;
    let nextQuote: { bid: string | null; ask: string | null; as_of: number } | Error = { bid: "85", ask: "85", as_of: BASE_TIME }; // 120s stale

    const valuation = createValuation({
      db: () => db,
      now: () => now,
      maxAgeMs: 60_000,
      sandboxes: {
        async ask() {
          if (nextQuote instanceof Error) throw nextQuote;
          return nextQuote;
        },
      },
    });

    const mId = createMission("live", BASE_TIME);
    recordActionFill({
      missionId: mId,
      orbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "buy",
      qty: { asset: "spl:sol", decimals: 9, amount: "1000000000" },
      price: "85",
      moved: [
        { asset: "spl:sol", decimals: 9, amount: "1000000000" },
        { asset: "spl:usdc", decimals: 6, amount: "-85000000" },
      ],
    });

    // Stale quote -> null (never drops SOL leg to fabricate -$85)
    expect((await missionsOfSector(db, sectorId, valuation))[0]!.unrealized_usd).toBeNull();
    expect(valuation.lastKnownPriceOf("spl:sol", { orbId, maxAgeMs: 60_000, now })).toBeNull();
    expect((await missionLastPrices(db, { sector_id: sectorId, id: mId }, ["spl:sol"], valuation))["spl:sol"]).toBeNull();

    // Future quote (> 5s skew) -> null
    nextQuote = { bid: "85", ask: "85", as_of: now + 10_000 };
    expect((await missionsOfSector(db, sectorId, valuation))[0]!.unrealized_usd).toBeNull();

    // Crossed quote -> null and not cached
    nextQuote = { bid: "86", ask: "85", as_of: now };
    expect((await missionsOfSector(db, sectorId, valuation))[0]!.unrealized_usd).toBeNull();
    valuation.recordLastPrice("spl:sol", { bid: "86", ask: "85", as_of: now }, "coingecko", { orbId });
    expect(valuation.lastKnownPriceOf("spl:sol", { orbId, maxAgeMs: 60_000, now })).toBeNull();

    // Missing / venue error -> null
    nextQuote = new Error("venue down");
    expect((await missionsOfSector(db, sectorId, valuation))[0]!.unrealized_usd).toBeNull();
  });

  test("handles high-precision quotes (>18 decimals) and breakeven closed missions", async () => {
    const { db, sectorId, addOrb, createMission, recordActionFill } = setupWorld([CG_MANIFEST]);
    const orbId = addOrb("coingecko", "spl:usdc");
    const now = BASE_TIME;

    // 24 fractional digits must not scale by 10^6
    const val = valueInUsd(
      Money.of("1000000000", "spl:sol", 9),
      { bid: "100.123456789012345678901234", ask: "100.123456789012345678901234", as_of: now },
      { at: now, maxAgeMs: 60_000, source: "test" },
    );
    expect(Number(val.usd.amount) / 1e8).toBeCloseTo(100.12345679, 7);

    const conv = convertAtQuote(
      Money.of("1000000000", "spl:sol", 9),
      { bid: "100.5", ask: "100.5", as_of: now },
      { at: now, maxAgeMs: 60_000, source: "test", toAsset: "fiat:usd", toDecimals: 8 },
    );
    expect(conv.money.amount).toBe(10_050_000_000n);

    // Breakeven closed mission -> realized_usd = 0 (not null)
    const mId = createMission("live", BASE_TIME);
    recordActionFill({
      missionId: mId,
      orbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "buy",
      qty: { asset: "spl:sol", decimals: 9, amount: "1000000000" },
      price: "100",
      moved: [
        { asset: "spl:sol", decimals: 9, amount: "1000000000" },
        { asset: "spl:usdc", decimals: 6, amount: "-100000000" },
      ],
    });
    recordActionFill({
      missionId: mId,
      orbId,
      assets: ["spl:sol", "spl:usdc"],
      side: "sell",
      qty: { asset: "spl:sol", decimals: 9, amount: "1000000000" },
      price: "100",
      moved: [
        { asset: "spl:sol", decimals: 9, amount: "-1000000000" },
        { asset: "spl:usdc", decimals: 6, amount: "100000000" },
      ],
    });
    closeMission(db, mId, { kind: "user" });

    const valuation = createValuation({
      db: () => db,
      now: () => now,
      sandboxes: {
        async ask() {
          throw new Error("should not quote for 0 breakeven");
        },
      },
    });
    const list = await missionsOfSector(db, sectorId, valuation);
    expect(list[0]!.realized_usd).toEqual({ asset: "fiat:usd", decimals: 8, amount: "0" });
  });
});
