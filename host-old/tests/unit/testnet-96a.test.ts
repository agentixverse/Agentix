// Step 9.6a: What the testnet really does, measured (offline deterministic proof suite against
// recorded Binance Spot testnet shapes and the real host door, gate, studio, revoke, and reconciliation).
// Live-key runs: `bun host-old/tests/live/testnet-96a.ts <keys.json>`.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { instrumentOf, reportFrom, statementFrom, whyFrom } from "../../../threads/binance-testnet/logic/binance.js";
import { migrate } from "../../src/infrastructure/database";
import { createGates } from "../../src/infrastructure/gate";
import { noticeSilence, statementHeard } from "../../src/reflex/reconcile";
import { FILLS_TO_MEASURE, measuredCosts } from "../../src/reflex/studio";
import { ThreadUnavailable } from "../../src/sandbox/sandboxes";
import { Manifest } from "../../src/threads/manifest";
import { admit, byHash } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { Refused } from "../../src/trading/door";
import { standingKills } from "../../src/trading/kills";
import { actionsOf, getAction, getMission } from "../../src/trading/positions";
import { revokeRelease } from "../../src/trading/revoking";
import { createTrading } from "../../src/trading/trading";
import { compareGateWait, computeRoomGaps, computeSlippageAndDelay, formatReportTable } from "../live/metrics";
import { cancelFor, cancelStopGap, closedMarket, gateShuts, roomArrivals, sellStop, spikeOrders, stopBelowBid } from "../live/requests";
import { installEverything } from "../fixtures/install";

const BINANCE_MANIFEST = JSON.parse(readFileSync(join(import.meta.dir, "../../../threads/binance-testnet/agx.json"), "utf8"));
const PAIR: [string, string] = ["binance:ETH", "binance:USDT"];
const QTY = { amount: "5000000", asset: "binance:ETH", decimals: 8 }; // 0.05 ETH

const ETHUSDT_TRADING = {
  symbol: "ETHUSDT",
  status: "TRADING",
  baseAsset: "ETH",
  quoteAsset: "USDT",
  isSpotTradingAllowed: true,
  filters: [
    { filterType: "PRICE_FILTER", minPrice: "0.01000000", maxPrice: "1000000.00000000", tickSize: "0.01000000" },
    { filterType: "LOT_SIZE", minQty: "0.00010000", maxQty: "9000.00000000", stepSize: "0.00010000" },
    { filterType: "NOTIONAL", minNotional: "5.00000000", applyMinToMarket: true, maxNotional: "9000000.00000000", applyMaxToMarket: false, avgPriceMins: 5 },
  ],
};

const ETHUSDT_BREAK = { ...ETHUSDT_TRADING, status: "BREAK" };
const LIST = (symbol: string) => (symbol === "ETHUSDT" ? PAIR : [`binance:${symbol}`]);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), "agx-96a-"));
  dirs.push(dir);
  const db = new Database(join(dir, "agentix.db"));
  migrate(db);
  return { db, dir };
}

function setupBinanceWorld(opts: {
  mode?: "paper" | "live";
  closedMarket?: boolean;
  onTrade?: (input: any) => Promise<any>;
  onStatus?: (input: any) => Promise<any>;
  onCancel?: (input: any) => Promise<any>;
  /** A venue whose statement says what each position holds (capabilities.statement.positions). */
  positions?: boolean;
} = {}) {
  const { db, dir } = makeDb();
  const manifest = opts.positions ? { ...BINANCE_MANIFEST, capabilities: { ...BINANCE_MANIFEST.capabilities, statement: { ...BINANCE_MANIFEST.capabilities.statement, positions: true } } } : BINANCE_MANIFEST;
  const raw = JSON.stringify(manifest);
  const releaseHash = sha256(raw);
  admit(db, Manifest.parse(manifest), {}, releaseHash, () => {});
  const { sector } = createSector(db, { command_id: "s-96a", name: "Testnet", mode: opts.mode ?? "paper" });
  installEverything(db, sector.id);
  const { orb } = createOrb(db, { command_id: "o-96a", sector_id: sector.id, name: "Binance", network: "binance-testnet" });
  db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);

  const calls: Array<{ tool: string; input: any }> = [];
  const parsedInstrument = instrumentOf(ETHUSDT_TRADING);
  const sandboxes: any = {
    gateOf: () => null,
    instrument: async () => {
      if (opts.closedMarket) {
        const closed = instrumentOf(ETHUSDT_BREAK);
        if (!closed) throw new Error("ETHUSDT is not TRADING (status: BREAK)");
        return closed;
      }
      return parsedInstrument;
    },
    ask: async (_scope: unknown, tool: string, input?: any) => {
      calls.push({ tool, input });
      if (tool === "quote") {
        if (opts.closedMarket) throw new Error("market closed: no quote");
        return { bid: "2000.00", ask: "2001.00", as_of: Date.now(), simulated: true };
      }
      if (tool === "status") {
        if (opts.onStatus) return opts.onStatus(input);
        return { action_id: input.action_id, state: "not_found" };
      }
      throw new Error(`unexpected ask ${tool}`);
    },
    call: async (_scope: unknown, tool: string, input: any) => {
      calls.push({ tool, input });
      if (tool === "trade") {
        if (opts.onTrade) return opts.onTrade(input);
        const s = input.spot;
        if (s.type === "market") {
          const order = {
            symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 100 + calls.length,
            clientOrderId: input.action_id, executedQty: "0.05000000", status: "FILLED",
            side: s.side.toUpperCase(), transactTime: Date.now(),
          };
          const trade = { qty: "0.05000000", quoteQty: "100.05000000", price: "2001.00000000", commission: "0.00000000", commissionAsset: "ETH" };
          return reportFrom(input.action_id, order, [trade], s.qty);
        }
        return reportFrom(
          input.action_id,
          { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 200 + calls.length, clientOrderId: input.action_id, executedQty: "0.00000000", status: "NEW", side: s.side.toUpperCase(), transactTime: Date.now() },
          [],
          s.qty,
        );
      }
      if (tool === "status") {
        if (opts.onStatus) return opts.onStatus(input);
        return { action_id: input.action_id, state: "not_found" };
      }
      if (tool === "cancel") {
        if (opts.onCancel) return opts.onCancel(input);
        return { action_id: input.action_id, state: "filled", at: Date.now(), simulated: true };
      }
      throw new Error(`unexpected tool ${tool}`);
    },
    stop: async () => {},
    stopFor: async () => {},
    stopRelease: async () => {},
    statementSaid: () => {},
    statementOf: async () => statementFrom({ balances: [{ asset: "USDT", free: "10000.00000000", locked: "0.00000000" }], commissionRates: { taker: "0.001" } }, [], Date.now(), LIST),
  };

  const trading = createTrading({
    db: () => db,
    sandboxes,
    valuation: { priced: async () => ({ usd: () => 2000n * 10n ** 8n, closed: false }) } as any,
    log: () => {},
    drainMs: 50,
    callTimeoutMs: 500,
    sweepMs: 60_000,
    evaluate: async () => ({ ok: true, value: false }) as any,
    dataDir: dir,
  });

  let mSeq = 0;
  const newMission = (cmdId = `m-${++mSeq}`) =>
    Number(
      db
        .query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, NULL, NULL, 'user', 'exploring', ?, ?, ?)")
        .run(sector.id, cmdId, sha256(cmdId), Date.now()).lastInsertRowid,
    );

  return { db, sector, orb, releaseHash, trading, calls, sandboxes, newMission };
}

describe("9.6a Row 1: thirty live entries for default slippage and delay + metrics library", () => {
  test("measuredCosts ignores simulated fills, returns null below 30, and computes medians at 30 live entries", () => {
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'live', 'live', 'active', '{}', 's1', 'h1', 1)").run();
    db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'binance-testnet', 'h', 'attached', 1)"); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
    db.query("INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at) VALUES (1, 1, 1, ?, '1m', 'deployed', '{}', 'd1', 'hd1', 1)").run(
      JSON.stringify({ spot: { assets: PAIR, side: "buy", qty: QTY, type: "market" } }),
    );

    let seq = 0;
    const insertEntry = (i: number, opts: { simulated: boolean; price: string; close: number; delayMs: number }) => {
      const cmdId = `signal:1:binance-eth-usdt:${i}`;
      const actId = `act-${String(i).padStart(28, "0")}`;
      const barT = 1_700_000_000_000 + i * 60_000;
      const fillAt = barT + 60_000 + opts.delayMs;
      db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, 1, 'reflex', 'closed', ?, 'hm', ?)").run(i, cmdId, barT);
      db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, ?, 1, 'trade', ?, ?, 'done', 'reflex', ?)").run(
        actId, i, JSON.stringify({ spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } }), actId, barT,
      );
      db.query("INSERT INTO journal (sector_id, seq, type, by_kind, cause, at, visible_at, content) VALUES (1, ?, 'signal', 'reflex', ?, ?, ?, ?)").run(++seq, cmdId, barT + 60_000, barT + 60_000, JSON.stringify({ bar_t: barT, close: opts.close }));
      db.query("INSERT INTO journal (sector_id, seq, type, by_kind, cause, at, visible_at, content) VALUES (1, ?, 'fill', 'thread', ?, ?, ?, ?)").run(
        ++seq, actId, fillAt, fillAt,
        JSON.stringify({ assets: PAIR, side: "buy", price: opts.price, qty: QTY, simulated: opts.simulated }),
      );
    };

    // 10 simulated fills never count toward FILLS_TO_MEASURE (30).
    for (let i = 1; i <= 10; i++) insertEntry(i, { simulated: true, price: "2010.00", close: 2000, delayMs: 900 });
    expect(measuredCosts(db, "binance-testnet", PAIR)).toBeNull();

    // 29 live fills still returns null.
    for (let i = 11; i <= 39; i++) {
      const price = i % 2 === 0 ? "2001.00" : "2003.00"; // +5 bps or +15 bps vs 2000
      const delayMs = i % 2 === 0 ? 400 : 800;
      insertEntry(i, { simulated: false, price, close: 2000, delayMs });
    }
    expect(measuredCosts(db, "binance-testnet", PAIR)).toBeNull();

    // 30th live fill crosses FILLS_TO_MEASURE (30) and yields exact medians (studio median uses sorted[floor(n/2)]).
    insertEntry(40, { simulated: false, price: "2001.00", close: 2000, delayMs: 400 });
    expect(measuredCosts(db, "binance-testnet", PAIR)).toEqual({ slippage_bps: 15, delay_ms: 800, fills: FILLS_TO_MEASURE });
  });

  test("metrics library computes Decision 22 slippage/delay, room gaps, gate wait delta, and GFM report table", () => {
    const entries = Array.from({ length: 30 }, (_, i) => ({
      side: (i % 2 === 0 ? "buy" : "sell") as "buy" | "sell",
      fillPrice: i % 2 === 0 ? 2001.0 : 1999.0,
      quoteBid: 1999.5,
      quoteAsk: 2000.5,
      decidedAtMs: 1_000_000 + i * 1000,
      filledAtMs: 1_000_000 + i * 1000 + 250 + (i % 3) * 50,
    }));
    const stats = computeSlippageAndDelay(entries);
    expect(stats.count).toBe(30);
    expect(stats.medianSlippageVsMidBps).toBeCloseTo(5, 1);
    expect(stats.worseThanTouchCount).toBe(30);
    expect(stats.medianDelayMs).toBe(300);
    expect(stats.decision22Summary).toContain("30");

    const gaps = computeRoomGaps([0, 5000, 10050, 15000, 20020, 35000]);
    expect(gaps.gaps).toBe(5);
    expect(gaps.medianGapMs).toBe(5020);
    expect(gaps.maxGapMs).toBe(14980);
    expect(gaps.outliersMs).toEqual([14980]);

    const gateOk = compareGateWait(30_000, 30_200);
    expect(gateOk.expectedMs).toBe(30_000);
    expect(gateOk.withinTolerance).toBe(true);
    const gateCap = compareGateWait(600_000, 300_500);
    expect(gateCap.expectedMs).toBe(300_000);
    expect(gateCap.withinTolerance).toBe(true);

    const md = formatReportTable([{ claim: "Closed market", specRule: "laws/door.6", observed: "BREAK refused", number: "0 orders sent", date: "2026-11-22" }]);
    expect(md).toContain("| Claim | Spec rule | What the testnet did | Number | Date |");
    expect(md).toContain("| Closed market | laws/door.6 | BREAK refused | 0 orders sent | 2026-11-22 |");
  });
});

describe("9.6a Row 2: a stop that fired at the venue while Agentix was down", () => {
  // proves: laws/door.22
  test("boot recovery asks about a resting stop, records the venue fill, and closes the mission", async () => {
    let stopFired = false;
    const w = setupBinanceWorld({
      onStatus: async ({ action_id }) => {
        if (!stopFired) {
          return reportFrom(
            action_id,
            { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 202, clientOrderId: action_id, executedQty: "0.00000000", status: "NEW", side: "SELL", updateTime: Date.now() },
            [],
            QTY,
          );
        }
        return reportFrom(
          action_id,
          { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 202, clientOrderId: action_id, executedQty: "0.05000000", status: "FILLED", side: "SELL", updateTime: Date.now() },
          [{ qty: "0.05000000", quoteQty: "97.50000000", price: "1950.00000000", commission: "0.00000000", commissionAsset: "USDT" }],
          QTY,
        );
      },
    });

    const missionId = w.newMission("m-stop-fire");
    await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
    expect(getMission(w.db, missionId)!.state).toBe("live");

    await w.trading.armStop(missionId, "1950.00");
    const stopAct = actionsOf(w.db, missionId).find((a) => a.state === "resting")!;
    expect(stopAct).toBeDefined();
    expect(stopAct.state).toBe("resting");

    // Simulate host downtime while the stop fires on Binance testnet.
    stopFired = true;
    await w.trading.recover();

    expect(getAction(w.db, stopAct.id)!.state).toBe("done");
    expect(getMission(w.db, missionId)!.state).toBe("closed");
    const fills = w.db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'fill' ORDER BY seq").all(w.sector.id, missionId) as { content: string }[];
    expect(fills.length).toBe(2);
    expect(JSON.parse(fills[1]!.content).price).toBe("1950");
  });
});

describe("9.6a Row 3: revoking a release with a real position open", () => {
  // proves: laws/kill-switch.9
  test("revoking binance-testnet with an open position raises reduce, closes cleanly, and archives the orb", async () => {
    const w = setupBinanceWorld();
    const missionId = w.newMission("m-revoke");
    await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
    expect(getMission(w.db, missionId)!.state).toBe("live");

    // Revoke the network thread release without flatten: orb gets reduce, stays alive to close.
    revokeRelease(w.db, w.releaseHash, {});
    expect(byHash(w.db, w.releaseHash)?.state).toBe("revoking");
    expect(standingKills(w.db, w.sector.id).some((k) => k.reason === "trust_revoked" && k.level === "reduce")).toBe(true);

    // New entries are refused while revoking.
    const blockedId = w.newMission("m-blocked");
    await expect(
      w.trading.enter(blockedId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } }),
    ).rejects.toThrow(Refused);

    // Existing position can still close cleanly.
    await w.trading.close(missionId, undefined, { kind: "user" });
    expect(getMission(w.db, missionId)!.state).toBe("closed");

    // Once flat, leaveRevoked archives the network orb and finishes revocation.
    await w.trading.leaveRevoked();
    const orbAfter = w.db.query("SELECT state FROM orbs WHERE id = ?").get(w.orb.id) as { state: string };
    expect(orbAfter.state).toBe("archived");
    expect(byHash(w.db, w.releaseHash)?.state).toBe("revoked");
  });
});

describe("9.6a Row 5: a reply lost on the way back -> unknown -> resolved by status", () => {
  // proves: laws/door.18, laws/door.20, laws/door.21, laws/door.23, laws/door.24
  test("lost reply leaves action unknown, status resolves by same action id without resending, late fill raises reduce kill, writeOff resolves stuck unknown", async () => {
    const w = setupBinanceWorld({
      onTrade: async () => {
        throw new ThreadUnavailable("socket closed after send");
      },
      onStatus: async ({ action_id }) =>
        reportFrom(
          action_id,
          { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 301, clientOrderId: action_id, executedQty: "0.05000000", status: "FILLED", side: "BUY", updateTime: Date.now() },
          [{ qty: "0.05000000", quoteQty: "100.05000000", price: "2001.00000000", commission: "0.00000000", commissionAsset: "ETH" }],
          QTY,
        ),
    });

    const missionId = w.newMission("m-lost-reply");
    await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
    const act = actionsOf(w.db, missionId)[0]!;
    expect(act.state).toBe("unknown");

    // Resolve via boot recovery / status with the same action id (never a second trade call).
    const tradesBefore = w.calls.filter((c) => c.tool === "trade").length;
    await w.trading.recover();
    expect(w.calls.filter((c) => c.tool === "trade").length).toBe(tradesBefore);
    expect(w.calls.some((c) => c.tool === "status" && c.input.action_id === act.id)).toBe(true);
    expect(getAction(w.db, act.id)!.state).toBe("done");
    expect(getMission(w.db, missionId)!.state).toBe("live");

    // Rule 24: manual write-off resolves a stuck `unknown` action to `failed`.
    const w2 = setupBinanceWorld({
      onTrade: async () => {
        throw new ThreadUnavailable("network cut");
      },
    });
    const m2 = w2.newMission("m-writeoff");
    await w2.trading.enter(m2, w2.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
    const act2 = actionsOf(w2.db, m2)[0]!;
    expect(act2.state).toBe("unknown");
    w2.trading.writeOff(act2.id, "testnet key rotated, confirmed not executed");
    expect(getAction(w2.db, act2.id)!.state).toBe("failed");
    const wo = w2.db.query("SELECT by_kind, content FROM journal WHERE sector_id = ? AND type = 'action.written_off'").get(w2.sector.id) as { by_kind: string; content: string } | null;
    expect(wo?.by_kind).toBe("user");

    // Rule 23: a late fill arriving for a final (`failed`) action is not applied and raises a `reduce` kill.
    w2.trading.reported(w2.orb.id, {
      action_id: act2.id,
      state: "filled",
      filled: QTY,
      price: "2001.00",
      moved: [QTY, { amount: "-10005000000", asset: "binance:USDT", decimals: 8 }],
      at: Date.now(),
      simulated: true,
    });
    expect(standingKills(w2.db, w2.sector.id).some((k) => k.reason === "fill_for_final" && k.level === "reduce")).toBe(true);
  });
});

describe("9.6a Row 6: the gate's waits measured against Binance Retry-After", () => {
  // proves: threads/errors.7, threads/errors.8, threads/errors.9, threads/errors.10
  test("Binance 429/418 Retry-After shuts gate capped at 5m, close does not shorten, missing header doubles 1s..60s, paper gate isolated", () => {
    const r429 = whyFrom(429, 30, { code: -1003, msg: "Too much request weight used" });
    expect(r429).toEqual({ kind: "rate_limited", retry_after_ms: 30_000 });
    const r418 = whyFrom(418, 600, { code: -1003, msg: "Way too much request weight used" });
    expect(r418).toEqual({ kind: "rate_limited", retry_after_ms: 600_000 });

    let t = 1_000_000;
    const logs: Array<{ event: string; detail?: Record<string, unknown> }> = [];
    const gates = createGates({
      onPaper: (orbId) => orbId === 2,
      log: (event, detail) => logs.push({ event, detail }),
      now: () => t,
    });

    const liveOrb1 = { thread: "binance-testnet", orb_id: 1 };
    const liveOrb3 = { thread: "binance-testnet", orb_id: 3 };
    const paperOrb2 = { thread: "binance-testnet", orb_id: 2 };

    // Rule 7: venue wait respected, shared across live orbs, close answering during wait does not shorten it.
    gates.shutFor(liveOrb1, r429!.retry_after_ms);
    expect(gates.shut(liveOrb1)?.waitMs).toBe(30_000);
    expect(gates.shut(liveOrb3)?.waitMs).toBe(30_000);
    // Rule 10: paper orb's gate is isolated.
    expect(gates.shut(paperOrb2)).toBeNull();

    // A close succeeding 5s later does NOT open the gate early.
    t += 5_000;
    gates.answered(liveOrb1);
    expect(gates.shut(liveOrb1)).not.toBeNull();

    // After 30s passes, an answer opens the gate.
    t += 26_000;
    expect(gates.shut(liveOrb1)).toBeNull();
    gates.answered(liveOrb1);
    expect(gates.since(liveOrb1)).toBeUndefined();

    // Rule 7 & 9: 600s Retry-After is capped at maxMs (300_000 = 5m), and since tracks continuous shut duration.
    gates.shutFor(liveOrb1, r418!.retry_after_ms);
    expect(gates.shut(liveOrb1)?.waitMs).toBe(300_000);
    expect(gates.since(liveOrb1)).toBe(t);
    t += 300_001;
    expect(t - gates.since(liveOrb1)!).toBeGreaterThan(gates.maxMs);

    // Rule 8: no Retry-After -> 1s doubling to at most 60s on paper orb.
    const rNoHeader = whyFrom(429, 0, null);
    expect(rNoHeader).toEqual({ kind: "rate_limited" });
    const expectedWaits = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000];
    for (const want of expectedWaits) {
      gates.shutFor(paperOrb2, rNoHeader!.retry_after_ms);
      expect(gates.shut(paperOrb2)?.waitMs).toBe(want);
      t += want + 1;
    }
  });
});

describe("9.6a Row 7: a closed market seen live, and the door's refusal", () => {
  // proves: laws/door.6
  test("Binance symbol with status BREAK is excluded by instrumentOf and refused at the door", async () => {
    expect(instrumentOf(ETHUSDT_BREAK)).toBeNull();
    const w = setupBinanceWorld({ closedMarket: true });
    const missionId = w.newMission("m-closed-mkt");
    await expect(
      w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } }),
    ).rejects.toThrow(/BREAK|not TRADING|closed/i);
    expect(w.calls.filter((c) => c.tool === "trade").length).toBe(0);
  });
});

describe("9.6a Row 8: a venue reset raises reconciliation suspense and unexplained_money kill", () => {
  // proves: laws/reconciliation.7
  test("a sudden unexplained testnet balance reset posts to suspense, raises unexplained_money kill, and >5m gate silence raises no_statement", async () => {
    const w = setupBinanceWorld();
    const baseStmt = statementFrom(
      { balances: [{ asset: "USDT", free: "10000.00000000", locked: "0.00000000" }], commissionRates: { taker: "0.001" } },
      [],
      1_000,
      LIST,
    );
    await statementHeard(w.db, w.sandboxes, { id: w.orb.id, sector_id: w.sector.id }, baseStmt);
    expect(standingKills(w.db, w.sector.id)).toEqual([]);

    // Venue resets account balances overnight (e.g. +5000 USDT unexplained).
    const resetStmt = statementFrom(
      { balances: [{ asset: "USDT", free: "15000.00000000", locked: "0.00000000" }], commissionRates: { taker: "0.001" } },
      [],
      2_000,
      LIST,
    );
    await statementHeard(w.db, w.sandboxes, { id: w.orb.id, sector_id: w.sector.id }, resetStmt);

    const kills = standingKills(w.db, w.sector.id);
    expect(kills.some((k) => k.reason === "unexplained_money" && k.level === "reduce")).toBe(true);
    const unexplained = w.db.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'reconcile.unexplained'").all(w.sector.id) as { content: string }[];
    expect(unexplained.length).toBe(1);
    expect(JSON.parse(unexplained[0]!.content).asset).toBe("binance:USDT");

    // Also verify threads/errors.9 via noticeSilence: a gate shut past 5 min marks the orb unverified (no_statement).
    noticeSilence(
      w.db,
      { statementGateSince: () => 10_000, gateMaxMs: 300_000 },
      { id: w.orb.id, sector_id: w.sector.id },
      180_000,
      10_000 + 300_001,
    );
    expect(standingKills(w.db, w.sector.id).some((k) => k.reason === "no_statement")).toBe(true);
  });
});

// The live harness's requests, checked offline so a wrong endpoint, field or price side can't slip back
// in (Master 9.6 R1 F1-F4). They are the thread's own orderRequest, at agx test's prices.
describe("9.6a live harness: request builders and read-outs", () => {
  const ETH = { amount: "1000000", asset: "binance:ETH", decimals: 8 };
  const orders = Object.fromEntries(spikeOrders("ETHUSDT", 2000, "0.01000000", ETH, (t) => `id-${t}`));

  test("Spike 1 sends seven spot types, each resting sell on the side Binance accepts", () => {
    expect(Object.keys(orders)).toEqual(["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit", "oco"]);
    expect(orders.market!.params).toMatchObject({ side: "BUY", type: "MARKET", quantity: "0.01" });
    for (const t of ["limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"]) {
      expect(orders[t]!.path).toBe("/api/v3/order");
      expect(orders[t]!.params.side).toBe("SELL");
    }
    // A sell take-profit or limit rests above the ask; a sell stop-loss below it.
    expect(Number(orders.limit!.params.price)).toBeGreaterThan(2000);
    expect(Number(orders.take_profit!.params.stopPrice)).toBeGreaterThan(2000);
    expect(Number(orders.take_profit_limit!.params.stopPrice)).toBeGreaterThan(2000);
    expect(Number(orders.stop_loss!.params.stopPrice)).toBeLessThan(2000);
    expect(Number(orders.stop_loss_limit!.params.stopPrice)).toBeLessThan(2000);
    expect(orders.take_profit!.params).toMatchObject({ type: "TAKE_PROFIT", stopPrice: "2400.00" });
    expect(orders.stop_loss!.params).toMatchObject({ type: "STOP_LOSS", stopPrice: "1600.00" });
  });

  test("Spike 1's OCO is the v3 order-list endpoint with above/below legs, and cancels by orderListId", () => {
    const oco = orders.oco!;
    expect(oco.path).toBe("/api/v3/orderList/oco");
    expect(oco.params).toMatchObject({ side: "SELL", aboveType: "LIMIT_MAKER", abovePrice: "2400.00", belowType: "STOP_LOSS", belowStopPrice: "1600.00" });
    expect(oco.params).not.toHaveProperty("type");
    expect(oco.params).not.toHaveProperty("stopLimitPrice");
    expect(cancelFor("ETHUSDT", oco, { orderListId: 77 })).toEqual({ method: "DELETE", path: "/api/v3/orderList", params: { symbol: "ETHUSDT", orderListId: "77" } });
    expect(cancelFor("ETHUSDT", oco, { orderListId: -1 })).toBeNull();
    expect(cancelFor("ETHUSDT", orders.limit!, { orderId: 9 })).toEqual({ method: "DELETE", path: "/api/v3/order", params: { symbol: "ETHUSDT", orderId: "9" } });
    expect(cancelFor("ETHUSDT", orders.limit!, null)).toBeNull();
  });

  test("Spike 2 moves a sell stop and times cancel-sent to new-stop-acked", () => {
    expect(sellStop("ETHUSDT", "1600.00", ETH, "s1").params).toMatchObject({ side: "SELL", type: "STOP_LOSS", stopPrice: "1600.00", newClientOrderId: "s1" });
    expect(cancelStopGap({ cancelSentAt: 1000, cancelAckAt: 1080, stopAckAt: 1150 })).toEqual({ cancelMs: 80, placeMs: 70, uncoveredMs: 150 });
  });

  test("Row 2's stop trigger is below the bid, snapped down to the tick", () => {
    expect(stopBelowBid(2000.37, "0.01000000")).toBe("1999.36"); // 2000.37 * 0.9995 = 1999.369, floored
    expect(Number(stopBelowBid(2000.37, "0.01000000"))).toBeLessThan(2000.37);
    expect(stopBelowBid(3.14159, "0.00010000", 100)).toBe("3.1101");
  });

  test("Row 4 keeps one arrival series per room, and counts arrivals coalesced inside one poll", () => {
    const stamps = new Map<string, number[]>();
    const coalesced = new Map<string, number>();
    roomArrivals({ "price.ETH": 1, "clock.5s": 4 }, { "price.ETH": 2, "clock.5s": 4 }, 100, stamps, coalesced);
    roomArrivals({ "price.ETH": 2, "clock.5s": 4 }, { "price.ETH": 5, "clock.5s": 5, "new.room": 1 }, 200, stamps, coalesced);
    expect(Object.fromEntries(stamps)).toEqual({ "price.ETH": [100, 200], "clock.5s": [200] });
    expect(Object.fromEntries(coalesced)).toEqual({ "price.ETH": 2 });
  });

  test("Row 6 reads the host gate's own gate-shut lines, not a venue burst", () => {
    const lines = ['{"at":1,"event":"listening","port":1}', '{"at":2,"event":"gate-shut","thread":"binance-testnet","wait_ms":2000}', "not json"];
    expect(gateShuts(lines)).toEqual([{ thread: "binance-testnet", waitMs: 2000 }]);
    expect(gateShuts([])).toEqual([]);
  });

  test("Row 7 tries the closed symbol's own pair, never a trading one", () => {
    const symbols = [
      { symbol: "ETHUSDT", status: "TRADING", baseAsset: "ETH", quoteAsset: "USDT" },
      { symbol: "XRPBUSD", status: "BREAK", baseAsset: "XRP", quoteAsset: "BUSD" },
    ];
    expect(closedMarket(symbols)).toEqual({ symbol: "XRPBUSD", status: "BREAK", assets: ["binance:XRP", "binance:BUSD"] });
    expect(closedMarket(symbols.slice(0, 1))).toBeNull();
  });
});

describe("a door refusal of an entry is on the record", () => {
  // proves: laws/door.30
  // concepts/policy.journal: enter's refusal survives its own rollback, with the ask as its cause, and the exploration stays exploring
  test("a refused enter journals refused on the mission, caused by its ask, and the mission stays exploring", async () => {
    const w = setupBinanceWorld();
    w.db.query("UPDATE sectors SET policy = ? WHERE id = ?").run(JSON.stringify({ max_trades_per_run: 0 }), w.sector.id);
    const missionId = w.newMission("m-refused");
    const thrown = await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } }, { kind: "composer" } as never, { id: "ask-1", to: "door" }).then(() => null, (e) => e);
    expect(thrown).toBeInstanceOf(Refused);
    const refused = w.db.query("SELECT mission_id, cause, content FROM journal WHERE type = 'refused'").all() as { mission_id: number; cause: string; content: string }[];
    expect(refused.length).toBe(1);
    expect(refused[0]!.mission_id).toBe(missionId);
    expect(refused[0]!.cause).toBe("ask-1");
    expect(JSON.parse(refused[0]!.content).step).toBe("policy");
    expect(getMission(w.db, missionId)!.state).toBe("exploring");
  });

  // proves: laws/door.30
  // concepts/policy.journal: a refusal inside admitEntry's transaction is committed, not rolled back with it (10.1d R3-2)
  test("a second entry past max_trades_per_run is refused inside the transaction, and the refusal is committed", async () => {
    const w = setupBinanceWorld();
    w.db.query("UPDATE sectors SET policy = ? WHERE id = ?").run(JSON.stringify({ max_trades_per_run: 1 }), w.sector.id);
    const missionId = w.newMission("m-second");
    await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
    const thrown = await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } }, { kind: "composer" } as never, { id: "ask-2", to: "door" }).then(() => null, (e) => e);
    expect(thrown).toBeInstanceOf(Refused);
    const refused = w.db.query("SELECT mission_id, cause, content FROM journal WHERE type = 'refused'").all() as { mission_id: number; cause: string; content: string }[];
    expect(refused.map((r) => [r.mission_id, r.cause, JSON.parse(r.content).step])).toEqual([[missionId, "ask-2", "policy"]]);
  });

  // proves: composer/runtime.8
  // a refused ask, replayed, is answered from its record: one refusal, nothing admitted
  test("the same refused ask, replayed after the cap lifts, is refused again from the record and journaled once", async () => {
    const w = setupBinanceWorld();
    w.db.query("UPDATE sectors SET policy = ? WHERE id = ?").run(JSON.stringify({ max_trades_per_run: 0 }), w.sector.id);
    const missionId = w.newMission("m-replay");
    const ask = { id: "ask-3", to: "door" };
    const trade = { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } };
    expect(await w.trading.enter(missionId, w.orb.id, trade, { kind: "composer" } as never, ask).then(() => null, (e) => e)).toBeInstanceOf(Refused);
    w.db.query("UPDATE sectors SET policy = '{}' WHERE id = ?").run(w.sector.id);
    expect(await w.trading.enter(missionId, w.orb.id, trade, { kind: "composer" } as never, ask).then(() => null, (e) => e)).toBeInstanceOf(Refused);
    expect((w.db.query("SELECT count(*) n FROM journal WHERE type = 'refused'").get() as { n: number }).n).toBe(1);
    expect(actionsOf(w.db, missionId).length).toBe(0);
  });
});

describe('9.4d a resting exit sized "held": what the trade holds, floored onto the lot', () => {
  // Binance takes a market buy's fee in the coin bought: 0.05 ETH bought leaves 0.04995 held, off the 0.0001 lot step.
  const feeInBase = (o: { commission?: string; positions?: boolean } = {}) => setupBinanceWorld({
    ...(o.positions ? { positions: true } : {}),
    onTrade: async (input) => {
      const s = input.spot;
      if (s.type === "market") {
        const order = { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 101, clientOrderId: input.action_id, executedQty: "0.05000000", status: "FILLED", side: s.side.toUpperCase(), transactTime: Date.now() };
        return reportFrom(input.action_id, order, [{ qty: "0.05000000", quoteQty: "100.05000000", price: "2001.00000000", commission: o.commission ?? "0.00005000", commissionAsset: "ETH" }], s.qty);
      }
      return reportFrom(input.action_id, { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 201, clientOrderId: input.action_id, executedQty: "0.00000000", status: "NEW", side: s.side.toUpperCase(), transactTime: Date.now() }, [], s.qty);
    },
  });
  const bought = async (w: ReturnType<typeof setupBinanceWorld>) => {
    const missionId = w.newMission();
    await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
    expect(getMission(w.db, missionId)!.state).toBe("live");
    return missionId;
  };
  const stopSent = (w: ReturnType<typeof setupBinanceWorld>) => w.calls.filter((c) => c.tool === "trade" && c.input.spot.type === "stop_loss").map((c) => c.input.spot);

  test('a "held" stop over a fee-in-base buy rests for exactly what is held, floored onto the lot step', async () => {
    // proves: laws/door.29, modes/spot/overview.8
    const w = feeInBase();
    const missionId = await bought(w);
    await w.trading.armStop(missionId, "1950.00", { kind: "composer" } as never, { qty: "held" });
    const stop = actionsOf(w.db, missionId).find((a) => a.state === "resting");
    expect(stop).toBeDefined();
    // 0.04995 held floors to 0.0499 on the 0.0001 lot step; the 0.00005 under the step stays held.
    expect((stop!.trade as { spot: { qty: unknown } }).spot.qty).toEqual({ amount: "4990000", asset: "binance:ETH", decimals: 8 });
    expect(stopSent(w).map((s) => [s.qty.amount, s.trigger_price])).toEqual([["4990000", "1950.00"]]);
  });

  // Door rule 4 (host-issues-threads E2c): an exit's price off the tick is put onto it on the side that never loosens
  // it (a sell's up), where v1 refused it.
  test('a "held" stop with its trigger off the tick is sent with it put up onto the tick', async () => {
    const w = feeInBase();
    const missionId = await bought(w);
    await w.trading.armStop(missionId, "1950.005", { kind: "composer" } as never, { qty: "held" });
    expect(stopSent(w).map((t: { trigger_price: string }) => t.trigger_price)).toEqual(["1950.01"]);
  });

  test("an explicit stop qty over what is held is still refused, naming what is left", async () => {
    const w = feeInBase();
    const missionId = await bought(w);
    const thrown = await w.trading.armStop(missionId, "1950.00", { kind: "composer" } as never, { qty: 5000000n }).then(() => null, (e) => e);
    expect(thrown).toBeInstanceOf(Refused);
    expect(String(thrown.message)).toBe("only 4995000 is left to lock on this coin");
    expect(stopSent(w)).toEqual([]);
  });

  test('a "held" stop over a resting stop is a move: it keeps "held", and rests for closable plus what the old stop locked', async () => {
    // proves: laws/door.29, laws/door.27
    const w = feeInBase();
    const missionId = await bought(w);
    await w.trading.armStop(missionId, "1950.00", { kind: "composer" } as never, { qty: 2000000n });
    const first = actionsOf(w.db, missionId).find((a) => a.state === "resting")!;
    expect((first.trade as { spot: { qty: { amount: string } } }).spot.qty.amount).toBe("2000000");
    await w.trading.armStop(missionId, "1960.00", { kind: "composer" } as never, { qty: "held" });
    // The cancel goes first (door rule 27); the new stop is sent once it is done, sized then: 2995000 closable + the
    // 2000000 the old stop locked, floored onto the 0.0001 lot step.
    expect(actionsOf(w.db, missionId).some((a) => a.kind === "cancel" && a.target_id === first.id)).toBe(true);
    const moved = actionsOf(w.db, missionId).filter((a) => a.kind === "trade" && a.id !== first.id && (a.trade as { spot: { type: string } } | null)?.spot.type === "stop_loss");
    expect(moved.map((a) => [(a.trade as { spot: { qty: { amount: string }; trigger_price: string } }).spot.qty.amount, (a.trade as { spot: { trigger_price: string } }).spot.trigger_price])).toEqual([["4990000", "1960.00"]]);
  });

  test("a move over a partly filled stop credits only its unfilled rest, so a move too big is refused before the cancel", async () => {
    // proves: laws/door.27
    const w = feeInBase();
    const missionId = w.newMission();
    await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
    await w.trading.armStop(missionId, "1950.00", { kind: "composer" } as never, { qty: 4000000n });
    const first = actionsOf(w.db, missionId).find((a) => a.state === "resting")!;
    // The venue reports 0.02 of the stop sold, and the rest still resting.
    w.trading.reported(w.orb.id, reportFrom(first.id, { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 201, clientOrderId: first.id, executedQty: "0.02000000", status: "PARTIALLY_FILLED", side: "SELL", updateTime: Date.now() }, [{ qty: "0.02000000", quoteQty: "39.00000000", price: "1950.00000000", commission: "0.00000000", commissionAsset: "USDT" }], { amount: "4000000", asset: "binance:ETH", decimals: 8 }));
    expect(getAction(w.db, first.id)!.state).toBe("resting");
    // 0.02 of the 0.04 stop sold: 2995000 held, 2000000 of it still locked by the stop. A move can lock 2995000 at most.
    const thrown = await w.trading.armStop(missionId, "1960.00", { kind: "composer" } as never, { qty: 4000000n }).then(() => null, (e) => e);
    expect(thrown).toBeInstanceOf(Refused);
    expect(actionsOf(w.db, missionId).some((a) => a.kind === "cancel" && a.target_id === first.id)).toBe(false);
  });

  for (const exit of [{ type: "limit", price: "2100.00" }, { type: "take_profit", trigger_price: "2100.00" }] as const) {
    test(`a "held" ${exit.type} sell rests for what is held, floored onto the lot step, its price as written`, async () => {
      // proves: laws/door.29
      const w = feeInBase();
      const missionId = await bought(w);
      await w.trading.close(missionId, undefined, { kind: "composer" } as never, { exit, held: true });
      const sent = w.calls.filter((c) => c.tool === "trade" && c.input.spot.type === exit.type).map((c) => c.input.spot);
      expect(sent.map((s) => [s.qty.amount, s.price ?? s.trigger_price])).toEqual([["4990000", "2100.00"]]);
    });
  }

  for (const exit of [
    { type: "take_profit_limit", trigger_price: "2100.00", price: "2099.00" },
    { type: "oco", stop_loss: { trigger_price: "1950.00" }, take_profit: { trigger_price: "2100.00" } },
  ] as const) {
    test(`a "held" ${exit.type} sell rests for what is held, floored onto the lot step`, async () => {
      // proves: laws/door.29
      const w = feeInBase();
      const missionId = await bought(w);
      await w.trading.close(missionId, undefined, { kind: "composer" } as never, { exit: exit as never, held: true });
      const sent = w.calls.filter((c) => c.tool === "trade" && c.input.spot.type === exit.type).map((c) => c.input.spot.qty.amount);
      expect(sent).toEqual(["4990000"]);
    });
  }

  test('a "held" stop_loss_limit rests for what is held, floored onto the lot step, both prices as written', async () => {
    const w = feeInBase();
    const missionId = await bought(w);
    await w.trading.armStop(missionId, "1950.00", { kind: "composer" } as never, { qty: "held", price: "1949.00" });
    const sent = w.calls.filter((c) => c.tool === "trade" && c.input.spot.type === "stop_loss_limit").map((c) => [c.input.spot.qty.amount, c.input.spot.trigger_price, c.input.spot.price]);
    expect(sent).toEqual([["4990000", "1950.00", "1949.00"]]);
  });

  test('a "held" limit sell is no more than the venue says is held: its statement caps it (door rules 13-15)', async () => {
    // proves: laws/door.29
    const w = feeInBase({ positions: true });
    const missionId = await bought(w);
    // The venue says the position holds less than the book: 0.03 ETH.
    w.sandboxes.statementOf = async () => ({ as_of: Date.now(), balances: [], positions: [{ assets: PAIR, side: "long", qty: { amount: "3000000", asset: "binance:ETH", decimals: 8 } }] });
    await w.trading.close(missionId, undefined, { kind: "composer" } as never, { exit: { type: "limit", price: "2100.00" }, held: true });
    const sent = w.calls.filter((c) => c.tool === "trade" && c.input.spot.type === "limit").map((c) => c.input.spot.qty.amount);
    expect(sent).toEqual(["3000000"]);
  });

  // Door rule 4 (host-issues-threads E2c): a sell's limit price off the tick is put up onto it, never down.
  test('a "held" limit sell with its price off the tick is sent with it put up onto the tick', async () => {
    const w = feeInBase();
    const missionId = await bought(w);
    await w.trading.close(missionId, undefined, { kind: "composer" } as never, { exit: { type: "limit", price: "2100.005" }, held: true });
    expect(w.calls.filter((c) => c.tool === "trade" && c.input.spot.type === "limit").map((c) => c.input.spot.price)).toEqual(["2100.01"]);
  });

  test('a "held" limit sell over less than one lot step is refused cleanly, not closed as dust', async () => {
    const w = feeInBase({ commission: "0.04995000" });
    const missionId = await bought(w);
    const thrown = await w.trading.close(missionId, undefined, { kind: "composer" } as never, { exit: { type: "limit", price: "2100.00" }, held: true }).then(() => null, (e) => e);
    expect(thrown).toBeInstanceOf(Refused);
    expect(getMission(w.db, missionId)!.state).toBe("live");
    expect(w.calls.filter((c) => c.tool === "trade" && c.input.spot.type === "limit")).toEqual([]);
  });

  test('a "held" limit sell names one trade: with two trades on the coin it is refused, not swept over both', async () => {
    const w = feeInBase();
    const missionId = await bought(w);
    await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
    const thrown = await w.trading.close(missionId, undefined, { kind: "composer" } as never, { exit: { type: "limit", price: "2100.00" }, held: true }).then(() => null, (e) => e);
    expect(thrown).toBeInstanceOf(Refused);
    expect(w.calls.filter((c) => c.tool === "trade" && c.input.spot.type === "limit")).toEqual([]);
  });

  test('a "held" move over a partly filled stop still places the new stop, for what is left once the old one is gone', async () => {
    // proves: laws/door.27, laws/door.29
    const w = feeInBase();
    const missionId = await bought(w);
    await w.trading.armStop(missionId, "1950.00", { kind: "composer" } as never, { qty: 4000000n });
    const first = actionsOf(w.db, missionId).find((a) => a.state === "resting")!;
    // The venue reports 0.02 of the 0.04 stop sold; 0.02995 is still held.
    w.trading.reported(w.orb.id, reportFrom(first.id, { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 201, clientOrderId: first.id, executedQty: "0.02000000", status: "PARTIALLY_FILLED", side: "SELL", updateTime: Date.now() }, [{ qty: "0.02000000", quoteQty: "39.00000000", price: "1950.00000000", commission: "0.00000000", commissionAsset: "USDT" }], { amount: "4000000", asset: "binance:ETH", decimals: 8 }));
    // Asked after its cancel, the venue says the old stop is cancelled, with its 0.02 sold.
    const ask = w.sandboxes.ask;
    w.sandboxes.ask = async (scope: unknown, tool: string, input?: any) => tool === "status" && input?.action_id === first.id
      ? reportFrom(first.id, { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 201, clientOrderId: first.id, executedQty: "0.02000000", status: "CANCELED", side: "SELL", updateTime: Date.now() }, [{ qty: "0.02000000", quoteQty: "39.00000000", price: "1950.00000000", commission: "0.00000000", commissionAsset: "USDT" }], { amount: "4000000", asset: "binance:ETH", decimals: 8 })
      : ask(scope, tool, input);
    await w.trading.armStop(missionId, "1960.00", { kind: "composer" } as never, { qty: "held" });
    const placed = stopSent(w).filter((s) => s.trigger_price === "1960.00").map((s) => s.qty.amount);
    // 2995000 held, the old stop gone: floored onto the lot step, 2990000.
    expect(placed).toEqual(["2990000"]);
  });

  test('a "held" limit sell with two trades of the coin, one sold out, goes to the other, and no refusal is journaled', async () => {
    const w = feeInBase();
    const missionId = await bought(w);
    await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
    // The first trade is sold out, first in, first out: 0.05 of it.
    await w.trading.close(missionId, "5000000", { kind: "composer" } as never, {});
    w.calls.length = 0;
    await w.trading.close(missionId, undefined, { kind: "composer" } as never, { exit: { type: "limit", price: "2100.00" }, held: true });
    const sent = w.calls.filter((c) => c.tool === "trade" && c.input.spot.type === "limit").map((c) => c.input.spot.qty.amount);
    expect(sent).toEqual(["4990000"]);
    expect((w.db.query("SELECT count(*) n FROM journal WHERE type = 'refused'").get() as { n: number }).n).toBe(0);
  });

  test('a "held" stop with nothing on the lot step to rest is refused cleanly', async () => {
    // A fee of all but 0.00005 ETH leaves less than one 0.0001 lot step held.
    const w = feeInBase({ commission: "0.04995000" });
    const missionId = await bought(w);
    const thrown = await w.trading.armStop(missionId, "1950.00", { kind: "composer" } as never, { qty: "held" }).then(() => null, (e) => e);
    expect(thrown).toBeInstanceOf(Refused);
    expect(String(thrown.message)).toBe("5000 is below the minimum of 0.0001 on ETH/USDT, once on its lot step of 0.0001");
    expect(stopSent(w)).toEqual([]);
    expect(actionsOf(w.db, missionId).filter((a) => a.state === "resting")).toEqual([]);
  });
});
