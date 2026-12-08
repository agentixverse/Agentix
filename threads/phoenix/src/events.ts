import { DISCRIMINANTS } from "@/core/discriminants";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE58_ALPHABET.length; i++) {
  BASE58_MAP[BASE58_ALPHABET.charCodeAt(i)] = i;
}

/** Pure-JS base58 decoder (no Node Buffer, no external deps). */
export function decodeBase58(input: string): Uint8Array {
  if (input.length === 0) return new Uint8Array(0);

  let zeros = 0;
  while (zeros < input.length && input.charCodeAt(zeros) === 49 /* '1' */) {
    zeros++;
  }

  const size = Math.ceil((input.length - zeros) * 0.733) + 1;
  const b256 = new Uint8Array(size);
  let length = 0;

  for (let i = zeros; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 128) throw new Error(`Invalid base58 character at index ${i}`);
    let carry = BASE58_MAP[code]!;
    if (carry < 0) throw new Error(`Invalid base58 character at index ${i}`);

    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 58 * b256[k]!;
      b256[k] = carry & 0xff;
      carry >>>= 8;
    }
    length = j;
  }

  let it = size - length;
  while (it < size && b256[it] === 0) {
    it++;
  }

  const out = new Uint8Array(zeros + (size - it));
  out.set(b256.subarray(it), zeros);
  return out;
}

/** Pure-JS base58 encoder (useful for tests). */
export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";

  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) {
    zeros++;
  }

  const size = Math.ceil((bytes.length - zeros) * 1.38) + 1;
  const b58 = new Uint8Array(size);
  let length = 0;

  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i]!;
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 256 * b58[k]!;
      b58[k] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    length = j;
  }

  let it = size - length;
  while (it < size && b58[it] === 0) {
    it++;
  }

  let out = "1".repeat(zeros);
  for (; it < size; it++) {
    out += BASE58_ALPHABET[b58[it]!]!;
  }
  return out;
}

/** Encode a u128 clientOrderId as 16-byte little-endian lowercase hex. */
export function clientOrderIdToHex(id: bigint): string {
  let v = id & ((1n << 128n) - 1n);
  let hex = "";
  for (let i = 0; i < 16; i++) {
    const byte = Number(v & 0xffn);
    hex += byte.toString(16).padStart(2, "0");
    v >>= 8n;
  }
  return hex;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

// ── Phoenix instruction discriminants ────────────────────────────────────────

const readTag = (bytes: Uint8Array): bigint | null => {
  if (bytes.length < 8) return null;
  return new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
};

const LOG_TAG = readTag(DISCRIMINANTS.LOG!)!;
const LOG_EVENT_LENGTHS_TAG = readTag(DISCRIMINANTS.LOG_EVENT_LENGTHS!)!;
const PLACE_MARKET_ORDER_TAG = readTag(DISCRIMINANTS.PLACE_MARKET_ORDER!)!;
const PLACE_LIMIT_ORDER_TAG = readTag(DISCRIMINANTS.PLACE_LIMIT_ORDER!)!;

const LOG_HEADER_LEN = 8;

// MarketEvent Borsh discriminants (from @ellipsis-labs/rise/src/litesvm/events.ts)
export const EVENT_DISCRIMINANT = {
  OrderFilled: 3,
  OrderRejected: 4,
  SplineFilled: 5,
  TradeSummary: 6,
  TraderFundingSettled: 18,
  PnL: 37,
  OrderPacket: 44,
  AdditionalFeeAccrued: 71,
} as const;

export interface ParsedPhoenixEvent {
  readonly discriminant: number;
  readonly data: Uint8Array;
}

export interface DecodedOrderFilled {
  readonly priceTicks: bigint;
  readonly baseLotsFilled: bigint;
  readonly quoteLotsFilled: bigint;
}

export interface DecodedSplineFilled {
  readonly priceTicks: bigint;
  readonly baseLotsFilled: bigint;
  readonly quoteLotsFilled: bigint;
}

export interface DecodedTradeSummary {
  readonly side: number; // 0 = Bid, 1 = Ask
  readonly baseLotsFilled: bigint;
  readonly quoteLotsFilled: bigint;
  readonly feeInQuoteLots: bigint;
}

export interface DecodedAdditionalFeeAccrued {
  readonly feeInQuoteLots: bigint;
}

export interface DecodedPnlEvent {
  readonly traderAccount: string;
  readonly assetId: number;
  readonly realizedPnlQuoteLots: bigint;
  readonly fundingOrExtraQuoteLots: bigint;
  readonly baseLotPositionBefore: bigint;
  readonly baseLotPositionAfter: bigint;
  readonly virtualQuoteLotPositionBefore: bigint;
  readonly virtualQuoteLotPositionAfter: bigint;
}

export interface ExecutionSummary {
  readonly txErr: unknown;
  readonly baseLotsFilled: bigint;
  readonly quoteLotsFilled: bigint;
  readonly feeInQuoteLots: bigint;
  readonly fillEventsCount: number;
  readonly rejected: boolean;
  readonly hasTradeSummary: boolean;
  readonly matchedClientOrderIds: string[];
  readonly pnlEvents: DecodedPnlEvent[];
  readonly fundingSettledEventsCount: number;
}

// ── Solana getTransaction (encoding: "json") minimal types ───────────────────

export interface SolanaJsonInstruction {
  programIdIndex: number;
  accounts?: number[];
  data: string;
  stackHeight?: number | null;
}

export interface SolanaJsonInnerInstructionGroup {
  index: number;
  instructions: SolanaJsonInstruction[];
}

export interface SolanaJsonTransaction {
  meta?: {
    err?: unknown;
    innerInstructions?: SolanaJsonInnerInstructionGroup[] | null;
    loadedAddresses?: {
      writable?: string[];
      readonly?: string[];
    } | null;
  } | null;
  transaction?: {
    message?: {
      accountKeys?: Array<string | { pubkey: string }>;
      instructions?: SolanaJsonInstruction[];
    };
  };
}

interface ExecutedInstruction {
  readonly programAddress: string;
  readonly data: Uint8Array;
  readonly stackPath: readonly number[];
}

type LogKind = "Log" | "LogEventLengths";

interface WorkItem {
  readonly instructionTag: bigint;
  readonly instructionData: Uint8Array;
  readonly stackPath: readonly number[];
  readonly logs: Array<{ kind: LogKind; data: Uint8Array }>;
}

function advanceInnerPath(currentPath: number[], stackHeight: number | null): void {
  const targetLen = stackHeight !== null && stackHeight > 1 ? stackHeight - 1 : 1;
  if (targetLen > currentPath.length) {
    while (currentPath.length < targetLen) {
      currentPath.push(0);
    }
  } else {
    currentPath.length = targetLen;
    if (currentPath.length > 0) {
      currentPath[currentPath.length - 1] = (currentPath[currentPath.length - 1] ?? 0) + 1;
    }
  }
}

function pathsEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function parseLogGroup(logs: readonly { kind: LogKind; data: Uint8Array }[]): ParsedPhoenixEvent[] {
  const events: ParsedPhoenixEvent[] = [];
  const lengthsByBatch = new Map<number, number[][]>();
  const logBatches: Array<{
    batchIndex: number;
    totalEvents: number;
    payload: Uint8Array;
  }> = [];

  for (const log of logs) {
    if (log.kind === "LogEventLengths") {
      if (log.data.length < 8) continue;
      const view = new DataView(log.data.buffer, log.data.byteOffset, log.data.byteLength);
      const batchIndex = view.getUint32(0, true);
      const count = view.getUint32(4, true);
      if (log.data.length !== 8 + count * 2) continue;
      const lengths: number[] = [];
      for (let i = 0; i < count; i++) {
        lengths.push(view.getUint16(8 + i * 2, true));
      }
      const queue = lengthsByBatch.get(batchIndex);
      if (queue) {
        queue.push(lengths);
      } else {
        lengthsByBatch.set(batchIndex, [lengths]);
      }
    } else {
      if (log.data.length < LOG_HEADER_LEN) continue;
      const view = new DataView(log.data.buffer, log.data.byteOffset, log.data.byteLength);
      const batchIndex = view.getUint32(0, true);
      const totalEvents = view.getUint32(4, true);
      logBatches.push({
        batchIndex,
        totalEvents,
        payload: log.data.subarray(LOG_HEADER_LEN),
      });
    }
  }

  for (const batch of logBatches) {
    const queue = lengthsByBatch.get(batch.batchIndex);
    const lengths = queue?.shift();
    if (!lengths) continue;
    let offset = 0;
    const limit = Math.min(lengths.length, batch.totalEvents);
    for (let eventIndex = 0; eventIndex < limit; eventIndex++) {
      const eventLen = lengths[eventIndex]!;
      if (offset + eventLen > batch.payload.length) break;
      const slice = batch.payload.subarray(offset, offset + eventLen);
      offset += eventLen;
      if (slice.length === 0) continue;
      events.push({
        discriminant: slice[0]!,
        data: slice,
      });
    }
  }

  return events;
}

/**
 * Extract the 16-byte LE clientOrderId hex from a PlaceMarketOrder instruction's data bytes.
 * Layout (from @ellipsis-labs/rise PlaceMarketOrder/codec.ts + OrderPacket/codec.ts):
 *   [0..8)   DISCRIMINANTS.PLACE_MARKET_ORDER
 *   [8]      0x02 (ImmediateOrCancel variant tag)
 *   [9]      side (u8)
 *   [...]    priceInTicks: Option<u64> (1 byte tag + 0 or 8 bytes)
 *   [...]    numBaseLots: u64 (8 bytes)
 *   [...]    numQuoteLots: Option<u64> (1 byte tag + 0 or 8 bytes)
 *   [...]    minBaseLotsToFill: u64 (8 bytes)
 *   [...]    minQuoteLotsToFill: u64 (8 bytes)
 *   [...]    selfTradeBehavior: u8 (1 byte)
 *   [...]    matchLimit: Option<u64> (1 byte tag + 0 or 8 bytes)
 *   [...]    clientOrderId: u128 (16 bytes LE)
 */
export function decodePlaceMarketOrderClientOrderIdHex(data: Uint8Array): string | null {
  if (data.length < 9 + 1 + 1 + 8 + 1 + 8 + 8 + 1 + 1 + 16) return null;
  if (readTag(data) !== PLACE_MARKET_ORDER_TAG) return null;
  if (data[8] !== 2) return null;

  let offset = 10; // past 8-byte disc + 1-byte variant + 1-byte side

  // priceInTicks: Option<u64>
  if (offset >= data.length) return null;
  const hasPrice = data[offset++]!;
  if (hasPrice === 1) offset += 8;
  else if (hasPrice !== 0) return null;

  // numBaseLots: u64
  offset += 8;

  // numQuoteLots: Option<u64>
  if (offset >= data.length) return null;
  const hasQuote = data[offset++]!;
  if (hasQuote === 1) offset += 8;
  else if (hasQuote !== 0) return null;

  // minBaseLotsToFill (8) + minQuoteLotsToFill (8) + selfTradeBehavior (1)
  offset += 17;

  // matchLimit: Option<u64>
  if (offset >= data.length) return null;
  const hasMatchLimit = data[offset++]!;
  if (hasMatchLimit === 1) offset += 8;
  else if (hasMatchLimit !== 0) return null;

  if (offset + 16 > data.length) return null;
  return bytesToHex(data.subarray(offset, offset + 16));
}

/**
 * Extract the 16-byte LE clientOrderId hex from a PlaceLimitOrder instruction's data bytes.
 * Layout (from @ellipsis-labs/rise PlaceLimitOrder/codec.ts + OrderPacket/codec.ts):
 *   [0..8)   DISCRIMINANTS.PLACE_LIMIT_ORDER
 *   [8]      0x00 (PostOnly) | 0x01 (Limit)
 *   PostOnly: side(1) priceInTicks(8) numBaseLots(8) clientOrderId(16) slide(1) lastValidSlot Option<u64> orderFlags(1) cancelExisting(1)
 *   Limit:    side(1) priceInTicks(8) numBaseLots(8) selfTradeBehavior(1) matchLimit Option<u64> clientOrderId(16) ...
 */
export function decodePlaceLimitOrderClientOrderIdHex(data: Uint8Array): string | null {
  if (readTag(data) !== PLACE_LIMIT_ORDER_TAG) return null;
  const kind = data[8];
  // [9] side, [10..18) priceInTicks, [18..26) numBaseLots
  if (kind === 0) {
    if (data.length < 26 + 16) return null;
    return bytesToHex(data.subarray(26, 42));
  }
  if (kind === 1) {
    // [26] selfTradeBehavior, [27] matchLimit Option<u64> tag
    if (data.length < 28) return null;
    let offset = 28;
    const hasMatchLimit = data[offset++]!;
    if (hasMatchLimit === 1) offset += 8;
    else if (hasMatchLimit !== 0) return null;
    if (offset + 16 > data.length) return null;
    return bytesToHex(data.subarray(offset, offset + 16));
  }
  return null;
}

export function decodeOrderFilled(event: ParsedPhoenixEvent): DecodedOrderFilled | null {
  if (event.discriminant !== EVENT_DISCRIMINANT.OrderFilled || event.data.length !== 110) {
    return null;
  }
  const side = event.data[9];
  if (side !== 0 && side !== 1) return null;
  const view = new DataView(event.data.buffer, event.data.byteOffset, event.data.byteLength);
  return {
    priceTicks: view.getBigUint64(10, true),
    baseLotsFilled: view.getBigUint64(18, true),
    quoteLotsFilled: view.getBigUint64(26, true),
  };
}

export function decodeSplineFilled(event: ParsedPhoenixEvent): DecodedSplineFilled | null {
  if (event.discriminant !== EVENT_DISCRIMINANT.SplineFilled || event.data.length !== 102) {
    return null;
  }
  const side = event.data[9];
  if (side !== 0 && side !== 1) return null;
  const view = new DataView(event.data.buffer, event.data.byteOffset, event.data.byteLength);
  return {
    priceTicks: view.getBigUint64(10, true),
    baseLotsFilled: view.getBigUint64(18, true),
    quoteLotsFilled: view.getBigUint64(26, true),
  };
}

export function decodeTradeSummary(event: ParsedPhoenixEvent): DecodedTradeSummary | null {
  if (event.discriminant !== EVENT_DISCRIMINANT.TradeSummary || event.data.length !== 106) {
    return null;
  }
  const side = event.data[49]!;
  if (side !== 0 && side !== 1) return null;
  const view = new DataView(event.data.buffer, event.data.byteOffset, event.data.byteLength);
  return {
    side,
    baseLotsFilled: view.getBigUint64(50, true),
    quoteLotsFilled: view.getBigUint64(58, true),
    feeInQuoteLots: view.getBigUint64(66, true),
  };
}

export function decodeAdditionalFeeAccrued(event: ParsedPhoenixEvent): DecodedAdditionalFeeAccrued | null {
  if (event.discriminant !== EVENT_DISCRIMINANT.AdditionalFeeAccrued) {
    return null;
  }
  const hasOrderSeq = event.data[33];
  const view = new DataView(event.data.buffer, event.data.byteOffset, event.data.byteLength);
  if (hasOrderSeq === 0 && event.data.length === 51) {
    return { feeInQuoteLots: view.getBigUint64(43, true) };
  }
  if (hasOrderSeq === 1 && event.data.length === 59) {
    return { feeInQuoteLots: view.getBigUint64(51, true) };
  }
  return null;
}

/**
 * Decode an immutable Phoenix Eternal `PnL` event (discriminant 37, exact length 101 bytes).
 * Layout empirically verified against mainnet `phoenix_eternal.so`:
 *   [0]       u8        discriminant = 37
 *   [1..33)   [u8; 32]  traderAccount pubkey
 *   [33..37)  u32 LE    assetId
 *   [37..53)  [u8; 16]  symbol (ASCII NUL-padded)
 *   [53..61)  i64 LE    realizedPnl (quote lots)
 *   [61..69)  i64 LE    funding/extra field (separate i64, never merged as i128)
 *   [69..77)  i64 LE    baseLotPositionBefore
 *   [77..85)  i64 LE    baseLotPositionAfter
 *   [85..93)  i64 LE    virtualQuoteLotPositionBefore
 *   [93..101) i64 LE    virtualQuoteLotPositionAfter
 */
export function decodePnlEvent(event: ParsedPhoenixEvent): DecodedPnlEvent | null {
  if (event.discriminant !== EVENT_DISCRIMINANT.PnL || event.data.length !== 101) {
    return null;
  }
  const view = new DataView(event.data.buffer, event.data.byteOffset, event.data.byteLength);
  return {
    traderAccount: encodeBase58(event.data.subarray(1, 33)),
    assetId: view.getUint32(33, true),
    realizedPnlQuoteLots: view.getBigInt64(53, true),
    fundingOrExtraQuoteLots: view.getBigInt64(61, true),
    baseLotPositionBefore: view.getBigInt64(69, true),
    baseLotPositionAfter: view.getBigInt64(77, true),
    virtualQuoteLotPositionBefore: view.getBigInt64(85, true),
    virtualQuoteLotPositionAfter: view.getBigInt64(93, true),
  };
}

/**
 * Reconstruct executed Phoenix Eternal instructions and decode confirmed fills,
 * fees, rejections, and matched PlaceMarketOrder clientOrderIds from a Solana
 * `getTransaction(..., { encoding: "json", maxSupportedTransactionVersion: 0 })` payload.
 */
export function extractExecutionFromTransaction(
  tx: SolanaJsonTransaction | null | undefined,
  phoenixProgramId: string,
): ExecutionSummary {
  const txErr = tx?.meta?.err ?? null;
  const rawKeys = tx?.transaction?.message?.accountKeys ?? [];
  const staticKeys = rawKeys.map((k) => (typeof k === "string" ? k : k.pubkey));
  const loadedWritable = tx?.meta?.loadedAddresses?.writable ?? [];
  const loadedReadonly = tx?.meta?.loadedAddresses?.readonly ?? [];
  const accountKeys = [...staticKeys, ...loadedWritable, ...loadedReadonly];

  const topLevelIxs = tx?.transaction?.message?.instructions ?? [];
  const innerGroups = tx?.meta?.innerInstructions ?? [];
  const innerByTopIndex = new Map<number, SolanaJsonInstruction[]>();
  for (const group of innerGroups) {
    innerByTopIndex.set(group.index, group.instructions ?? []);
  }

  const executed: ExecutedInstruction[] = [];
  for (let topIdx = 0; topIdx < topLevelIxs.length; topIdx++) {
    const topIx = topLevelIxs[topIdx]!;
    const prog = accountKeys[topIx.programIdIndex];
    if (prog && typeof topIx.data === "string") {
      try {
        executed.push({
          programAddress: prog,
          data: decodeBase58(topIx.data),
          stackPath: [topIdx],
        });
      } catch {
        // Ignore unparseable non-base58 data
      }
    }

    const inners = innerByTopIndex.get(topIdx);
    if (inners && inners.length > 0) {
      const innerPath: number[] = [];
      for (const innerIx of inners) {
        advanceInnerPath(innerPath, innerIx.stackHeight ?? null);
        const innerProg = accountKeys[innerIx.programIdIndex];
        if (!innerProg || typeof innerIx.data !== "string") continue;
        try {
          executed.push({
            programAddress: innerProg,
            data: decodeBase58(innerIx.data),
            stackPath: [topIdx, ...innerPath],
          });
        } catch {
          // Ignore unparseable inner instruction data
        }
      }
    }
  }

  const workItems: WorkItem[] = [];
  const matchedClientOrderIds: string[] = [];

  for (const ix of executed) {
    if (ix.programAddress !== phoenixProgramId) continue;
    const tag = readTag(ix.data);
    if (tag === null) continue;

    if (tag === LOG_TAG || tag === LOG_EVENT_LENGTHS_TAG) {
      const kind: LogKind = tag === LOG_TAG ? "Log" : "LogEventLengths";
      const payload = ix.data.subarray(8);
      const parentPath = ix.stackPath.slice(0, -1);
      for (let i = workItems.length - 1; i >= 0; i--) {
        if (pathsEqual(workItems[i]!.stackPath, parentPath)) {
          workItems[i]!.logs.push({ kind, data: payload });
          break;
        }
      }
    } else {
      if (tag === PLACE_MARKET_ORDER_TAG || tag === PLACE_LIMIT_ORDER_TAG) {
        const clientOrderIdHex =
          tag === PLACE_MARKET_ORDER_TAG
            ? decodePlaceMarketOrderClientOrderIdHex(ix.data)
            : decodePlaceLimitOrderClientOrderIdHex(ix.data);
        if (clientOrderIdHex) {
          matchedClientOrderIds.push(clientOrderIdHex);
        }
      }
      workItems.push({
        instructionTag: tag,
        instructionData: ix.data,
        stackPath: ix.stackPath,
        logs: [],
      });
    }
  }

  let summaryBaseLots = 0n;
  let summaryQuoteLots = 0n;
  let summaryFeeQuoteLots = 0n;
  let hasTradeSummary = false;

  let fillEventsBaseLots = 0n;
  let fillEventsQuoteLots = 0n;
  let fillEventsCount = 0;

  let additionalFeeQuoteLots = 0n;
  let rejected = false;
  const pnlEvents: DecodedPnlEvent[] = [];
  let fundingSettledEventsCount = 0;

  for (const item of workItems) {
    const events = parseLogGroup(item.logs);
    for (const ev of events) {
      if (ev.discriminant === EVENT_DISCRIMINANT.OrderFilled) {
        const decoded = decodeOrderFilled(ev);
        if (decoded) {
          fillEventsBaseLots += decoded.baseLotsFilled;
          fillEventsQuoteLots += decoded.quoteLotsFilled;
          fillEventsCount++;
        }
      } else if (ev.discriminant === EVENT_DISCRIMINANT.SplineFilled) {
        const decoded = decodeSplineFilled(ev);
        if (decoded) {
          fillEventsBaseLots += decoded.baseLotsFilled;
          fillEventsQuoteLots += decoded.quoteLotsFilled;
          fillEventsCount++;
        }
      } else if (ev.discriminant === EVENT_DISCRIMINANT.TradeSummary) {
        const decoded = decodeTradeSummary(ev);
        if (decoded) {
          hasTradeSummary = true;
          summaryBaseLots += decoded.baseLotsFilled;
          summaryQuoteLots += decoded.quoteLotsFilled;
          summaryFeeQuoteLots += decoded.feeInQuoteLots;
        }
      } else if (ev.discriminant === EVENT_DISCRIMINANT.AdditionalFeeAccrued) {
        const decoded = decodeAdditionalFeeAccrued(ev);
        if (decoded) {
          additionalFeeQuoteLots += decoded.feeInQuoteLots;
        }
      } else if (ev.discriminant === EVENT_DISCRIMINANT.PnL) {
        const decoded = decodePnlEvent(ev);
        if (decoded) {
          pnlEvents.push(decoded);
        }
      } else if (ev.discriminant === EVENT_DISCRIMINANT.TraderFundingSettled && ev.data.length === 77) {
        fundingSettledEventsCount++;
      } else if (ev.discriminant === EVENT_DISCRIMINANT.OrderRejected && ev.data.length === 70) {
        rejected = true;
      }
    }
  }

  const baseLotsFilled = hasTradeSummary ? summaryBaseLots : fillEventsBaseLots;
  const quoteLotsFilled = hasTradeSummary ? summaryQuoteLots : fillEventsQuoteLots;
  const feeInQuoteLots = summaryFeeQuoteLots + additionalFeeQuoteLots;

  return {
    txErr,
    baseLotsFilled,
    quoteLotsFilled,
    feeInQuoteLots,
    fillEventsCount,
    rejected,
    hasTradeSummary,
    matchedClientOrderIds,
    pnlEvents,
    fundingSettledEventsCount,
  };
}
