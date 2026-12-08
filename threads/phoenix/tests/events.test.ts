import { describe, expect, it, mock } from "bun:test";
import { DISCRIMINANTS } from "@/core/discriminants";
import {
  clientOrderIdToHex,
  decodeBase58,
  encodeBase58,
  EVENT_DISCRIMINANT,
  extractExecutionFromTransaction,
  type SolanaJsonTransaction,
} from "../src/events";
import {
  baseLots,
  buildPlaceMarketOrderIx,
  computeAvgPriceString,
  OrderFlags,
  PHOENIX_PROGRAM_ID,
  quoteLots,
  SelfTradeBehavior,
  Side,
  ticks,
  type MarketInfo,
} from "../src/phoenix";

// ── Mock agentix:thread for worker.ts tests ──────────────────────────────────

class MockSays extends Error {
  kind?: string;
  constructor(message: string, opts?: { kind?: string }) {
    super(message);
    this.kind = opts?.kind;
  }
}

interface MockStorage {
  value: unknown;
}

mock.module("agentix:thread", () => ({
  Says: MockSays,
  publish: () => {},
  publishError: () => {},
  recorded: async (storage: MockStorage, initial: unknown) =>
    storage.value === undefined ? initial : storage.value,
  record: async (
    storage: MockStorage,
    fn: (cur: unknown) => unknown,
    initial: unknown,
  ) => {
    const cur = storage.value === undefined ? initial : storage.value;
    const res = fn(cur) as { skip?: boolean; next?: unknown; value?: unknown } | unknown;
    if (res && typeof res === "object" && ("skip" in res || "next" in res)) {
      const r = res as { skip?: boolean; next?: unknown; value?: unknown };
      if (!r.skip && "next" in r) {
        storage.value = r.next;
      }
      return r.value;
    }
    storage.value = res;
    return res;
  },
  solana: (wallet: unknown) => wallet,
  thread: (def: unknown) => def,
  msOf: (interval: string) => {
    const m = /^([0-9]+)([smhdw])$/.exec(String(interval));
    if (!m) return NaN;
    const n = Number(m[1]);
    return n * ({ s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 } as Record<string, number>)[m[2]!]!;
  },
  assetsOfWord: (word: string) => String(word).split("-"),
  barItem: (t: number, ms: number, body: Record<string, unknown>) => ({ time: t, visible_at: t + ms, body }),
  keptBars: async (_store: unknown, _opts: unknown, fetchVenue: (from: number, to: number) => Promise<unknown[]>) => fetchVenue(0, 0),
  keep: async () => {},
  barList: (items: Array<{ time: number; visible_at: number; body: Record<string, unknown> }>, last: number) => {
    const newest = items.slice(-last).reverse();
    const top = newest[0];
    return [newest.map((i) => ({ time: i.time, ...i.body })), top ? { time: top.time, ...(top.visible_at !== undefined ? { visible_at: top.visible_at } : {}) } : { time: Date.now() }];
  },
}));

// Import worker AFTER mocking agentix:thread
const workerMod = await import("../src/worker");
const workerDef = workerMod.default as {
  serves: {
    trade: (input: Record<string, unknown>, env: unknown) => Promise<Record<string, unknown>>;
    status: (input: { action_id?: string }, env: unknown) => Promise<Record<string, unknown>>;
  };
};

// ── Binary event builders for tests ──────────────────────────────────────────

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function makeOrderFilledEvent(params: {
  side: 0 | 1;
  priceTicks: bigint;
  baseLotsFilled: bigint;
  quoteLotsFilled: bigint;
}): Uint8Array {
  const buf = new Uint8Array(110);
  const view = new DataView(buf.buffer);
  buf[0] = EVENT_DISCRIMINANT.OrderFilled;
  view.setBigUint64(1, 1n, true);
  buf[9] = params.side;
  view.setBigUint64(10, params.priceTicks, true);
  view.setBigUint64(18, params.baseLotsFilled, true);
  view.setBigUint64(26, params.quoteLotsFilled, true);
  return buf;
}

function makeTradeSummaryEvent(params: {
  side: 0 | 1;
  baseLotsFilled: bigint;
  quoteLotsFilled: bigint;
  feeInQuoteLots: bigint;
}): Uint8Array {
  const buf = new Uint8Array(106);
  const view = new DataView(buf.buffer);
  buf[0] = EVENT_DISCRIMINANT.TradeSummary;
  buf[49] = params.side;
  view.setBigUint64(50, params.baseLotsFilled, true);
  view.setBigUint64(58, params.quoteLotsFilled, true);
  view.setBigUint64(66, params.feeInQuoteLots, true);
  return buf;
}

function makeAdditionalFeeAccruedEvent(feeInQuoteLots: bigint): Uint8Array {
  const buf = new Uint8Array(51);
  const view = new DataView(buf.buffer);
  buf[0] = EVENT_DISCRIMINANT.AdditionalFeeAccrued;
  buf[33] = 0; // hasOrderSeq = false
  buf[34] = 5; // 0.5 bps
  view.setBigUint64(43, feeInQuoteLots, true);
  return buf;
}

function makeOrderRejectedEvent(): Uint8Array {
  const buf = new Uint8Array(70);
  buf[0] = EVENT_DISCRIMINANT.OrderRejected;
  return buf;
}

function makePnlEvent(params: {
  traderAccount: string;
  assetId: number;
  realizedPnlQuoteLots: bigint;
  fundingOrExtraQuoteLots?: bigint;
  baseLotPositionBefore?: bigint;
  baseLotPositionAfter?: bigint;
  virtualQuoteLotPositionBefore?: bigint;
  virtualQuoteLotPositionAfter?: bigint;
}): Uint8Array {
  const buf = new Uint8Array(101);
  const view = new DataView(buf.buffer);
  buf[0] = EVENT_DISCRIMINANT.PnL;
  const pubkey = decodeBase58(params.traderAccount);
  if (pubkey.length !== 32) {
    throw new Error(`Expected 32-byte traderAccount pubkey, got ${pubkey.length}`);
  }
  buf.set(pubkey, 1);
  view.setUint32(33, params.assetId, true);
  // symbol [37..53) = "SOL\0..."
  buf[37] = 83;
  buf[38] = 79;
  buf[39] = 76;
  view.setBigInt64(53, params.realizedPnlQuoteLots, true);
  view.setBigInt64(61, params.fundingOrExtraQuoteLots ?? 0n, true);
  view.setBigInt64(69, params.baseLotPositionBefore ?? 0n, true);
  view.setBigInt64(77, params.baseLotPositionAfter ?? 0n, true);
  view.setBigInt64(85, params.virtualQuoteLotPositionBefore ?? 0n, true);
  view.setBigInt64(93, params.virtualQuoteLotPositionAfter ?? 0n, true);
  return buf;
}

function buildPhoenixLogInnerInstructions(events: Uint8Array[], batchIndex = 0) {
  // LogEventLengths: 8-byte disc + u32 batchIndex + u32 count + count * u16 lengths
  const lenPayload = new Uint8Array(8 + events.length * 2);
  const lenView = new DataView(lenPayload.buffer);
  lenView.setUint32(0, batchIndex, true);
  lenView.setUint32(4, events.length, true);
  for (let i = 0; i < events.length; i++) {
    lenView.setUint16(8 + i * 2, events[i]!.length, true);
  }
  const logLengthsData = concatBytes(DISCRIMINANTS.LOG_EVENT_LENGTHS!, lenPayload);

  // Log: 8-byte disc + u32 batchIndex + u32 totalEvents + concatenated events
  const logHeader = new Uint8Array(8);
  const logView = new DataView(logHeader.buffer);
  logView.setUint32(0, batchIndex, true);
  logView.setUint32(4, events.length, true);
  const logData = concatBytes(DISCRIMINANTS.LOG!, logHeader, ...events);

  return [
    { programIdIndex: 0, accounts: [], data: encodeBase58(logLengthsData), stackHeight: 2 },
    { programIdIndex: 0, accounts: [], data: encodeBase58(logData), stackHeight: 2 },
  ];
}

function buildPlaceMarketOrderTx(params: {
  clientOrderId: bigint;
  events: Uint8Array[];
  txErr?: unknown;
}): SolanaJsonTransaction {
  const dummyAddr = "11111111111111111111111111111111" as never;
  const ix = buildPlaceMarketOrderIx({
    phoenixProgram: PHOENIX_PROGRAM_ID,
    logAuthority: dummyAddr,
    globalConfiguration: dummyAddr,
    trader: dummyAddr,
    traderAccount: dummyAddr,
    perpAssetMap: dummyAddr,
    orderbook: dummyAddr,
    splineCollection: dummyAddr,
    globalTraderIndex: [dummyAddr] as never,
    activeTraderBuffer: [dummyAddr] as never,
    orderPacket: {
      side: Side.Bid,
      priceInTicks: ticks(20000n),
      numBaseLots: baseLots(100n),
      numQuoteLots: null,
      minBaseLotsToFill: baseLots(1n),
      minQuoteLotsToFill: quoteLots(0n),
      selfTradeBehavior: SelfTradeBehavior.Abort,
      matchLimit: null,
      clientOrderId: params.clientOrderId,
      lastValidSlot: null,
      orderFlags: OrderFlags.None,
      cancelExisting: false,
    },
  });

  return {
    meta: {
      err: params.txErr ?? null,
      innerInstructions: [
        {
          index: 0,
          instructions: buildPhoenixLogInnerInstructions(params.events),
        },
      ],
    },
    transaction: {
      message: {
        accountKeys: [String(PHOENIX_PROGRAM_ID)],
        instructions: [
          {
            programIdIndex: 0,
            accounts: [],
            data: encodeBase58(ix.data),
          },
        ],
      },
    },
  };
}

const SOL_MARKET: MarketInfo = {
  assetId: 0,
  ticker: "SOL",
  trackedAsset: "phoenix:SOL",
  settleAsset: "spl:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  quoteDecimals: 6,
  baseLotDecimals: 2, // 1 baseLot = 0.01 SOL
  tickSize: 100n,
  orderbook: "11111111111111111111111111111111" as never,
  splineCollection: "11111111111111111111111111111111" as never,
  maxLeverage: 25,
  finalizedMarkPriceTicks: 10000n,
  assetItem: {} as never,
  instrument: {} as never,
};

const CHILD_TRADER_ADDR = "11111111111111111111111111111111";
const COUNTERPARTY_MAKER_ADDR = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

// ── Tests ────────────────────────────────────────────────────────────────────

describe("Phoenix pure event decoder (src/events.ts)", () => {
  it("round-trips base58 encoding/decoding", () => {
    const sample = new Uint8Array([0, 0, 1, 2, 3, 255, 128, 42]);
    expect(decodeBase58(encodeBase58(sample))).toEqual(sample);
  });

  it("decodes a two-price-level sweep with exact VWAP, fees, and immutable PnL (ignoring counterparty maker PnL)", () => {
    // 60 lots @ $100.00 (60_000_000 quoteLots) + 40 lots @ $105.00 (42_000_000 quoteLots)
    // Total: 100 lots (1.00 SOL), 102_000_000 quoteLots => VWAP = $102.00 (differs from $100 and $105!)
    const cid = 0x1122334455667788n;
    const tx = buildPlaceMarketOrderTx({
      clientOrderId: cid,
      events: [
        makeOrderFilledEvent({ side: 0, priceTicks: 10000n, baseLotsFilled: 60n, quoteLotsFilled: 60_000_000n }),
        makeOrderFilledEvent({ side: 0, priceTicks: 10500n, baseLotsFilled: 40n, quoteLotsFilled: 42_000_000n }),
        makeTradeSummaryEvent({
          side: 0,
          baseLotsFilled: 100n,
          quoteLotsFilled: 102_000_000n,
          feeInQuoteLots: 35_700n,
        }),
        makeAdditionalFeeAccruedEvent(4_300n),
        // Counterparty maker PnL event in the same tx MUST be ignored (different traderAccount)
        makePnlEvent({
          traderAccount: COUNTERPARTY_MAKER_ADDR,
          assetId: 0,
          realizedPnlQuoteLots: -999_000_000n,
        }),
        // Our child Trader PDA realized PnL (+5_040_000 quote lots = +$5.04)
        makePnlEvent({
          traderAccount: CHILD_TRADER_ADDR,
          assetId: 0,
          realizedPnlQuoteLots: 5_040_000n,
          baseLotPositionBefore: 100n,
          baseLotPositionAfter: 0n,
          virtualQuoteLotPositionBefore: -96_960_000n,
          virtualQuoteLotPositionAfter: 0n,
        }),
      ],
    });

    const exec = extractExecutionFromTransaction(tx, String(PHOENIX_PROGRAM_ID));
    expect(exec.txErr).toBeNull();
    expect(exec.hasTradeSummary).toBe(true);
    expect(exec.fillEventsCount).toBe(2);
    expect(exec.baseLotsFilled).toBe(100n);
    expect(exec.quoteLotsFilled).toBe(102_000_000n);
    expect(exec.feeInQuoteLots).toBe(40_000n); // 35_700 + 4_300
    expect(exec.matchedClientOrderIds).toEqual([clientOrderIdToHex(cid)]);
    expect(exec.pnlEvents.length).toBe(2);

    const vwap = computeAvgPriceString(exec.quoteLotsFilled, exec.baseLotsFilled, 2, 6);
    expect(vwap).toBe("102");

    // Verify close report PnL comes strictly from our child PnL event and moved = pnl - fee
    const report = workerMod.buildExecutionReport(
      {
        actionId: "act-sweep",
        status: "sent",
        signature: "sig-sweep",
        clientOrderIdHex: clientOrderIdToHex(cid),
        subaccountIndex: 1,
        childAddress: CHILD_TRADER_ADDR,
        assets: [SOL_MARKET.trackedAsset, SOL_MARKET.settleAsset],
        assetId: 0,
        side: "short",
        reduceOnly: true,
        requestedLots: "100",
        parentCollateralBefore: "500000000",
        childCollateralBefore: "100000000",
        childBaseBefore: "100",
        childVirtualQuoteBefore: "-96960000",
        createdAt: 1,
        report: null,
      },
      SOL_MARKET,
      exec,
    );

    expect(report.state).toBe("filled");
    expect(report.price).toBe("102");
    expect((report.filled as { amount: string }).amount).toBe("100");
    expect((report.fee as { amount: string }).amount).toBe("40000");
    expect((report.pnl as { amount: string }).amount).toBe("5040000");
    expect((report.moved as Array<{ amount: string }>)[0]?.amount).toBe("5000000"); // 5_040_000 - 40_000
  });

  it("reports exact partial fill quantity, never requestedLots", () => {
    const cid = 99n;
    const tx = buildPlaceMarketOrderTx({
      clientOrderId: cid,
      events: [
        makeOrderFilledEvent({ side: 0, priceTicks: 10000n, baseLotsFilled: 35n, quoteLotsFilled: 35_000_000n }),
        makeTradeSummaryEvent({
          side: 0,
          baseLotsFilled: 35n,
          quoteLotsFilled: 35_000_000n,
          feeInQuoteLots: 12_250n,
        }),
        makePnlEvent({
          traderAccount: CHILD_TRADER_ADDR,
          assetId: 0,
          realizedPnlQuoteLots: 0n,
          baseLotPositionBefore: 0n,
          baseLotPositionAfter: 35n,
        }),
      ],
    });

    const exec = extractExecutionFromTransaction(tx, String(PHOENIX_PROGRAM_ID));
    const report = workerMod.buildExecutionReport(
      {
        actionId: "act-partial",
        status: "sent",
        signature: "sig-partial",
        clientOrderIdHex: clientOrderIdToHex(cid),
        subaccountIndex: 1,
        childAddress: CHILD_TRADER_ADDR,
        assets: [SOL_MARKET.trackedAsset, SOL_MARKET.settleAsset],
        assetId: 0,
        side: "long",
        reduceOnly: false,
        requestedLots: "100", // requested 100, only 35 filled!
        parentCollateralBefore: "500000000",
        childCollateralBefore: "0",
        childBaseBefore: "0",
        childVirtualQuoteBefore: "0",
        createdAt: 1,
        report: null,
      },
      SOL_MARKET,
      exec,
    );

    expect(report.state).toBe("filled");
    expect((report.filled as { amount: string }).amount).toBe("35");
    expect((report.fee as { amount: string }).amount).toBe("12250");
    expect((report.moved as Array<{ amount: string }>)[0]?.amount).toBe("-12250");
  });

  it("reports state=cancelled and filled=0 on zero fill / OrderRejected, never filled", () => {
    const cid = 777n;
    const tx = buildPlaceMarketOrderTx({
      clientOrderId: cid,
      events: [makeOrderRejectedEvent()],
    });

    const exec = extractExecutionFromTransaction(tx, String(PHOENIX_PROGRAM_ID));
    expect(exec.rejected).toBe(true);
    expect(exec.baseLotsFilled).toBe(0n);

    const report = workerMod.buildExecutionReport(
      {
        actionId: "act-zero",
        status: "sent",
        signature: "sig-zero",
        clientOrderIdHex: clientOrderIdToHex(cid),
        subaccountIndex: 1,
        childAddress: CHILD_TRADER_ADDR,
        assets: [SOL_MARKET.trackedAsset, SOL_MARKET.settleAsset],
        assetId: 0,
        side: "long",
        reduceOnly: false,
        requestedLots: "100",
        parentCollateralBefore: "500000000",
        childCollateralBefore: "0",
        childBaseBefore: "0",
        createdAt: 1,
        report: null,
      },
      SOL_MARKET,
      exec,
    );

    expect(report.state).toBe("cancelled");
    expect((report.filled as { amount: string }).amount).toBe("0");
    expect(report.moved).toEqual([]);
  });

  it("reports state=rejected when tx.meta.err is non-null", () => {
    const tx = buildPlaceMarketOrderTx({
      clientOrderId: 5n,
      events: [],
      txErr: { InstructionError: [0, { Custom: 1 }] },
    });
    const exec = extractExecutionFromTransaction(tx, String(PHOENIX_PROGRAM_ID));
    const report = workerMod.buildExecutionReport(
      {
        actionId: "act-err",
        status: "sent",
        signature: "sig-err",
        clientOrderIdHex: clientOrderIdToHex(5n),
        subaccountIndex: 1,
        childAddress: CHILD_TRADER_ADDR,
        assets: [SOL_MARKET.trackedAsset, SOL_MARKET.settleAsset],
        assetId: 0,
        side: "long",
        reduceOnly: false,
        requestedLots: "100",
        parentCollateralBefore: "500000000",
        childCollateralBefore: "0",
        childBaseBefore: "0",
        createdAt: 1,
        report: null,
      },
      SOL_MARKET,
      exec,
    );
    expect(report.state).toBe("rejected");
    expect((report.filled as { amount: string }).amount).toBe("0");
    expect(report.moved).toEqual([]);
  });

  it("decodes negative signed i64 PnL and keeps separate @61 field isolated (never merged as i128)", () => {
    const tx = buildPlaceMarketOrderTx({
      clientOrderId: 42n,
      events: [
        makeTradeSummaryEvent({
          side: 1,
          baseLotsFilled: 2000n,
          quoteLotsFilled: 2_990_000_000n,
          feeInQuoteLots: 1_046_500n,
        }),
        makePnlEvent({
          traderAccount: CHILD_TRADER_ADDR,
          assetId: 0,
          realizedPnlQuoteLots: -22_000_000n,
          fundingOrExtraQuoteLots: 123_456n, // separate i64 @61 must NOT corrupt realizedPnl @53
          baseLotPositionBefore: 5000n,
          baseLotPositionAfter: 3000n,
          virtualQuoteLotPositionBefore: -7_530_000_000n,
          virtualQuoteLotPositionAfter: -4_518_000_000n,
        }),
      ],
    });
    const exec = extractExecutionFromTransaction(tx, String(PHOENIX_PROGRAM_ID));
    expect(exec.pnlEvents).toHaveLength(1);
    expect(exec.pnlEvents[0]!.realizedPnlQuoteLots).toBe(-22_000_000n);
    expect(exec.pnlEvents[0]!.fundingOrExtraQuoteLots).toBe(123_456n);
    expect(exec.pnlEvents[0]!.baseLotPositionBefore).toBe(5000n);
    expect(exec.pnlEvents[0]!.baseLotPositionAfter).toBe(3000n);
  });
});

describe("Phoenix worker slot limit & crash recovery", () => {
  it("refuses subaccount outside 1..8 before any RPC or signing", async () => {
    for (const badSub of [0, -1, 9, 100, 1.5]) {
      let thrown: MockSays | null = null;
      try {
        await workerDef.serves.trade(
          {
            action_id: `bad-sub-${badSub}`,
            "perp::isolated": {
              assets: [SOL_MARKET.trackedAsset, SOL_MARKET.settleAsset],
              side: "long",
              qty: { amount: "10", asset: SOL_MARKET.trackedAsset, decimals: 2 },
              subaccount: badSub,
            },
          },
          { storage: { value: undefined } }, // no wallet -> proves validation runs BEFORE wallet/RPC!
        );
      } catch (e) {
        thrown = e as MockSays;
      }
      expect(thrown).toBeInstanceOf(MockSays);
      expect(thrown?.kind).toBe("refused");
      expect(thrown?.message).toContain("1..8");
    }
  });

  it("recovers from crash after signAndSendTransactions via status() and trade() retry with ZERO duplicate send", async () => {
    let sendCalls = 0;
    const cid = 123456n;
    const sig = "5MockSigConfirmed1111111111111111111111111111111111111111111111111";
    const confirmedTx = buildPlaceMarketOrderTx({
      clientOrderId: cid,
      events: [
        makeOrderFilledEvent({ side: 0, priceTicks: 10000n, baseLotsFilled: 50n, quoteLotsFilled: 50_000_000n }),
        makeTradeSummaryEvent({
          side: 0,
          baseLotsFilled: 50n,
          quoteLotsFilled: 50_000_000n,
          feeInQuoteLots: 17_500n,
        }),
      ],
    });

    const sentOrder = {
      actionId: "act-crash-sent",
      status: "sent" as const,
      signature: sig,
      clientOrderIdHex: clientOrderIdToHex(cid),
      subaccountIndex: 1,
      childAddress: "11111111111111111111111111111111",
      assets: [SOL_MARKET.trackedAsset, SOL_MARKET.settleAsset] as [string, string],
      assetId: 0,
      side: "long" as const,
      reduceOnly: false,
      requestedLots: "50",
      parentCollateralBefore: "500000000",
      childCollateralBefore: "0",
      childBaseBefore: "0",
      createdAt: 1,
      report: null,
    };

    const storage: MockStorage = {
      value: { orders: { "act-crash-sent": sentOrder }, burned: {} },
    };

    const mockProvider = {
      address: "11111111111111111111111111111111",
      connect: async () => [{ address: "11111111111111111111111111111111" }],
      signAndSendTransactions: async () => {
        sendCalls++;
        return ["should-never-be-called"];
      },
      signTransactions: async () => [],
      request: async ({ method }: { method: string }) => {
        if (method === "getSignatureStatuses") {
          return { value: [{ confirmationStatus: "confirmed", err: null }] };
        }
        if (method === "getTransaction") {
          return confirmedTx;
        }
        if (method === "getMultipleAccounts") {
          return { value: [null, null] };
        }
        throw new Error(`Unexpected RPC method: ${method}`);
      },
    };

    const mockCatalog = {
      byAssetId: new Map([[0, SOL_MARKET]]),
      byTrackedAsset: new Map([[SOL_MARKET.trackedAsset, SOL_MARKET]]),
    } as never;

    // 1. status() recovery path (waitForConfirm: false)
    const reportFromStatus = await workerMod.recoverOrder(
      mockProvider,
      mockCatalog,
      "11111111111111111111111111111111" as never,
      sentOrder,
      { storage },
      { waitForConfirm: false },
    );

    expect(sendCalls).toBe(0);
    expect(reportFromStatus.state).toBe("filled");
    expect((reportFromStatus.filled as { amount: string }).amount).toBe("50");
    expect((reportFromStatus.fee as { amount: string }).amount).toBe("17500");

    // 2. trade() retry after settlement returns cached report with ZERO duplicate send
    const reportFromRetry = await workerDef.serves.trade(
      {
        action_id: "act-crash-sent",
        "perp::isolated": {
          assets: [SOL_MARKET.trackedAsset, SOL_MARKET.settleAsset],
          side: "long",
          qty: { amount: "50", asset: SOL_MARKET.trackedAsset, decimals: 2 },
          subaccount: 1,
        },
      },
      { storage, wallet: mockProvider },
    );
    expect(sendCalls).toBe(0);
    expect(reportFromRetry).toEqual(reportFromStatus);
  });

  it("recovers from crash between claim and persisting signature via getSignaturesForAddress + clientOrderId", async () => {
    let sendCalls = 0;
    const cid = 0xdeadbeefcafebabe1234567890abcdefn & ((1n << 128n) - 1n);
    const sig = "5MockSigDiscovered11111111111111111111111111111111111111111111111";
    const confirmedTx = buildPlaceMarketOrderTx({
      clientOrderId: cid,
      events: [
        makeOrderFilledEvent({ side: 0, priceTicks: 10000n, baseLotsFilled: 25n, quoteLotsFilled: 25_000_000n }),
        makeTradeSummaryEvent({
          side: 0,
          baseLotsFilled: 25n,
          quoteLotsFilled: 25_000_000n,
          feeInQuoteLots: 8_750n,
        }),
      ],
    });

    const claimedOrder = {
      actionId: "act-crash-claimed",
      status: "claimed" as const,
      signature: null,
      clientOrderIdHex: clientOrderIdToHex(cid),
      subaccountIndex: 2,
      childAddress: "11111111111111111111111111111111",
      assets: [SOL_MARKET.trackedAsset, SOL_MARKET.settleAsset] as [string, string],
      assetId: 0,
      side: "long" as const,
      reduceOnly: false,
      requestedLots: "25",
      parentCollateralBefore: "500000000",
      childCollateralBefore: "0",
      childBaseBefore: "0",
      createdAt: 1,
      report: null,
    };

    const storage: MockStorage = {
      value: { orders: { "act-crash-claimed": claimedOrder }, burned: {} },
    };

    const mockProvider = {
      address: "11111111111111111111111111111111",
      connect: async () => [{ address: "11111111111111111111111111111111" }],
      signAndSendTransactions: async () => {
        sendCalls++;
        return ["should-never-be-called"];
      },
      signTransactions: async () => [],
      request: async ({ method }: { method: string }) => {
        if (method === "getSignaturesForAddress") {
          return { value: [{ signature: sig, err: null }] };
        }
        if (method === "getTransaction") {
          return confirmedTx;
        }
        if (method === "getMultipleAccounts") {
          return { value: [null, null] };
        }
        throw new Error(`Unexpected RPC method: ${method}`);
      },
    };

    const mockCatalog = {
      byAssetId: new Map([[0, SOL_MARKET]]),
      byTrackedAsset: new Map([[SOL_MARKET.trackedAsset, SOL_MARKET]]),
    } as never;

    const report = await workerMod.recoverOrder(
      mockProvider,
      mockCatalog,
      "11111111111111111111111111111111" as never,
      claimedOrder,
      { storage },
      { waitForConfirm: false },
    );

    expect(sendCalls).toBe(0);
    expect(report.state).toBe("filled");
    expect((report.filled as { amount: string }).amount).toBe("25");
    expect((report.fee as { amount: string }).amount).toBe("8750");
    const saved = (storage.value as { orders: Record<string, { status: string; signature: string }> }).orders[
      "act-crash-claimed"
    ];
    expect(saved?.status).toBe("settled");
    expect(saved?.signature).toBe(sig);
  });

  it("keeps original close PnL & moved unchanged during delayed recovery after intervening collateral movement", async () => {
    // Astra Follow-Up Finding #2 regression:
    // Close settled at -$22.00 realized PnL and $1.0465 fee (moved = -$23.0465).
    // Before recovery runs, an intervening +$5,000 deposit hits parent collateral.
    // Recovery MUST NOT read live trader accounts (getMultipleAccounts) and MUST book exact original PnL & moved.
    const cid = 0xfeedface1234n;
    const sig = "5MockSigDelayedClose1111111111111111111111111111111111111111111";
    const confirmedCloseTx = buildPlaceMarketOrderTx({
      clientOrderId: cid,
      events: [
        makeOrderFilledEvent({ side: 1, priceTicks: 14950n, baseLotsFilled: 2000n, quoteLotsFilled: 2_990_000_000n }),
        makeTradeSummaryEvent({
          side: 1,
          baseLotsFilled: 2000n,
          quoteLotsFilled: 2_990_000_000n,
          feeInQuoteLots: 1_046_500n,
        }),
        makePnlEvent({
          traderAccount: COUNTERPARTY_MAKER_ADDR,
          assetId: 0,
          realizedPnlQuoteLots: 22_000_000n, // counterparty opposite PnL must be ignored
        }),
        makePnlEvent({
          traderAccount: CHILD_TRADER_ADDR,
          assetId: 0,
          realizedPnlQuoteLots: -22_000_000n,
          baseLotPositionBefore: 5000n,
          baseLotPositionAfter: 3000n,
          virtualQuoteLotPositionBefore: -7_530_000_000n,
          virtualQuoteLotPositionAfter: -4_518_000_000n,
        }),
      ],
    });

    const sentCloseOrder = {
      actionId: "act-delayed-close",
      status: "sent" as const,
      signature: sig,
      clientOrderIdHex: clientOrderIdToHex(cid),
      subaccountIndex: 1,
      childAddress: CHILD_TRADER_ADDR,
      assets: [SOL_MARKET.trackedAsset, SOL_MARKET.settleAsset] as [string, string],
      assetId: 0,
      side: "short" as const,
      reduceOnly: true,
      requestedLots: "2000",
      // Snapshot BEFORE close: $25,000 parent + $1,500 child.
      // Even if live accounts now hold $31,476.9535 (+$5,000 intervening deposit), recovery ignores live balances!
      parentCollateralBefore: "25000000000",
      childCollateralBefore: "1500000000",
      childBaseBefore: "5000",
      childVirtualQuoteBefore: "-7530000000",
      createdAt: 1,
      report: null,
    };

    const storage: MockStorage = {
      value: { orders: { "act-delayed-close": sentCloseOrder }, burned: {} },
    };

    let liveAccountReads = 0;
    const mockProvider = {
      address: CHILD_TRADER_ADDR,
      connect: async () => [{ address: CHILD_TRADER_ADDR }],
      signAndSendTransactions: async () => {
        throw new Error("should never re-send");
      },
      signTransactions: async () => [],
      request: async ({ method }: { method: string }) => {
        if (method === "getSignatureStatuses") {
          return { value: [{ confirmationStatus: "confirmed", err: null }] };
        }
        if (method === "getTransaction") {
          return confirmedCloseTx;
        }
        if (method === "getMultipleAccounts") {
          liveAccountReads++;
          throw new Error("recoverOrder must not read live mutable balances to compute PnL or moved");
        }
        throw new Error(`Unexpected RPC method: ${method}`);
      },
    };

    const mockCatalog = {
      byAssetId: new Map([[0, SOL_MARKET]]),
      byTrackedAsset: new Map([[SOL_MARKET.trackedAsset, SOL_MARKET]]),
    } as never;

    const report = await workerMod.recoverOrder(
      mockProvider,
      mockCatalog,
      CHILD_TRADER_ADDR as never,
      sentCloseOrder,
      { storage },
      { waitForConfirm: false },
    );

    expect(liveAccountReads).toBe(0);
    expect(report.state).toBe("filled");
    expect((report.filled as { amount: string }).amount).toBe("2000");
    expect((report.fee as { amount: string }).amount).toBe("1046500");
    expect((report.pnl as { amount: string }).amount).toBe("-22000000");
    expect((report.moved as Array<{ amount: string }>)[0]?.amount).toBe("-23046500");
  });

  it("preserves claim on -32603 / transport error (even with 'connection refused') and clears claim only on 4100", async () => {
    // Astra Follow-Up Finding #1 Phoenix-side regression:
    // Ambiguous RPC/transport errors (-32603 or ECONNREFUSED) MUST NOT clear the claim.
    expect(workerMod.isPreSendRefusal(Object.assign(new Error("connection refused"), { code: -32603 }))).toBe(false);
    expect(workerMod.isPreSendRefusal(new Error("connect ECONNREFUSED 127.0.0.1:8899"))).toBe(false);
    expect(workerMod.isPreSendRefusal(Object.assign(new Error("Solana RPC getSignatureStatuses error"), { code: -32603 }))).toBe(false);
    // Explicit WalletSignRefused (4100) IS a guaranteed pre-send refusal.
    expect(workerMod.isPreSendRefusal(Object.assign(new Error("orb is frozen"), { code: 4100 }))).toBe(true);
    expect(workerMod.isPreSendRefusal(Object.assign(new Error("simulation failed: Custom(1)"), { code: 4100 }))).toBe(true);
  });
});
