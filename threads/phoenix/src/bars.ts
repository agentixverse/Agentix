/**
 * Phoenix public candle data via plain `fetch` (no @ellipsis-labs/rise API/Zod imports).
 *
 * Live endpoint: GET https://perp-api.phoenix.trade/v1/candles_v2/{ticker}?timeframe={interval}&from={from}&to={to}&limit=1000&includePartial=false
 * - `from`/`to` are epoch MILLISECONDS (verified live: seconds yields empty bars; ms returns data).
 * - Response bars are oldest-first: {time, open, high, low, close, volume, isFinal, ...mark*...}.
 * - Pagination: `page.hasMore` + `page.nextCursor`. Follow-up pages are cursor-only
 *   (`?cursor=...` and only `enableCache` may also be sent). If hasMore has no cursor,
 *   step `from` by one bar past the last returned bar.
 *
 * Verified live intervals (2026-12-08): 1m, 5m, 15m, 30m, 1h, 4h, 1d (200 with bars).
 * 1s returns 200 but empty bars; 1w, 2h, 1M, 1y return 400. Declared intervals match the 7 verified.
 */

export const PHOENIX_API_BASE = "https://perp-api.phoenix.trade";
export const PHOENIX_CANDLES_PATH = "/v1/candles_v2";
export const PHOENIX_MARKETS_PATH = "/v1/view/exchange/markets";
export const PHOENIX_FUNDING_PATH = "/v1/funding/overview";

const BAR_UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** Intervals verified live against https://perp-api.phoenix.trade/v1/candles_v2 (200 with bars); declared in agx.json. */
export const VERIFIED_INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;

export function isVerifiedInterval(interval: string): boolean {
  return (VERIFIED_INTERVALS as readonly string[]).includes(interval);
}

/** Duration of a bar interval (e.g. "1m", "1h", "1d") in milliseconds. */
export function msOfInterval(interval: string): number {
  return Number(interval.slice(0, -1)) * (BAR_UNITS[interval.slice(-1)] ?? Number.NaN);
}

export interface VenueCandle {
  time?: unknown;
  open?: unknown;
  high?: unknown;
  low?: unknown;
  close?: unknown;
  volume?: unknown;
  isFinal?: unknown;
  markClose?: unknown;
}

export interface BarItem {
  time: number;
  visible_at: number;
  body: { open: number; high: number; low: number; close: number; volume: number | null };
}

function toFiniteNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Map one venue candle to a bar item, or null when it must be dropped.
 * Keeps only closed candles (`isFinal === true`) with `time < end`.
 * `body` NEVER carries a `time` key (tool.bars.output has additionalProperties:false).
 * Missing/non-finite `volume` maps to `null`.
 */
export function candleToBarItem(candle: VenueCandle, ms: number, end: number): BarItem | null {
  if (candle?.isFinal !== true) return null;
  const time = toFiniteNumber(candle.time);
  if (time === null || time >= end) return null;
  const open = toFiniteNumber(candle.open);
  const high = toFiniteNumber(candle.high);
  const low = toFiniteNumber(candle.low);
  const close = toFiniteNumber(candle.close);
  if (open === null || high === null || low === null || close === null) return null;
  // volume: finite number kept, missing/null/non-finite -> null
  const volume = typeof candle.volume === "number" && Number.isFinite(candle.volume) ? candle.volume : null;
  return { time, visible_at: time + ms, body: { open, high, low, close, volume } };
}

/** Oldest-first mapping of raw venue candles, strictly closed and before `end`. */
export function candlesToBarItems(candles: unknown[], ms: number, end: number): BarItem[] {
  if (!Array.isArray(candles)) return [];
  const out: BarItem[] = [];
  for (const c of candles) {
    const item = candleToBarItem(c as VenueCandle, ms, end);
    if (item) out.push(item);
  }
  return out;
}

export interface CandlesPage {
  bars: VenueCandle[];
  hasMore: boolean;
  nextCursor: string | null;
}

export function parseCandlesPage(body: unknown): CandlesPage {
  const obj = (body ?? {}) as { bars?: unknown; page?: { hasMore?: unknown; nextCursor?: unknown } };
  if (!Array.isArray(obj.bars)) throw new Error("venue candles response is missing the bars array");
  const bars = obj.bars as VenueCandle[];
  const page = obj.page ?? {};
  const hasMore = page.hasMore === true;
  const nextCursor = typeof page.nextCursor === "string" && page.nextCursor ? page.nextCursor : null;
  return { bars, hasMore, nextCursor };
}

/** Cursor-only URL for follow-up pages (venue only accepts `cursor` + optional `enableCache`). */
export function candleCursorUrl(ticker: string, cursor: string): string {
  return `${PHOENIX_API_BASE}${PHOENIX_CANDLES_PATH}/${encodeURIComponent(ticker)}?cursor=${encodeURIComponent(cursor)}`;
}

/** First-page URL: from/to in epoch milliseconds, 1000 bars per page, closed bars only. */
export function candlePageUrl(ticker: string, interval: string, from: number, to: number): string {
  const qs = new URLSearchParams({
    timeframe: interval,
    from: String(from),
    to: String(to),
    limit: "1000",
    includePartial: "false",
  });
  return `${PHOENIX_API_BASE}${PHOENIX_CANDLES_PATH}/${encodeURIComponent(ticker)}?${qs.toString()}`;
}

export type FetchFn = (url: string) => Promise<unknown>;

/**
 * Fetch all closed bars in [from, to) for one ticker, oldest-first, following
 * pagination (`page.hasMore`/`page.nextCursor`, stepping `from` when no cursor).
 * `fetchJson(url)` must return parsed JSON or throw (worker wraps errors as venue_down).
 */
export async function fetchVenueBars(
  fetchJson: FetchFn,
  ticker: string,
  interval: string,
  from: number,
  to: number,
): Promise<BarItem[]> {
  const ms = msOfInterval(interval);
  const items: BarItem[] = [];
  const seen = new Set<number>();
  let url: string | null = candlePageUrl(ticker, interval, from, to);
  let guard = 0;
  while (url && guard < 64) {
    guard++;
    const page = parseCandlesPage(await fetchJson(url));
    for (const item of candlesToBarItems(page.bars, ms, to)) {
      if (item.time < from) continue;
      if (!seen.has(item.time)) {
        seen.add(item.time);
        items.push(item);
      }
    }
    if (!page.hasMore) break;
    if (page.nextCursor) {
      url = candleCursorUrl(ticker, page.nextCursor);
    } else {
      // No cursor: step `from` past the last bar so the next page advances.
      const last = items[items.length - 1];
      if (!last) break;
      const nextFrom = last.time + ms;
      if (nextFrom >= to) break;
      url = candlePageUrl(ticker, interval, nextFrom, to);
    }
  }
  items.sort((a, b) => a.time - b.time);
  return items;
}

/** Format a positive finite number as the decimal string of tool.mark.output. */
export function markNumberToString(v: unknown): string | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  // Shortest round-trip decimal; expand scientific notation (tiny marks like 1e-7).
  let s = String(v);
  if (/[eE]/.test(s)) {
    s = v.toFixed(18).replace(/0+$/, "").replace(/\.$/, "");
  }
  return /^\d+(\.\d{1,18})?$/.test(s) ? s : null;
}

export interface VenueMark {
  mark: string;
  /** The close of the latest closed 1m bar, epoch ms. */
  as_of: number;
}

/**
 * Fresh mark from the latest closed 1m candle's `markClose` (the venue has no
 * dedicated mark endpoint; funding-overview points are up to an hour stale).
 * Returns null when no recent closed bar exists.
 */
export async function fetchVenueMark(fetchJson: FetchFn, ticker: string): Promise<VenueMark | null> {
  const now = Date.now();
  const url = candlePageUrl(ticker, "1m", now - 5 * 60_000, now);
  const page = parseCandlesPage(await fetchJson(url));
  const closed = page.bars.filter((b) => b.isFinal === true && typeof b.time === "number");
  const last = closed[closed.length - 1];
  if (!last || typeof last.time !== "number") return null;
  const mark = markNumberToString(last.markClose);
  if (!mark) return null;
  return { mark, as_of: last.time + 60_000 };
}

/** Items newest-first for the tool output, with an optional `next` exclusive `to` paging back in time. */
export function newestFirstToolItems(oldestFirst: BarItem[], limit?: number): { items: BarItem[]; next?: number } {
  const newest = [...oldestFirst].reverse();
  if (typeof limit === "number" && Number.isFinite(limit) && limit > 0 && newest.length > limit) {
    const page = newest.slice(0, Math.floor(limit));
    const oldest = page[page.length - 1];
    return oldest ? { items: page, next: oldest.time } : { items: page };
  }
  return { items: newest };
}

/** A room's message from oldest-first items: newest `last`, newest first, via the kit `barList`. */
export function roomMessage<T>(items: BarItem[], last: number, barListFn: (items: BarItem[], last: number) => [unknown, unknown]): [unknown, unknown] {
  return barListFn(items, last);
}
