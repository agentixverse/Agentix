import { describe, expect, test } from "bun:test";
import { canonicalHash, Money, Refused, scaled } from "@agentix/kernel";
import { readTrade } from "@agentix/modes";
import { assertChecksMatch, migrate, openDatabase } from "../../../host/src/infrastructure/database/connection";
import {
  admitClose,
  admitEntry,
  append,
  type Bar,
  type Batch,
  CheckAnswer,
  checkStart,
  composerCheck,
  connected,
  ensureDefaultOrb,
  ensureDefaultPaperSector,
  fillLegs,
  getOrb,
  listOrbs,
  type Manifest,
  post,
  raiseKill,
  replayBatch,
  resetOrb,
  surfaceOf,
} from "../src/index";

const PAPER_NET_MANIFEST: Manifest = {
  name: "paper-net",
  version: "1.0.0",
  author: "agentix",
  hosts: [],
  permissions: [],
  network: { id: "paper", custody: "thread" },
  capabilities: {
    simulated: true,
    fork: true,
    market_data: {
      intervals: ["1m", "5m", "1h", "4h", "1d"],
      quotes: true,
    },
    trade: {
      spot: {
        order_types: ["market", "limit", "stop_loss"],
        brackets: false,
      },
    },
    instruments: {
      kinds: ["spot"],
    },
  },
  tools: {},
};

const INDICATORS_MANIFEST: Manifest = {
  name: "indicators",
  version: "1.0.0",
  author: "agentix",
  hosts: [],
  permissions: [],
  tools: {
    rsi: {
      pure: true,
      input: {
        type: "object",
        properties: {
          real: { type: "array", items: { type: "number" } },
          time_period: { type: "integer" },
        },
        required: ["real", "time_period"],
      },
      output: {
        type: "array",
        items: { type: "number" },
      },
    },
  },
};

function makeRsiStrategyFile(): string {
  return JSON.stringify({
    agentix: 2,
    name: "sol-pullback-rsi",
    uses: {
      main: { orb: "paper-net" },
      indicators: { thread: "indicators" },
    },
    inputs: {
      pair: {
        schema: { type: "assets", mode: "spot" },
        by: "fixed",
        default: ["paper:sol", "paper:usdc"],
      },
      qty: {
        schema: { type: "number" },
        by: "fixed",
        default: 5,
      },
      rsi_period: {
        schema: { type: "integer" },
        by: "fixed",
        default: 14,
      },
      entry_rsi: {
        schema: { type: "number" },
        by: "fixed",
        default: 35,
      },
      exit_rsi: {
        schema: { type: "number" },
        by: "fixed",
        default: 65,
      },
      stop_pct: {
        schema: { type: "number" },
        by: "fixed",
        default: 0.94,
      },
    },
    rooms: {
      bars: {
        from: "main",
        room: "market.{assets}.bar.1h",
        assets: ["pair"],
        last: 40,
        wake: "each",
      },
    },
    tree: {
      id: "root",
      kind: "line",
      title: "SOL Pullback RSI",
      children: [
        {
          id: "wait_oversold",
          kind: "wait",
          title: "Wait for RSI oversold",
          if: "size(bars.body) >= 15 && indicators.rsi({'real': bars.body.map(b, b.close), 'time_period': rsi_period})[0] < entry_rsi",
        },
        {
          id: "enter_long",
          kind: "call",
          title: "Buy SOL on pullback",
          tags: ["entry"],
          tool: "main.trade",
          input: {
            spot: {
              assets: { cel: "pair" },
              side: "buy",
              type: "market",
              qty: { cel: "qty" },
            },
          },
          as: "entry",
        },
        {
          id: "place_stop",
          kind: "call",
          title: "Protect with venue stop-loss",
          tags: ["stop"],
          tool: "main.trade",
          input: {
            spot: {
              assets: { cel: "pair" },
              side: "sell",
              type: "stop_loss",
              qty: { cel: "entry.qty" },
              trigger_price: { cel: "entry.price * stop_pct" },
            },
          },
          as: "stop_ord",
        },
        {
          id: "exits",
          kind: "race",
          title: "Stop or RSI recovery",
          children: [
            {
              id: "stop_filled",
              kind: "wait",
              title: "Venue stop filled",
              if: "stop_ord.state == 'filled'",
            },
            {
              id: "wait_overbought",
              kind: "wait",
              title: "Wait for RSI recovery",
              if: "size(bars.body) >= 15 && indicators.rsi({'real': bars.body.map(b, b.close), 'time_period': rsi_period})[0] > exit_rsi",
            },
          ],
        },
        {
          id: "exit_cleanup",
          kind: "if",
          if: "stop_ord.state != 'filled'",
          then: [
            {
              id: "cancel_stop",
              kind: "call",
              title: "Cancel resting stop",
              tool: "main.cancel",
              try: true,
              input: {
                handle: { cel: "stop_ord.handle" },
              },
            },
            {
              id: "close_position",
              kind: "call",
              title: "Take profit via close",
              tags: ["exit"],
              tool: "main.close",
              input: {
                spot: {
                  assets: { cel: "pair" },
                  fraction: 1.0,
                },
              },
            },
          ],
        },
      ],
    },
  });
}

/**
 * Deterministic Wilder RSI computed over newest-first `real` array (matching bars.body ordering).
 * Returns newest-first array where index 0 is the latest RSI value.
 */
function computeRsi(realNewestFirst: number[], period: number): number[] {
  const series = [...realNewestFirst].reverse();
  if (series.length < period + 1) return [50];
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = series[i]! - series[i - 1]!;
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  const rsis: number[] = [];
  const calc = (g: number, l: number) => (l === 0 ? 100 : g === 0 ? 0 : 100 - 100 / (1 + g / l));
  rsis.push(calc(avgGain, avgLoss));
  for (let i = period + 1; i < series.length; i++) {
    const diff = series[i]! - series[i - 1]!;
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    rsis.push(calc(avgGain, avgLoss));
  }
  return rsis.reverse();
}

/**
 * Build 120 realistic 1h OHLCV bars with two distinct trade regimes:
 *  - Bars 0..17: steady around $100 (RSI warmup)
 *  - Bars 18..31: sharp pullback down to ~$82 -> drives RSI < 35 -> triggers Entry #1
 *  - Bars 32..42: further selloff down to ~$72 -> hits 6% venue stop-loss -> Stop fill
 *  - Bars 43..58: stabilization & bounce back to ~$94 -> resets RSI above 50
 *  - Bars 59..72: second pullback down to ~$78 -> drives RSI < 35 -> triggers Entry #2
 *  - Bars 73..105: strong rally up to ~$118 -> drives RSI > 65 -> triggers main.close take-profit
 *  - Bars 106..119: gentle consolidation around ~$116
 */
function make120HourlyBars(startMs: number): Bar[] {
  const HOUR = 3_600_000;
  const closes: number[] = [];
  for (let i = 0; i < 120; i++) {
    let c: number;
    if (i < 18) {
      c = 100 + Math.sin(i * 0.6) * 0.6;
    } else if (i < 32) {
      const t = (i - 17) / 14;
      c = 100 - t * 18;
    } else if (i < 43) {
      const t = (i - 31) / 11;
      c = 82 - t * 10;
    } else if (i < 59) {
      const t = (i - 42) / 16;
      c = 72 + t * 22;
    } else if (i < 73) {
      const t = (i - 58) / 14;
      c = 94 - t * 16;
    } else if (i < 106) {
      const t = (i - 72) / 33;
      c = 78 + t * 40;
    } else {
      c = 118 - (i - 105) * 0.15;
    }
    closes.push(Number(c.toFixed(4)));
  }

  const bars: Bar[] = [];
  for (let i = 0; i < 120; i++) {
    const close = closes[i]!;
    const open = i === 0 ? close : closes[i - 1]!;
    const high = Number((Math.max(open, close) * 1.006).toFixed(4));
    const low = Number((Math.min(open, close) * 0.994).toFixed(4));
    // Give bars 18..35 moderate volume so volume cap is exercised on entry #1 (5% of 40 = 2 SOL/bar)
    const volume = i >= 18 && i <= 35 ? 40 : 500;
    bars.push([startMs + i * HOUR, open, high, low, close, volume]);
  }
  return bars;
}

function seedPaperNetRelease(db: ReturnType<typeof openDatabase>): string {
  const hash = canonicalHash(PAPER_NET_MANIFEST);
  db.query(
    `INSERT INTO thread_registry (hash, name, version, manifest, state, found_at)
     VALUES (?, ?, ?, ?, 'installed', ?)`,
  ).run(hash, PAPER_NET_MANIFEST.name, PAPER_NET_MANIFEST.version, JSON.stringify(PAPER_NET_MANIFEST), Date.now());
  return hash;
}

describe("@agentix/tradespace", () => {
  test("1. ensureDefaultPaperSector, ensureDefaultOrb, and resetOrb against real 4-file migrations", () => {
    const db = openDatabase(":memory:");
    const applied = migrate(db);
    expect(applied.length).toBe(4);
    assertChecksMatch(db);

    seedPaperNetRelease(db);

    // Idempotent default paper sector
    const firstSector = ensureDefaultPaperSector(db);
    const secondSector = ensureDefaultPaperSector(db);
    expect(secondSector).toEqual(firstSector);

    // Idempotent default orb with starting balance
    const { orb: orb1, created: created1 } = ensureDefaultOrb(db, firstSector.sectorId, {
      name: "Paper Main",
      thread: "paper-net",
      startingUsdc: 10000,
    });
    const { orb: orb1Again, created: created2 } = ensureDefaultOrb(db, firstSector.sectorId, {
      name: "Paper Main",
      thread: "paper-net",
      startingUsdc: 10000,
    });
    expect(created1).toBe(true);
    expect(created2).toBe(false);
    expect(orb1Again.id).toBe(orb1.id);
    expect(orb1.state).toBe("created");
    const paper1 = db.query<{ paper: string | null }, [number]>("SELECT paper FROM orbs WHERE id = ?").get(orb1.id)?.paper;
    expect(JSON.parse(paper1!).starting[0]).toEqual({ asset: "paper:usdc", amount: "10000000000", decimals: 6 });

    // Mark orb connected
    connected(db, orb1.id, "acct-paper-1");
    expect(getOrb(db, orb1.id).state).toBe("connected");

    // Resetting an orb archives the old orb and creates a fresh orb without deleting history
    const { archived, fresh } = resetOrb(db, orb1.id, {
      starting: [{ asset: "paper:usdc", amount: "25000000000", decimals: 6 }],
    });
    expect(archived.id).toBe(orb1.id);
    expect(archived.state).toBe("archived");
    expect(fresh.id).not.toBe(orb1.id);
    expect(fresh.state).toBe("created");
    const paper2 = db.query<{ paper: string | null }, [number]>("SELECT paper FROM orbs WHERE id = ?").get(fresh.id)?.paper;
    expect(JSON.parse(paper2!).starting[0]).toEqual({ asset: "paper:usdc", amount: "25000000000", decimals: 6 });

    const allOrbs = listOrbs(db, firstSector.sectorId);
    expect(allOrbs.length).toBe(2);
    db.close();
  });

  test("2. composerCheck validates an agentix: 2 strategy with indicators.rsi, main.trade, stop_loss, and main.close", () => {
    const { surface } = surfaceOf([PAPER_NET_MANIFEST, INDICATORS_MANIFEST]);
    const file = makeRsiStrategyFile();
    const res = CheckAnswer.parse(composerCheck(file, surface));
    if (!res.passed) {
      throw new Error(`composerCheck failed: ${JSON.stringify(res.problems)}`);
    }
    expect(res.passed).toBe(true);
  });

  test("3. replayBatch runs a deterministic 120-bar hourly backtest with entries, venue stop-loss, close, fees, slippage, volume cap, equityCurve, and per-fill trace metadata", async () => {
    const HOUR = 3_600_000;
    const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const bars = make120HourlyBars(startMs);
    const file = makeRsiStrategyFile();
    const { surface } = surfaceOf([PAPER_NET_MANIFEST, INDICATORS_MANIFEST]);

    const batch: Batch = {
      assets: ["paper:sol", "paper:usdc"],
      thread: "paper-net",
      trade: { spot: { assets: ["paper:sol", "paper:usdc"], side: "buy", type: "market", qty: { amount: "5000000000", asset: "paper:sol", decimals: 9 } } },
      bars,
      ms: HOUR,
      first: startMs,
      others: {},
      data: {},
      fingerprint: "test-120h-sol-usdc",
      rules: {
        orb: {},
        sector: {},
      },
      allowed: {
        modes: ["spot"],
        stop: true,
        oco: false,
        orderTypes: { spot: ["market", "limit", "stop_loss"] },
        kinds: ["spot"],
      },
      instrument: {
        kind: "spot",
        display: "SOL/USDC",
        assets: ["paper:sol", "paper:usdc"],
        base: "paper:sol",
        quote: "paper:usdc",
        quote_decimals: 6,
        settle: "paper:usdc",
        price_asset: "paper:usdc",
        qty_asset: "paper:sol",
        qty_decimals: 9,
        contract_size: "1",
        contract_asset: "paper:sol",
        lot_step: "0.01",
        min_qty: "0.1",
        tick_size: "0.01",
      },
      starting: [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }],
      thresholds: [],
      usd: null,
      hasUsdLimit: false,
      recorded: [],
      disarmed: [],
      gaps: [],
      costs: [
        {
          slippage_bps: 15,
          fee_bps: 10,
          volume_share_bps: 500, // 5% of bar volume -> on 40-vol bars caps at 2 SOL per bar!
          delay_ms: 0,
        },
      ],
      feeIn: "quote",
      values: {},
      sweep: [],
      cost_sources: {},
      file,
      surface,
      interval: "1h",
      from: startMs,
      to: startMs + 120 * HOUR,
      missions: [
        { at: startMs, mission: 1 },
        { at: startMs + 50 * HOUR, mission: 2 },
      ],
      toolAnswered: {},
      scoutAnswered: {},
    };

    const pureInvoke = async (thread: string, tool: string, input: unknown) => {
      if (thread === "indicators" && tool === "rsi") {
        const { real, time_period } = input as { real: number[]; time_period: number };
        return { output: computeRsi(real, time_period) };
      }
      return { error: { kind: "unknown_tool", message: `unknown ${thread}.${tool}` } };
    };

    const [reportA] = await replayBatch(batch, { pureInvoke });
    const [reportB] = await replayBatch(batch, { pureInvoke });

    expect(reportA).toBeDefined();
    expect(reportB).toBeDefined();
    // Determinism
    expect(reportA!.hash).toBe(reportB!.hash);
    expect(reportA!.unmatched).toEqual([]);

    const fills = reportA!.fills;
    expect(fills.length).toBeGreaterThanOrEqual(4);

    // Verify we have: entry fills, a venue stop-loss fill, and a main.close exit fill
    const buys = fills.filter((f) => f.side === "buy");
    const stops = fills.filter((f) => f.basis === "stop");
    const closes = fills.filter((f) => f.side === "sell" && f.basis !== "stop");

    expect(buys.length).toBeGreaterThanOrEqual(2);
    expect(stops.length).toBeGreaterThanOrEqual(1);
    expect(closes.length).toBeGreaterThanOrEqual(1);

    // Verify volume cap worked on entry #1 (40 vol * 5% = 2 SOL per bar -> split across multiple bars for 5 SOL order)
    const mission1Buys = buys.filter((f) => f.mission === 1);
    expect(mission1Buys.length).toBeGreaterThanOrEqual(2);
    const totalMission1Bought = mission1Buys.reduce((acc, f) => {
      const m = Money.from(f.qty);
      return acc + m.amount * 10n ** BigInt(18 - m.decimals);
    }, 0n);
    expect(totalMission1Bought).toBe(scaled("5", 18));

    // Verify fees & slippage were charged
    expect(Number(reportA!.fees["paper:usdc"] ?? "0")).toBeGreaterThan(0);
    for (const f of fills) {
      expect(Money.from(f.fee).amount).toBeGreaterThan(0n);
    }
    // Buy fill price must reflect positive slippage above bar open
    const firstBuy = buys[0]!;
    const firstBuyBar = bars.find((b) => b[0] === firstBuy.at);
    expect(firstBuyBar).toBeDefined();
    expect(Number(firstBuy.price)).toBeGreaterThan(firstBuyBar![1]);

    // Verify per-fill trace metadata for UI node/candle highlighting
    for (const f of fills) {
      expect(f.reason.length).toBeGreaterThan(0);
      expect(f.signal_time).not.toBeNull();
      expect(f.signal_price).not.toBeNull();
    }
    expect(buys[0]!.block_id).toBe("enter_long");
    expect(buys[0]!.block_title).toBe("Buy SOL on pullback");
    expect(stops[0]!.block_id).toBe("place_stop");
    expect(closes[0]!.block_id).toBe("close_position");
    expect(closes[0]!.block_title).toBe("Take profit via close");

    // Verify equity curve covers all 120 bars with drawdown tracking
    expect(reportA!.equityCurve.length).toBe(120);
    const maxDd = Math.max(...reportA!.equityCurve.map((p) => p.drawdownPct));
    expect(maxDd).toBeGreaterThan(0);
    for (const pt of reportA!.equityCurve) {
      expect(pt.equity).toBeGreaterThan(0);
      expect(pt.drawdownPct).toBeGreaterThanOrEqual(0);
      expect(pt.price).toBeGreaterThan(0);
    }

    // All positions closed by end of window
    expect(reportA!.still_open).toBe(0);
  });

  test("4. Door checkStart, admitEntry, and kill switch (raiseKill blocks entries while allowing closes)", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const hash = seedPaperNetRelease(db);

    const { sectorId } = ensureDefaultPaperSector(db);
    const { orb } = ensureDefaultOrb(db, sectorId, {
      name: "Door Test Orb",
      thread: "paper-net",
      startingUsdc: 10000,
    });
    connected(db, orb.id, "acct-door-1");

    // Seed initial orb cash in double-entry ledger so Door sees 10,000 paper:usdc free
    post(db, {
      sectorId,
      orbId: orb.id,
      seq: 1,
      entry: "opening-balance",
      legs: [
        { account: "external", money: { asset: "paper:usdc", amount: "-10000000000", decimals: 6 } },
        { account: "asset:paper:usdc", money: { asset: "paper:usdc", amount: "10000000000", decimals: 6 } },
      ],
    });

    // Create a mission in 'exploring' state
    const now = Date.now();
    const missionId = Number(
      db
        .query(
          `INSERT INTO missions (sector_id, started_by, state, command_id, command_hash, created_at)
           VALUES (?, 'user', 'exploring', ?, ?, ?)`,
        )
        .run(sectorId, "cmd-door-test-1", "hash-door-test-1", now).lastInsertRowid,
    );

    const trade = readTrade({
      spot: {
        assets: ["paper:sol", "paper:usdc"],
        side: "buy",
        type: "market",
        qty: { amount: "2000000000", asset: "paper:sol", decimals: 9 },
      },
    });

    // checkStart & admitEntry succeed before any kill
    expect(() =>
      checkStart(db, { orb_id: orb.id, assets: ["paper:sol", "paper:usdc"], mode: "spot" }),
    ).not.toThrow();

    const admitted = admitEntry(db, missionId, orb.id, trade, { kind: "user" });
    expect(admitted.id.length).toBeGreaterThan(0);

    // Simulate fill: mark action done, mission live, record fill in journal + post fill legs so mission holds 2 paper:sol
    db.query("UPDATE actions SET state = 'done' WHERE id = ?").run(admitted.id);
    db.query("UPDATE missions SET state = 'live' WHERE id = ?").run(missionId);
    const fillSeq = append(db, {
      sector_id: sectorId,
      mission_id: missionId,
      type: "fill",
      by: { kind: "thread", id: String(orb.instance_id ?? 1) },
      cause: admitted.id,
      content: {
        mission_id: missionId,
        action_id: admitted.id,
        assets: ["paper:sol", "paper:usdc"],
        trade: trade.json,
        qty: { asset: "paper:sol", amount: "2000000000", decimals: 9 },
        price: "100",
        moved: [
          { asset: "paper:sol", amount: "2000000000", decimals: 9 },
          { asset: "paper:usdc", amount: "-200000000", decimals: 6 },
        ],
        simulated: true,
      },
    });
    post(db, {
      sectorId,
      orbId: orb.id,
      seq: fillSeq,
      entry: `fill:${admitted.id}`,
      legs: fillLegs({
        missionId,
        opens: true,
        qty: { asset: "paper:sol", amount: "2000000000", decimals: 9 },
        moved: [
          { asset: "paper:sol", amount: "2000000000", decimals: 9 },
          { asset: "paper:usdc", amount: "-200000000", decimals: 6 },
        ],
      }),
    });

    // Raise a sector-level reduce kill
    raiseKill(
      db,
      sectorId,
      {
        reason: "pressed",
        scope: { kind: "sector", id: sectorId },
        level: "reduce",
        why: "Emergency halt new entries",
      },
      { kind: "user" },
    );

    // checkStart and admitEntry are now REFUSED with step "kill"
    let startErr: unknown;
    try {
      checkStart(db, { orb_id: orb.id, assets: ["paper:sol", "paper:usdc"], mode: "spot" });
    } catch (e) {
      startErr = e;
    }
    expect(startErr).toBeInstanceOf(Refused);
    expect((startErr as Refused).step).toBe("kill");

    let entryErr: unknown;
    try {
      admitEntry(db, missionId, orb.id, trade, { kind: "user" });
    } catch (e) {
      entryErr = e;
    }
    expect(entryErr).toBeInstanceOf(Refused);
    expect((entryErr as Refused).step).toBe("kill");

    // admitClose MUST still succeed under a kill switch!
    const closeAdmitted = admitClose(db, missionId, { kind: "user" });
    expect(closeAdmitted).not.toBeNull();
    expect(closeAdmitted!.length).toBeGreaterThan(0);

    expect(hash.length).toBeGreaterThan(0);
    db.close();
  });
});
