import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { fillLegs, post } from "../../src/trading/books";
import { append } from "../../src/trading/journal";
import { createTrading, persistActionLimits } from "../../src/trading/trading";
import { createValuation } from "../../src/trading/valuation";
import {
  DEFAULT_CHAIN_SLIPPAGE,
  DEFAULT_HSK_GAS_RESERVE,
  NATIVE_ASSET_ADDRESS,
  applyGasReserve,
  computeChainSwapLimits,
  evaluateChainAdmission,
  orbGasReserveOf,
  parseGasReserveWei,
  readActionLimits,
  resolveChainAssetAddress,
} from "../../src/trading/chain-limits";
import type { Quote } from "../../src/threads/market";
import { encodeAssertMinDeltaCall, encodeSnapshotCall } from "@agentix/wallet";

const WHSK_ADDR = "0x4200000000000000000000000000000000000006";
const USDC_ADDR = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const ORB_ADDR = "0x1111111111111111111111111111111111111111";

function quote(mid: string, as_of: number): Quote {
  return { bid: mid, ask: mid, as_of };
}

describe("12.3j door swap limits, admission needs-you, 15m close fallback & gas reserve", () => {
  test("1. admitting a chain buy computes min_out within 1% of the door price source's quote and distinguishes native HSK from WHSK", async () => {
    const now = 1_700_000_000_000;
    // Buying HSK (priced at $2.00) with 100 USDC (priced at $1.00, 6 decimals -> 18 decimals HSK)
    // Expected out = 50 HSK = 50 * 10^18. With 1% slippage -> 49.5 HSK = 49_500_000_000_000_000_000.
    const result = await evaluateChainAdmission({
      kind: "entry",
      chain: "eip155:177",
      account: ORB_ADDR,
      recipient: ORB_ADDR,
      inAsset: USDC_ADDR,
      inDecimals: 6,
      inAmount: 100_000_000n, // 100 USDC
      outAsset: "native:eip155:177",
      outDecimals: 18,
      autoApproveUsd: 500_00000000n, // $500 limit
      nowMs: now,
      getLiveQuote: async (asset) => {
        if (asset === USDC_ADDR) return { quote: quote("1.00", now), source: "door-oracle" };
        if (asset === "native:eip155:177") return { quote: quote("2.00", now), source: "door-oracle" };
        return null;
      },
      getLastKnownQuote: () => null,
    });

    expect(result.allowed).toBe(true);
    expect(result.blocked).toBe(false);
    expect(result.needsYou).toBe(false);
    expect(result.slippage).toBe(DEFAULT_CHAIN_SLIPPAGE);
    expect(result.limits).not.toBeNull();
    expect(result.limits!.chain).toBe("eip155:177");
    expect(result.limits!.in_asset).toBe(USDC_ADDR);
    expect(result.limits!.out_asset).toBe(NATIVE_ASSET_ADDRESS);
    expect(result.limits!.max_in).toBe("100000000");
    // Exact 1% below 50 HSK = 49.5 HSK
    expect(result.limits!.min_out).toBe("49500000000000000000");
    expect(result.limits!.expiry).toBeGreaterThan(Math.floor(now / 1000));

    // WHSK keeps its ERC-20 address, never collapsed to address(0)
    expect(resolveChainAssetAddress(`erc20:eip155:177:${WHSK_ADDR}`)).toBe(WHSK_ADDR);
    expect(resolveChainAssetAddress("native:eip155:177")).toBe(NATIVE_ASSET_ADDRESS);
    // The thread's own name for HSK reaches the wallet as address(0), which AgentixCheck's calls take;
    // the literal name would make the pipeline throw before anything is signed.
    expect(() => encodeSnapshotCall(result.limits!.out_asset as `0x${string}`)).not.toThrow();
    expect(() => encodeAssertMinDeltaCall(result.limits!.out_asset as `0x${string}`, BigInt(result.limits!.min_out))).not.toThrow();
    expect(resolveChainAssetAddress("native:eip155:133")).toBe(NATIVE_ASSET_ADDRESS);

    // Persisting limits onto an actions table works cleanly
    const db = new Database(":memory:");
    db.run("CREATE TABLE actions (id TEXT PRIMARY KEY, limits TEXT)");
    db.run("INSERT INTO actions (id) VALUES ('act-1')");
    persistActionLimits(db, "act-1", result.limits!);
    const row = db.query("SELECT limits FROM actions WHERE id = 'act-1'").get() as { limits: string };
    expect(JSON.parse(row.limits).min_out).toBe("49500000000000000000");
  });

  test("2. a buy of a token with no price (or over auto_approve_usd) waits for you before sent", async () => {
    const now = 1_700_000_000_000;
    // Unpriced token
    const unpriced = await evaluateChainAdmission({
      kind: "entry",
      chain: "eip155:177",
      account: ORB_ADDR,
      recipient: ORB_ADDR,
      inAsset: USDC_ADDR,
      inDecimals: 6,
      inAmount: 50_000_000n,
      outAsset: "erc20:eip155:177:0x2222222222222222222222222222222222222222",
      outDecimals: 18,
      autoApproveUsd: 1000_00000000n,
      nowMs: now,
      getLiveQuote: async (asset) => (asset === USDC_ADDR ? { quote: quote("1.00", now), source: "door-oracle" } : null),
      getLastKnownQuote: () => null,
    });

    expect(unpriced.allowed).toBe(true);
    expect(unpriced.needsYou).toBe(true);
    if (unpriced.allowed) {
      expect(unpriced.reason).toBe("unpriced_token");
      expect(unpriced.unpricedAssets).toContain("erc20:eip155:177:0x2222222222222222222222222222222222222222");
    }

    // Priced token but USD size > auto_approve_usd
    const oversize = await evaluateChainAdmission({
      kind: "entry",
      chain: "eip155:177",
      account: ORB_ADDR,
      recipient: ORB_ADDR,
      inAsset: USDC_ADDR,
      inDecimals: 6,
      inAmount: 500_000_000n, // $500
      outAsset: "native:eip155:177",
      outDecimals: 18,
      autoApproveUsd: 100_00000000n, // $100 limit
      nowMs: now,
      getLiveQuote: async (asset) => ({ quote: quote(asset === USDC_ADDR ? "1.00" : "2.00", now), source: "door-oracle" }),
      getLastKnownQuote: () => null,
    });

    expect(oversize.allowed).toBe(true);
    expect(oversize.needsYou).toBe(true);
    if (oversize.allowed) {
      expect(oversize.reason).toBe("over_auto_approve_limit");
      expect(oversize.limits).not.toBeNull();
    }
  });

  test("3. a close of a token whose price stopped 5 minutes ago proceeds at double the slippage (2%)", async () => {
    let clock = 1_700_000_000_000;
    const valuation = createValuation({
      db: () => null,
      sandboxes: { ask: async () => { throw new Error("offline"); } },
      now: () => clock,
    });

    // Door saw a valid price for HSK at t = 0
    valuation.recordLastPrice("native:eip155:177", quote("2.00", clock), "door-oracle", { orbId: 7, seenAt: clock });

    // Advance 5 minutes (within 15-minute fallback window)
    clock += 5 * 60_000;

    // Closing 10 HSK -> USDC (even with a tiny auto_approve_usd of $1, closes NEVER wait for size!)
    const closeResult = await evaluateChainAdmission({
      kind: "close",
      chain: "eip155:177",
      account: ORB_ADDR,
      recipient: ORB_ADDR,
      inAsset: "native:eip155:177",
      inDecimals: 18,
      inAmount: 10n * 10n ** 18n, // 10 HSK = $20
      outAsset: USDC_ADDR,
      outDecimals: 6,
      autoApproveUsd: 1_00000000n, // $1 — must be ignored for closes!
      nowMs: clock,
      getLiveQuote: async (asset) => {
        if (asset === USDC_ADDR) return { quote: quote("1.00", clock), source: "door-oracle" };
        return null; // HSK price stopped 5 minutes ago
      },
      getLastKnownQuote: (asset, maxAgeMs, nowMs) => valuation.lastKnownPriceOf(asset, { orbId: 7, maxAgeMs, now: nowMs }),
    });

    expect(closeResult.allowed).toBe(true);
    expect(closeResult.blocked).toBe(false);
    expect(closeResult.needsYou).toBe(false);
    expect(closeResult.usedFallback).toBe(true);
    expect(closeResult.slippage).toBe(0.02); // double the 1% slippage
    // Expected out = 20 USDC = 20_000_000; at 2% slippage -> 19.6 USDC = 19_600_000
    expect(closeResult.limits!.min_out).toBe("19600000");
  });

  test("4. a close with no price (or stale > 15m) is blocked, sets retryFlatten, and raises an issue naming the coin", async () => {
    let clock = 1_700_000_000_000;
    const valuation = createValuation({
      db: () => null,
      sandboxes: { ask: async () => { throw new Error("offline"); } },
      now: () => clock,
    });

    const MYSTERY = "erc20:eip155:177:0x3333333333333333333333333333333333333333";
    valuation.recordLastPrice(MYSTERY, quote("1.50", clock), "door-oracle", { orbId: 7, seenAt: clock });

    // Advance 16 minutes (past the 15-minute fallback window)
    clock += 16 * 60_000;

    const blocked = await evaluateChainAdmission({
      kind: "close",
      chain: "eip155:177",
      account: ORB_ADDR,
      recipient: ORB_ADDR,
      inAsset: MYSTERY,
      inDecimals: 18,
      inAmount: 5n * 10n ** 18n,
      outAsset: USDC_ADDR,
      outDecimals: 6,
      nowMs: clock,
      getLiveQuote: async (asset) => (asset === USDC_ADDR ? { quote: quote("1.00", clock), source: "door-oracle" } : null),
      getLastKnownQuote: (asset, maxAgeMs, nowMs) => valuation.lastKnownPriceOf(asset, { orbId: 7, maxAgeMs, now: nowMs }),
    });

    expect(blocked.allowed).toBe(false);
    expect(blocked.blocked).toBe(true);
    expect(blocked.retryFlatten).toBe(true);
    if (blocked.blocked) {
      expect(blocked.unpricedAssets).toEqual([MYSTERY]);
      expect(blocked.issueReason).toContain(MYSTERY);
    }
  });

  test("5. a held sell of native HSK leaves the 1 HSK gas reserve untouched", () => {
    // 5 HSK held, 1 HSK gas reserve -> 4 HSK sellable
    const fiveHsk = 5n * 10n ** 18n;
    expect(applyGasReserve(fiveHsk, DEFAULT_HSK_GAS_RESERVE)).toBe(4n * 10n ** 18n);

    // 0.5 HSK held, 1 HSK gas reserve -> 0n (never negative)
    expect(applyGasReserve(5n * 10n ** 17n, DEFAULT_HSK_GAS_RESERVE)).toBe(0n);

    // Reads orb gas_reserve from orb_addresses + address_networks safely
    const db = new Database(":memory:");
    expect(orbGasReserveOf(db, 42)).toBe(0n); // table missing -> safe 0n

    db.run(
      "CREATE TABLE orb_addresses (id TEXT PRIMARY KEY, orb_id INTEGER, chain_type TEXT, address TEXT, released_at INTEGER)",
    );
    db.run(
      "CREATE TABLE address_networks (address_id TEXT, network TEXT, gas_reserve TEXT, added_by TEXT, added_at INTEGER)",
    );
    db.run(
      "INSERT INTO orb_addresses (id, orb_id, chain_type, address, released_at) VALUES ('oa-42', 42, 'eip155', ?, NULL)",
      [ORB_ADDR],
    );
    db.run(
      "INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at) VALUES ('oa-42', 'eip155:177', ?, 'agentix', 0)",
      [DEFAULT_HSK_GAS_RESERVE.toString()],
    );
    expect(orbGasReserveOf(db, 42)).toBe(DEFAULT_HSK_GAS_RESERVE);
    expect(applyGasReserve(fiveHsk, orbGasReserveOf(db, 42))).toBe(4n * 10n ** 18n);

    // computeChainSwapLimits sanity check with explicit slippage
    const limits = computeChainSwapLimits({
      chain: "eip155:177",
      account: ORB_ADDR,
      recipient: ORB_ADDR,
      inAsset: "native:eip155:177",
      inDecimals: 18,
      inAmount: 4n * 10n ** 18n,
      inQuote: quote("2.00", 1_700_000_000_000),
      outAsset: USDC_ADDR,
      outDecimals: 6,
      outQuote: quote("1.00", 1_700_000_000_000),
      slippage: 0.01,
      nowMs: 1_700_000_000_000,
    });
    expect(limits.in_asset).toBe(NATIVE_ASSET_ADDRESS);
    expect(limits.max_in).toBe((4n * 10n ** 18n).toString());
    expect(limits.min_out).toBe("7920000"); // 4 * $2 * 0.99 = $7.92
  });

  test("6. HSK (18) -> USDT (6) entry and USDT (6) -> HSK (18) close compute min_out in the out coin's decimals and pass limits to the thread", async () => {
    const USDT_ADDR = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
    const USDT_ASSET = `erc20:eip155:177:${USDT_ADDR}`;
    const db = new Database(":memory:");
    migrate(db);
    const now = Date.now();

    const manifest = readFileSync(join(import.meta.dir, "../../../threads/hsk-chain/agx.json"), "utf8");
    db.run(
      "INSERT INTO sectors (id, user_id, command_id, name, mode, policy, state, created_at) VALUES (1, 1, 'c-s1', 'chain', 'live', ?, 'active', ?)",
      [JSON.stringify({ auto_approve_usd: "100000000000" }), now],
    );
    db.run(
      "INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'hsk-mainnet', 'hsk-orb', 'connected', ?)",
      [now],
    );
    db.run(
      "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel-hsk', 'hsk-chain', '1.0.0', ?, 'installed', ?)",
      [manifest, now],
    );
    db.run(
      "INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'hsk-chain', 'rel-hsk', 'attached', ?)",
      [now],
    );
    db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
    db.run(
      "INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at) VALUES ('pc-1', 1, 'Main', 'local', '{}', ?)",
      [now],
    );
    db.run(
      "INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at) VALUES ('oa-1', 1, 1, 'eip155', 'pc-1', 'ref-1', ?, 'eoa', ?)",
      [ORB_ADDR, now],
    );
    db.run(
      "INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at) VALUES ('oa-1', 'eip155:177', '0', 'agentix', ?)",
      [now],
    );
    db.run(
      "INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'c-m1', 'h-m1', ?)",
      [now],
    );

    const calls: Array<{ kind: string; input: Record<string, unknown> }> = [];
    const instrument = {
      assets: [USDT_ASSET, "native:eip155:177"],
      display: "USDT/HSK",
      kind: "spot",
      base: USDT_ASSET,
      quote: "native:eip155:177",
      quote_decimals: 18,
      settle: "native:eip155:177",
      price_asset: "native:eip155:177",
      qty_asset: USDT_ASSET,
      qty_decimals: 6,
      contract_size: "1",
      contract_asset: USDT_ASSET,
      lot_step: "1",
      min_qty: "1",
      tick_size: "1",
    };

    const sandboxes: any = {
      gateOf: () => null,
      instrument: async () => instrument,
      ask: async () => ({ bid: "0.5", ask: "0.5", as_of: now }),
      statementOf: async () => null,
      call: async (_scope: any, kind: string, input: Record<string, unknown>) => {
        calls.push({ kind, input });
        const spot = input.spot as { side: string } | undefined;
        if (spot?.side === "buy") {
          return {
            action_id: input.action_id,
            state: "filled",
            filled: { amount: "20000000", asset: USDT_ASSET, decimals: 6 },
            price: "0.5",
            side: "buy",
            at: now,
          };
        }
        return {
          action_id: input.action_id,
          state: "filled",
          filled: { amount: "20000000", asset: USDT_ASSET, decimals: 6 },
          price: "0.5",
          side: "sell",
          at: now,
        };
      },
    };

    const valuation: any = {
      quoteOf: async (asset: string) => {
        if (asset === "native:eip155:177") return { quote: quote("2.00", now), source: "door-oracle" };
        if (asset === USDT_ASSET) return { quote: quote("1.00", now), source: "door-oracle" };
        return null;
      },
      lastKnownPriceOf: () => null,
    };

    const trading = createTrading({
      db: () => db,
      sandboxes,
      log: () => {},
      drainMs: 0,
      valuation,
      evaluate: (async () => ({ outcome: "quiet" })) as any,
      dataDir: "/tmp",
    });

    // 1) Entry: spend 10 HSK (18 decimals, $2.00 each = $20) to buy USDT (6 decimals, $1.00 each).
    // Expected out = 20 USDT = 20_000_000; 1% slippage => min_out = 19_800_000.
    const entryActions = await trading.enter(
      1,
      1,
      {
        spot: {
          assets: [USDT_ASSET, "native:eip155:177"],
          side: "buy",
          type: "market",
          quote_qty: { amount: (10n * 10n ** 18n).toString(), asset: "native:eip155:177", decimals: 18 },
        },
      },
      { kind: "user" },
    );

    const entryAction = entryActions[0]!;
    const entryCall = calls[0];
    expect(entryCall).toBeDefined();
    expect(entryCall!.kind).toBe("trade");
    const entryLimits = entryCall!.input.limits as Record<string, unknown> | undefined;
    expect(entryLimits).toBeDefined();
    expect(entryLimits!.chain).toBe("eip155:177");
    expect(entryLimits!.in_asset).toBe(NATIVE_ASSET_ADDRESS);
    expect(entryLimits!.max_in).toBe((10n * 10n ** 18n).toString());
    expect(entryLimits!.out_asset).toBe(USDT_ADDR);
    expect(entryLimits!.min_out).toBe("19800000"); // 19.8 USDT in 6 decimals (NOT off by 10^12!)
    expect(readActionLimits(db, entryAction.id)?.min_out).toBe("19800000");

    // 2) Close: sell 20 USDT (6 decimals, $1.00 each = $20) to receive HSK (18 decimals, $2.00 each).
    // Expected out = 10 HSK = 10_000_000_000_000_000_000; 1% slippage => min_out = 9_900_000_000_000_000_000.
    await trading.close(1, undefined, { kind: "user" });

    const closeCall = calls[1];
    expect(closeCall).toBeDefined();
    expect(closeCall!.kind).toBe("trade");
    const closeLimits = closeCall!.input.limits as Record<string, unknown> | undefined;
    expect(closeLimits).toBeDefined();
    expect(closeLimits!.in_asset).toBe(USDT_ADDR);
    expect(closeLimits!.max_in).toBe("20000000");
    expect(closeLimits!.out_asset).toBe(NATIVE_ASSET_ADDRESS);
    expect(closeLimits!.min_out).toBe("9900000000000000000"); // 9.9 HSK in 18 decimals
    expect(readActionLimits(db, String(closeCall!.input.action_id))?.min_out).toBe("9900000000000000000");
  });

  test("7. close whose instrumentOf throws uses decimals from books, or fails before sent if unknown", async () => {
    const USDT_ADDR = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
    const USDT_ASSET = `erc20:eip155:177:${USDT_ADDR}`;
    const manifest = readFileSync(join(import.meta.dir, "../../../threads/hsk-chain/agx.json"), "utf8");

    const setup = (seedQuotePosting: boolean) => {
      const db = new Database(":memory:");
      migrate(db);
      const now = Date.now();
      db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, policy, state, created_at) VALUES (1, 1, 'c-s1', 'chain', 'live', ?, 'active', ?)", [JSON.stringify({ auto_approve_usd: "100000000000" }), now]);
      db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'hsk-mainnet', 'hsk-orb', 'connected', ?)", [now]);
      db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel-hsk', 'hsk-chain', '1.0.0', ?, 'installed', ?)", [manifest, now]);
      db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, (SELECT sector_id FROM orbs WHERE id = 1), 'hsk-chain', 'rel-hsk', 'attached', ?)", [now]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
      db.run("INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at) VALUES ('pc-1', 1, 'Main', 'local', '{}', ?)", [now]);
      db.run("INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at) VALUES ('oa-1', 1, 1, 'eip155', 'pc-1', 'ref-1', ?, 'eoa', ?)", [ORB_ADDR, now]);
      db.run("INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at) VALUES ('oa-1', 'eip155:177', '0', 'agentix', ?)", [now]);
      db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'c-m1', 'h-m1', ?)", [now]);

      // Seed an already-filled entry of 20 USDT (6 decimals)
      const qty = { amount: "20000000", asset: USDT_ASSET, decimals: 6 };
      const assets = [USDT_ASSET, "native:eip155:177"] as const;
      const tradeJson = { spot: { assets, side: "buy", type: "market", qty } };
      db.run(
        "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_e1', 1, 1, 1, 1, 'trade', ?, 'act_e1', 'done', 'user', ?)",
        [JSON.stringify(tradeJson), now],
      );
      const seq = append(db, {
        sector_id: 1,
        mission_id: 1,
        type: "fill",
        by: { kind: "door" },
        cause: "act_e1",
        content: { action_id: "act_e1", mission_id: 1, assets, trade: tradeJson, qty, price: "0.5", simulated: false },
      });
      post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:act_e1:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty }) });
      if (seedQuotePosting) {
        db.run(
          "INSERT INTO postings (sector_id, orb_id, seq, entry, account, asset, decimals, amount) VALUES (1, 1, ?, 'fill:act_e1:quote', 'asset:native:eip155:177', 'native:eip155:177', 18, '-10000000000000000000')",
          [seq],
        );
      }

      const calls: Array<{ kind: string; input: Record<string, unknown> }> = [];
      let instrumentCalls = 0;
      const instrument = {
        assets: [USDT_ASSET, "native:eip155:177"],
        display: "USDT/HSK",
        kind: "spot",
        base: USDT_ASSET,
        quote: "native:eip155:177",
        quote_decimals: 18,
        settle: "native:eip155:177",
        price_asset: "native:eip155:177",
        qty_asset: USDT_ASSET,
        qty_decimals: 6,
        contract_size: "1",
        contract_asset: USDT_ASSET,
        lot_step: "1",
        min_qty: "1",
        tick_size: "1",
      };
      const sandboxes: any = {
        gateOf: () => null,
        instrument: async () => {
          instrumentCalls++;
          // First call is closeFit; subsequent call inside send() throws!
          if (instrumentCalls >= 2) throw new Error("instrument endpoint down");
          return instrument;
        },
        ask: async () => ({ bid: "0.5", ask: "0.5", as_of: now }),
        statementOf: async () => null,
        call: async (_scope: any, kind: string, input: Record<string, unknown>) => {
          calls.push({ kind, input });
          return { action_id: input.action_id, state: "filled", filled: qty, price: "0.5", side: "sell", at: now };
        },
      };
      const valuation: any = {
        quoteOf: async (asset: string) => {
          if (asset === "native:eip155:177") return { quote: quote("2.00", now), source: "door-oracle" };
          if (asset === USDT_ASSET) return { quote: quote("1.00", now), source: "door-oracle" };
          return null;
        },
        lastKnownPriceOf: () => null,
      };
      const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
      return { db, trading, calls };
    };

    // Case A: native:eip155:177 (18) is in the books -> close succeeds with 18-decimal min_out
    const a = setup(true);
    await a.trading.close(1, undefined, { kind: "user" });
    expect(a.calls.length).toBe(1);
    expect((a.calls[0]!.input.limits as any).min_out).toBe("9900000000000000000");

    // Case B: native:eip155:177 is NOT in the books -> close fails before `sent` with clear reason
    const b = setup(false);
    await b.trading.close(1, undefined, { kind: "user" });
    expect(b.calls.length).toBe(0);
    const failedClose = b.db.query("SELECT state, reason FROM actions WHERE id != 'act_e1'").get() as { state: string; reason: string };
    expect(failedClose.state).toBe("failed");
    expect(failedClose.reason).toContain("unknown_decimals:native:eip155:177");
  });

  test("8. needs-you raises an issue, survives boot recovery, and can be approved or declined", async () => {
    const USDT_ADDR = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
    const USDT_ASSET = `erc20:eip155:177:${USDT_ADDR}`;
    const db = new Database(":memory:");
    migrate(db);
    const now = Date.now();
    const manifest = readFileSync(join(import.meta.dir, "../../../threads/hsk-chain/agx.json"), "utf8");

    // auto_approve_usd = $100 (100 * 10^8)
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, policy, state, created_at) VALUES (1, 1, 'c-s1', 'chain', 'live', ?, 'active', ?)", [JSON.stringify({ auto_approve_usd: "10000000000" }), now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'hsk-mainnet', 'hsk-orb', 'connected', ?)", [now]);
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel-hsk', 'hsk-chain', '1.0.0', ?, 'installed', ?)", [manifest, now]);
    db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, (SELECT sector_id FROM orbs WHERE id = 1), 'hsk-chain', 'rel-hsk', 'attached', ?)", [now]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
    db.run("INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at) VALUES ('pc-1', 1, 'Main', 'local', '{}', ?)", [now]);
    db.run("INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at) VALUES ('oa-1', 1, 1, 'eip155', 'pc-1', 'ref-1', ?, 'eoa', ?)", [ORB_ADDR, now]);
    db.run("INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at) VALUES ('oa-1', 'eip155:177', '0', 'agentix', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'c-m1', 'h-m1', ?)", [now]);

    const calls: Array<{ kind: string; input: Record<string, unknown> }> = [];
    const instrument = {
      assets: [USDT_ASSET, "native:eip155:177"],
      display: "USDT/HSK",
      kind: "spot",
      base: USDT_ASSET,
      quote: "native:eip155:177",
      quote_decimals: 18,
      settle: "native:eip155:177",
      price_asset: "native:eip155:177",
      qty_asset: USDT_ASSET,
      qty_decimals: 6,
      contract_size: "1",
      contract_asset: USDT_ASSET,
      lot_step: "1",
      min_qty: "1",
      tick_size: "1",
    };
    const sandboxes: any = {
      gateOf: () => null,
      instrument: async () => instrument,
      ask: async () => ({ bid: "0.5", ask: "0.5", as_of: now }),
      statementOf: async () => null,
      call: async (_scope: any, kind: string, input: Record<string, unknown>) => {
        calls.push({ kind, input });
        return { action_id: input.action_id, state: "filled", filled: { amount: "500000000", asset: USDT_ASSET, decimals: 6 }, price: "0.5", side: "buy", at: now };
      },
    };
    const valuation: any = {
      quoteOf: async (asset: string) => {
        if (asset === "native:eip155:177") return { quote: quote("2.00", now), source: "door-oracle" };
        if (asset === USDT_ASSET) return { quote: quote("1.00", now), source: "door-oracle" };
        return null;
      },
      lastKnownPriceOf: () => null,
    };
    const trading = createTrading({ db: () => db, sandboxes, log: () => {}, drainMs: 0, valuation, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });

    // Spend 250 HSK ($500 > $100 auto_approve_usd) -> needs you!
    const [a1] = await trading.enter(1, 1, {
      spot: { assets: [USDT_ASSET, "native:eip155:177"], side: "buy", type: "market", quote_qty: { amount: (250n * 10n ** 18n).toString(), asset: "native:eip155:177", decimals: 18 } },
    }, { kind: "user" });

    expect(calls.length).toBe(0);
    const row1 = db.query("SELECT state, reason FROM actions WHERE id = ?").get(a1!.id) as { state: string; reason: string };
    expect(row1.state).toBe("requested");
    expect(row1.reason).toBe("needs_you:over_auto_approve_limit");

    const issue1 = db.query("SELECT kind, state, summary FROM issues WHERE key = ?").get(`needs_you:${a1!.id}`) as { kind: string; state: string; summary: string };
    expect(issue1.kind).toBe("needs_you");
    expect(issue1.state).toBe("open");
    expect(issue1.summary).toContain(a1!.id);
    expect(issue1.summary).toContain("over_auto_approve_limit");
    expect(issue1.summary).toContain("$500.00");

    // Insert a stray non-needs-you `requested` action to verify boot recovery still fails it (door rule 19)
    db.run(
      "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_stray', 1, 1, 1, 1, 'trade', ?, 'act_stray', 'requested', 'user', ?)",
      [JSON.stringify({ spot: { assets: [USDT_ASSET, "native:eip155:177"], side: "buy", type: "market", qty: { amount: "1", asset: USDT_ASSET, decimals: 6 } } }), now],
    );

    await trading.recover();
    expect((db.query("SELECT state FROM actions WHERE id = ?").get(a1!.id) as { state: string }).state).toBe("requested");
    expect((db.query("SELECT state FROM actions WHERE id = 'act_stray'").get() as { state: string }).state).toBe("failed");

    // Approve a1 -> sends to thread with limits and resolves issue
    await trading.approveAction(a1!.id);
    expect(calls.length).toBe(1);
    expect((calls[0]!.input.limits as any).min_out).toBe("495000000");
    expect((db.query("SELECT state FROM issues WHERE key = ?").get(`needs_you:${a1!.id}`) as { state: string }).state).toBe("resolved");

    // Second oversize action -> decline it with a reason
    const [a2] = await trading.enter(1, 1, {
      spot: { assets: [USDT_ASSET, "native:eip155:177"], side: "buy", type: "market", quote_qty: { amount: (250n * 10n ** 18n).toString(), asset: "native:eip155:177", decimals: 18 } },
    }, { kind: "user" });
    const declined = trading.declineAction(a2!.id, "too large today");
    expect(declined.state).toBe("failed");
    expect(declined.reason).toBe("declined: too large today");
    expect((db.query("SELECT state FROM issues WHERE key = ?").get(`needs_you:${a2!.id}`) as { state: string }).state).toBe("resolved");
  });

  test("9. base-qty buy sizing, unset auto_approve_usd refusal, human gas_reserve parsing, and CAIP-2 chain resolution", async () => {
    const now = 1_700_000_000_000;
    // 9a. Base-quantity buy: want 10 HSK (18 dec, $2.00) paying USDC (6 dec, $1.00) at 1% slippage
    // Expected in = 20 USDC = 20_000_000; +1% slippage -> max_in = 20_200_000; min_out = 10e18 (NOT 10e18 USDC!)
    const baseQty = await evaluateChainAdmission({
      kind: "entry",
      sizing: "base_qty",
      chain: "eip155:177",
      account: ORB_ADDR,
      recipient: ORB_ADDR,
      inAsset: USDC_ADDR,
      inDecimals: 6,
      inAmount: 0n,
      outAsset: "native:eip155:177",
      outDecimals: 18,
      outAmount: 10n * 10n ** 18n,
      autoApproveUsd: 100_00000000n,
      nowMs: now,
      getLiveQuote: async (asset) => ({
        quote: quote(asset === USDC_ADDR ? "1.00" : "2.00", now),
        source: "door-oracle",
      }),
      getLastKnownQuote: () => null,
    });
    expect(baseQty.allowed).toBe(true);
    expect(baseQty.needsYou).toBe(false);
    expect(baseQty.limits!.max_in).toBe("20200000");
    expect(baseQty.limits!.min_out).toBe((10n * 10n ** 18n).toString());
    expect(baseQty.usdSize).toBe(20_00000000n); // $20 in 8-decimal USD

    // 9b. Unset auto_approve_usd (null or undefined) ALWAYS requires human approval for entries (policy.schema.json:118)
    const unsetLimit = await evaluateChainAdmission({
      kind: "entry",
      chain: "eip155:177",
      account: ORB_ADDR,
      recipient: ORB_ADDR,
      inAsset: USDC_ADDR,
      inDecimals: 6,
      inAmount: 1_000_000n, // $1
      outAsset: "native:eip155:177",
      outDecimals: 18,
      autoApproveUsd: null,
      nowMs: now,
      getLiveQuote: async (asset) => ({
        quote: quote(asset === USDC_ADDR ? "1.00" : "2.00", now),
        source: "door-oracle",
      }),
      getLastKnownQuote: () => null,
    });
    expect(unsetLimit.allowed).toBe(true);
    expect(unsetLimit.needsYou).toBe(true);
    if (unsetLimit.allowed) {
      expect(unsetLimit.reason).toBe("no_auto_approve_limit");
    }

    // 9c. parseGasReserveWei handles human strings ("1", "0.5", "0.05 HSK") AND wei strings cleanly
    expect(parseGasReserveWei("1")).toBe(10n ** 18n);
    expect(parseGasReserveWei("0.5")).toBe(5n * 10n ** 17n);
    expect(parseGasReserveWei("0.05 HSK")).toBe(5n * 10n ** 16n);
    expect(parseGasReserveWei("1000000000000000000")).toBe(10n ** 18n);
    expect(parseGasReserveWei("0")).toBe(0n);

    // 9d. trading.enter base-qty buy resolves CAIP-2 "eip155:177" (even when orb_addresses.chain_type = "eip155")
    // and computes quote max_in in 6 decimals instead of reusing base 18-dec qty!
    const nowLive = Date.now();
    const USDT_ADDR = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
    const USDT_ASSET = `erc20:eip155:177:${USDT_ADDR}`;
    const db = new Database(":memory:");
    migrate(db);
    const manifest = readFileSync(join(import.meta.dir, "../../../threads/hsk-chain/agx.json"), "utf8");
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, policy, state, created_at) VALUES (1, 1, 'c-s9', 'chain', 'live', ?, 'active', ?)", [JSON.stringify({ auto_approve_usd: "100000000000" }), nowLive]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o9', 'hsk-mainnet', 'hsk-orb', 'connected', ?)", [nowLive]);
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel-hsk', 'hsk-chain', '1.0.0', ?, 'installed', ?)", [manifest, nowLive]);
    db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, (SELECT sector_id FROM orbs WHERE id = 1), 'hsk-chain', 'rel-hsk', 'attached', ?)", [nowLive]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
    // chain_type is bare "eip155", gas_reserve is human "1"
    db.run("INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at) VALUES ('pc-9', 1, 'Main', 'local', '{}', ?)", [nowLive]);
    db.run("INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at) VALUES ('oa-9', 1, 1, 'eip155', 'pc-9', 'ref-9', ?, 'eip7702', ?)", [ORB_ADDR, nowLive]);
    db.run("INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at) VALUES ('oa-9', 'eip155:177', '1', 'agentix', ?)", [nowLive]);
    db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'c-m9', 'h-m9', ?)", [nowLive]);
    expect(orbGasReserveOf(db, 1)).toBe(10n ** 18n);

    const calls: Array<{ input: Record<string, unknown> }> = [];
    const inst = {
      assets: ["native:eip155:177", USDT_ASSET],
      display: "HSK/USDT",
      kind: "spot",
      base: "native:eip155:177",
      quote: USDT_ASSET,
      quote_decimals: 6,
      settle: USDT_ASSET,
      price_asset: USDT_ASSET,
      qty_asset: "native:eip155:177",
      qty_decimals: 18,
      contract_size: "1",
      contract_asset: "native:eip155:177",
      lot_step: "1",
      min_qty: "1",
      tick_size: "1",
    };
    const trading = createTrading({
      db: () => db,
      sandboxes: {
        gateOf: () => null,
        instrument: async () => inst,
        ask: async () => ({ bid: "2.00", ask: "2.00", as_of: nowLive }),
        statementOf: async () => null,
        call: async (_s: any, _k: string, input: Record<string, unknown>) => {
          calls.push({ input });
          return { action_id: input.action_id, state: "filled", filled: { amount: (10n * 10n ** 18n).toString(), asset: "native:eip155:177", decimals: 18 }, price: "2.00", side: "buy", at: nowLive };
        },
      } as any,
      log: () => {},
      drainMs: 0,
      valuation: {
        quoteOf: async (asset: string) => ({ quote: quote(asset === "native:eip155:177" ? "2.00" : "1.00", nowLive), source: "door-oracle" }),
        lastKnownPriceOf: () => null,
      } as any,
      evaluate: (async () => ({ outcome: "quiet" })) as any,
      dataDir: "/tmp",
    });

    await trading.enter(1, 1, {
      spot: {
        assets: ["native:eip155:177", USDT_ASSET],
        side: "buy",
        type: "market",
        qty: { amount: (10n * 10n ** 18n).toString(), asset: "native:eip155:177", decimals: 18 },
      },
    }, { kind: "user" });

    expect(calls.length).toBe(1);
    const lim = calls[0]!.input.limits as Record<string, unknown>;
    expect(lim.chain).toBe("eip155:177");
    expect(lim.in_asset).toBe(USDT_ADDR);
    expect(lim.max_in).toBe("20200000"); // 20.2 USDT in 6 decimals!
    expect(lim.out_asset).toBe(NATIVE_ASSET_ADDRESS);
    expect(lim.min_out).toBe((10n * 10n ** 18n).toString());
  });
});
