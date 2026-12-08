import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Bars, Report, Statement } from "@agentix/spec";
import { Manifest as HostManifest } from "../../src/threads/manifest";
// @ts-expect-error untyped JS thread module
import { SWAP_TOPIC0, aggregateSwapLogsToBars, decodeSlot0SqrtPriceX96, fetchBlockscoutSwapLogs, priceFromSqrtPriceX96 } from "../../../threads/hsk-chain/logic/market.js";
// @ts-expect-error untyped JS thread module
import { SELECTOR_APPROVE, SELECTOR_EXACT_INPUT_SINGLE, SELECTOR_EXACT_OUTPUT_SINGLE, SELECTOR_MULTICALL, SELECTOR_UNWRAP_WETH9, SWAP_ROUTER, USDT, WHSK, ZERO_ADDRESS, buildSwapCalls, decodeReceiptFill, mapCallsStatus, parseTradeLimits } from "../../../threads/hsk-chain/logic/hskswap.js";

const HSK_MANIFEST_PATH = join(import.meta.dir, "../../../threads/hsk-chain/agx.json");
const ORB_ADDR = "0x2222222222222222222222222222222222222222";

describe("12.3g threads/hsk-chain", () => {
  test("1. agx.json validates against host manifest rules including sign.contracts", () => {
    const raw = JSON.parse(readFileSync(HSK_MANIFEST_PATH, "utf8"));
    const hostManifest = HostManifest.parse(raw);
    expect(hostManifest.name).toBe("hsk-chain");
    expect(hostManifest.network?.custody).toBe("wallet");
    expect(hostManifest.permissions).toContain("wallet");
    expect(hostManifest.hosts).toContain("https://hsk.blockscout.com");
    expect(hostManifest.capabilities.sign?.chains).toEqual(["eip155:177"]);
    expect(hostManifest.capabilities.sign?.contracts).toEqual([
      "eip155:177:0x56d15cF00b5D853D6eE4CbB1463E6DAD2899fBf5",
      "eip155:177:0x1095A23A4812185344D9abd5143191D8a3A7E36f",
      "eip155:177:0xB210D2120d57b758EE163cFfb43e73728c471Cf1",
      "eip155:177:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029",
    ]);
  });

  test("2. BigInt slot0 price math matches 12.3-r6 anchor (22464171248930534624545 -> 0.08039363)", () => {
    const anchor = 22464171248930534624545n;
    const { text, value } = priceFromSqrtPriceX96(anchor);
    expect(text).toBe("0.08039363");
    expect(value).toBeCloseTo(0.08039363, 8);

    const slot0Hex = "0x" + anchor.toString(16).padStart(64, "0") + "0".repeat(64 * 6);
    expect(decodeSlot0SqrtPriceX96(slot0Hex)).toBe(anchor);
  });

  test("3. Blockscout Swap log aggregation drops empty buckets and returns newest-first OHLCV", () => {
    const logs = [
      {
        block_number: 100,
        index: 1,
        block_timestamp: "2026-11-20T10:15:00.000Z",
        topics: [SWAP_TOPIC0, null, null, null],
        decoded: {
          parameters: [
            { name: "amount0", value: "10000000000000000000" }, // 10 WHSK
            { name: "amount1", value: "-803936" }, // 0.803936 USDT
            { name: "sqrtPriceX96", value: "22464171248930534624545" },
          ],
        },
      },
      {
        block_number: 150,
        index: 2,
        block_timestamp: "2026-11-20T12:05:00.000Z", // 11:00 bucket intentionally empty
        topics: [SWAP_TOPIC0, null, null, null],
        decoded: {
          parameters: [
            { name: "amount0", value: "-5000000000000000000" }, // 5 WHSK
            { name: "amount1", value: "450000" }, // 0.45 USDT
            { name: "sqrtPriceX96", value: "23000000000000000000000" },
          ],
        },
      },
    ];

    const res = aggregateSwapLogsToBars(logs, { interval: "1h" });
    expect(res.simulated).toBe(false);
    expect(res.items).toHaveLength(2);
    expect(res.items[0]!.time).toBeGreaterThan(res.items[1]!.time);
    expect(res.items[1]!.body.close).toBe(0.08039363);
    expect(res.items[1]!.body.volume).toBe(10);
  });

  test("4. calldata builders: WHSK<->USDT atomic [approve, exactInputSingle], native HSK out multicall+unwrapWETH9, native HSK in value", () => {
    // 4a. WHSK -> USDT (ERC-20 -> ERC-20)
    const whskToUsdt = buildSwapCalls({
      inAsset: WHSK,
      outAsset: USDT,
      amountIn: 10n * 10n ** 18n,
      minOut: 750_000n,
      expiry: 1_800_000_000n,
      orbAddress: ORB_ADDR,
    });
    expect(whskToUsdt).toHaveLength(2);
    expect(whskToUsdt[0]!.to).toBe(WHSK);
    expect(whskToUsdt[0]!.data.startsWith(SELECTOR_APPROVE)).toBe(true);
    expect(whskToUsdt[1]!.to).toBe(SWAP_ROUTER);
    expect(whskToUsdt[1]!.data.startsWith(SELECTOR_EXACT_INPUT_SINGLE)).toBe(true);

    // 4b. USDT -> native HSK (H20: approve + multicall([exactInputSingle(recipient=router), unwrapWETH9(minOut, orb)]))
    const usdtToNativeHsk = buildSwapCalls({
      inAsset: USDT,
      outAsset: ZERO_ADDRESS,
      amountIn: 5_000_000n,
      minOut: 50n * 10n ** 18n,
      expiry: 1_800_000_000n,
      orbAddress: ORB_ADDR,
    });
    expect(usdtToNativeHsk).toHaveLength(2);
    expect(usdtToNativeHsk[0]!.to).toBe(USDT);
    expect(usdtToNativeHsk[0]!.data.startsWith(SELECTOR_APPROVE)).toBe(true);
    expect(usdtToNativeHsk[1]!.to).toBe(SWAP_ROUTER);
    expect(usdtToNativeHsk[1]!.data.startsWith(SELECTOR_MULTICALL)).toBe(true);
    expect(usdtToNativeHsk[1]!.data).toContain(SELECTOR_EXACT_INPUT_SINGLE.slice(2));
    expect(usdtToNativeHsk[1]!.data).toContain(SELECTOR_UNWRAP_WETH9.slice(2));

    // 4c. native HSK -> USDT (single call with value = amountIn)
    const nativeHskToUsdt = buildSwapCalls({
      inAsset: ZERO_ADDRESS,
      outAsset: USDT,
      amountIn: 2n * 10n ** 18n,
      minOut: 150_000n,
      expiry: 1_800_000_000n,
      orbAddress: ORB_ADDR,
    });
    expect(nativeHskToUsdt).toHaveLength(1);
    expect(nativeHskToUsdt[0]!.to).toBe(SWAP_ROUTER);
    expect(nativeHskToUsdt[0]!.value).toBe("0x" + (2n * 10n ** 18n).toString(16));
    expect(nativeHskToUsdt[0]!.data.startsWith(SELECTOR_EXACT_INPUT_SINGLE)).toBe(true);
  });

  test("5. worker.js refuses trades without limits (kind: rejected) and only marks 200+receipt as filled", () => {
    class MockSays extends Error {
      kind: string;
      constructor(msg: string, opts: { kind: string }) {
        super(msg);
        this.kind = opts.kind;
      }
    }

    // Missing limits -> rejected (never falls back to min_out = "0")
    let rejectedErr: unknown = null;
    try {
      parseTradeLimits(undefined, MockSays);
    } catch (e) {
      rejectedErr = e;
    }
    expect(rejectedErr).toBeDefined();
    expect((rejectedErr as { kind?: string }).kind).toBe("rejected");

    // Zero min_out -> rejected
    let zeroErr: unknown = null;
    try {
      parseTradeLimits({ max_in: "10000000", min_out: "0", expiry: 1_800_000_000 }, MockSays);
    } catch (e) {
      zeroErr = e;
    }
    expect(zeroErr).toBeDefined();
    expect((zeroErr as { kind?: string }).kind).toBe("rejected");

    // Valid limits -> parsed as BigInt
    const parsed = parseTradeLimits(
      { max_in: "10000000", min_out: "1000000000000000000", expiry: 1_800_000_000 },
      MockSays,
    );
    expect(parsed.amountIn).toBe(10_000_000n);
    expect(parsed.minOut).toBe(10n ** 18n);
    expect(parsed.expiry).toBe(1_800_000_000n);

    // wallet_getCallsStatus maps strictly to tool.trade.output.schema.json states:
    // 100 -> resting, 200 with no receipts -> resting, 200 with ok receipt -> filled, reverted/400+ -> rejected
    expect(mapCallsStatus({ status: 100, receipts: [] }).state).toBe("resting");
    expect(mapCallsStatus({ status: 200, receipts: [] }).state).toBe("resting");
    expect(mapCallsStatus({ status: 200, receipts: [{ transactionHash: "0xabc", status: "0x1" }] }).state).toBe("filled");
    expect(mapCallsStatus({ status: 200, receipts: [{ transactionHash: "0xabc", status: "0x0" }] }).state).toBe("rejected");
    expect(mapCallsStatus({ status: 500, receipts: [] }).state).toBe("rejected");
  });

  test("6. bars enforce [from, to) on candle open time and never return unfinished candles", () => {
    const t1000 = Date.parse("2026-11-20T10:00:00.000Z");
    const t1001 = Date.parse("2026-11-20T10:01:00.000Z");
    const mkLog = (iso: string, sqrtPrice: string) => ({
      block_number: 100,
      index: 1,
      block_timestamp: iso,
      topics: [SWAP_TOPIC0, null, null, null],
      decoded: {
        parameters: [
          { name: "amount0", value: "1000000000000000000" },
          { name: "amount1", value: "-80000" },
          { name: "sqrtPriceX96", value: sqrtPrice },
        ],
      },
    });
    const logs = [
      mkLog("2026-11-20T10:00:25.000Z", "22464171248930534624545"),
      mkLog("2026-11-20T10:01:10.000Z", "23000000000000000000000"),
    ];

    // Window [10:00:10, 10:01:00) MUST return [] (10:00 open < from, 10:01 open >= to)
    const midWindow = aggregateSwapLogsToBars(logs, {
      interval: "1m",
      from: t1000 + 10_000,
      to: t1001,
      now: t1001 + 120_000,
    });
    expect(midWindow.items).toHaveLength(0);

    // Unfinished candle: now = 10:01:30 -> 10:01 candle closes at 10:02:00 > now, MUST be excluded!
    const live = aggregateSwapLogsToBars(logs, {
      interval: "1m",
      from: t1000,
      to: t1001 + 60_000,
      now: t1001 + 30_000,
    });
    expect(live.items).toHaveLength(1);
    expect(live.items[0]!.time).toBe(t1000);
    expect(live.items[0]!.visible_at).toBe(t1001);
    expect(() => Bars.parse(live)).not.toThrow();
  });

  test("7. decodeReceiptFill and statement/trade shapes strictly validate against @agentix/spec", () => {
    const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const padAddr = (a: string) => "0x" + a.slice(2).toLowerCase().padStart(64, "0");
    const padUint = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
    const router = SWAP_ROUTER;

    const receipts = [
      {
        status: "0x1",
        transactionHash: "0x" + "aa".repeat(32),
        gasUsed: "0x30d40", // 200_000
        effectiveGasPrice: "0x3b9aca00", // 1 gwei
        l1Fee: "0x174876e800", // 100 gwei
        logs: [
          {
            address: USDT,
            topics: [transferTopic, padAddr(ORB_ADDR), padAddr(router)],
            data: padUint(50_000_000n), // 50 USDT out
          },
          {
            address: WHSK,
            topics: [transferTopic, padAddr(router), padAddr(ORB_ADDR)],
            data: padUint(25n * 10n ** 18n), // 25 WHSK in
          },
        ],
      },
    ];

    const decoded = decodeReceiptFill({
      receipts,
      orbAddress: ORB_ADDR,
      side: "buy",
      inTokenAddr: USDT,
      outTokenAddr: WHSK,
      inAssetId: "erc20:eip155:177:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029",
      outAssetId: "native:eip155:177",
      inDecimals: 6,
      outDecimals: 18,
      feeAssetId: "native:eip155:177",
    });
    expect(decoded.filled?.amount).toBe((25n * 10n ** 18n).toString());
    expect(decoded.filled?.decimals).toBe(18);
    expect(decoded.fee?.asset).toBe("native:eip155:177");
    // 200_000 * 1e9 + 100e9 = 200_100_000_000_000 wei
    expect(decoded.fee?.amount).toBe((200_000n * 1_000_000_000n + 100_000_000_000n).toString());

    const tradeReport = {
      action_id: "act-spec-1",
      state: "filled",
      filled: decoded.filled,
      price: decoded.price,
      fee: decoded.fee,
      moved: decoded.moved,
      side: "buy",
      assets: ["native:eip155:177", "erc20:eip155:177:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029"],
      simulated: false,
      at: Date.now(),
    };
    expect(() => Report.parse(tradeReport)).not.toThrow();

    const statementOut = {
      as_of: Date.now(),
      balances: [
        { asset: "native:eip155:177", amount: "1000000000000000000", decimals: 18 },
        { asset: "erc20:eip155:177:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029", amount: "50000000", decimals: 6 },
      ],
      positions: [],
      open_orders: [],
      lines: [],
    };
    expect(() => Statement.parse(statementOut)).not.toThrow();
  });

  test("8. a buy sized in the coin bought swaps exact-out: it gets min_out, clears residual allowance, and never spends the slippage", () => {
    const calls = buildSwapCalls({ inAsset: USDT, outAsset: WHSK, amountIn: 1_010_000n, minOut: 10n ** 18n, expiry: 2_000_000_000n, orbAddress: ORB_ADDR, exact: "out" });
    expect(calls.length).toBe(3);
    expect(calls[2]!.to).toBe(USDT);
    expect(calls[2]!.data).toBe(`0x095ea7b3${SWAP_ROUTER.slice(2).toLowerCase().padStart(64, "0")}${"0".repeat(64)}`);
    expect(calls[0]!.data.startsWith(SELECTOR_APPROVE)).toBe(true);
    const swap = calls[1]!.data;
    expect(swap.startsWith(SELECTOR_EXACT_OUTPUT_SINGLE)).toBe(true);
    const word = (i: number) => BigInt("0x" + swap.slice(10 + i * 64, 10 + (i + 1) * 64));
    expect(word(5)).toBe(10n ** 18n); // amountOut = min_out
    expect(word(6)).toBe(1_010_000n); // amountInMaximum = max_in
    // Unset, a swap spends exactly max_in as before.
    const exactIn = buildSwapCalls({ inAsset: USDT, outAsset: WHSK, amountIn: 1_000_000n, minOut: 1n, expiry: 2_000_000_000n, orbAddress: ORB_ADDR });
    expect(exactIn[1]!.data.startsWith(SELECTOR_EXACT_INPUT_SINGLE)).toBe(true);
    expect(parseTradeLimits({ max_in: "5", min_out: "1", expiry: 1, exact: "out" }).exact).toBe("out");
    expect(parseTradeLimits({ max_in: "5", min_out: "1", expiry: 1 }).exact).toBe("in");
  });

  test("9. native HSK out is booked at what the router unwrapped, never at min_out", () => {
    const pad = (h: string) => "0x" + h.slice(2).toLowerCase().padStart(64, "0");
    const uint = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
    const transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const withdrawal = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";
    const receipts = [{
      status: "0x1",
      gasUsed: "0x1",
      effectiveGasPrice: "0x1",
      logs: [
        { address: USDT, topics: [transfer, pad(ORB_ADDR), pad(SWAP_ROUTER)], data: uint(5_000_000n) },
        { address: WHSK, topics: [transfer, pad(SWAP_ROUTER), pad(SWAP_ROUTER)], data: uint(61n * 10n ** 18n) },
        { address: WHSK, topics: [withdrawal, pad(SWAP_ROUTER)], data: uint(61n * 10n ** 18n) },
      ],
    }];
    const fill = decodeReceiptFill({ receipts, orbAddress: ORB_ADDR, side: "sell", inAssetId: "usdt", inTokenAddr: USDT, inDecimals: 6, outAssetId: "native", outTokenAddr: ZERO_ADDRESS, outDecimals: 18 });
    expect(fill.moved[1]!.amount).toBe((61n * 10n ** 18n).toString());
    // A filled receipt that shows nothing arriving is no fill: it throws rather than book a limit.
    expect(() => decodeReceiptFill({ receipts: [{ ...receipts[0]!, logs: receipts[0]!.logs.slice(0, 1) }], orbAddress: ORB_ADDR, side: "sell", inAssetId: "usdt", inTokenAddr: USDT, inDecimals: 6, outAssetId: "native", outTokenAddr: ZERO_ADDRESS, outDecimals: 18 })).toThrow(/no receipt/);
  });

  test("10. a slow Blockscout is reported inside one deadline, never waited out page after page", async () => {
    // Each page takes 40 ms on a fake clock and always offers another; 10 pages would take 400 ms, past a 100 ms deadline.
    let clock = 0;
    let pages = 0;
    const slow = async () => {
      clock += 40;
      pages += 1;
      return Response.json({ items: [{ block_timestamp: new Date().toISOString() }], next_page_params: { p: 1 } });
    };
    await expect(fetchBlockscoutSwapLogs({ stepMs: 60_000, maxPages: 10, fetchImpl: slow, deadlineMs: 100, now: () => clock })).rejects.toThrow(/within 100 ms/);
    expect(pages).toBe(3);

    // A page that never answers is cut off at the deadline too.
    const hung = (_url: string, init: { signal?: AbortSignal }) =>
      new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    await expect(fetchBlockscoutSwapLogs({ stepMs: 60_000, fetchImpl: hung, deadlineMs: 50 })).rejects.toThrow(/within 50 ms/);

    // A rate limit is reported at once, as before.
    const limited = async () => new Response("", { status: 429 });
    await expect(fetchBlockscoutSwapLogs({ stepMs: 60_000, fetchImpl: limited })).rejects.toThrow(/returned 429/);
  });
});
