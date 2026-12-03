// The paper venue's fill functions are plain JavaScript, since they run in its sandbox. A test's engine uses them too.
declare module "*/threads/kit/fill.js" {
  export const decimal: (n: bigint) => string;
  export const e18: (value: string | number) => bigint;
  export const ceilLimit: (price: string, askward: boolean) => bigint;
  export const feeOf: (amount: bigint, bps: number) => bigint;
  export const firedAtQuote: (order: object, quote: object, slippageBps: number, words: { openSide: string; closeSide: string }) => bigint | null;
  export const firedInBar: (order: object, bar: readonly (number | null)[], slippageBps: number, words: { openSide: string; closeSide: string }) => bigint | null;
  export const firstTouched: (smallBars: readonly (readonly (number | null)[])[], loLevel: string, hiLevel: string) => "low" | "high" | null;
  export const losesMore: (priceA: string, priceB: string, side: string, words: { openSide: string; closeSide: string }) => "a" | "b";
  export const notional: (units: bigint, unitDecimals: number, price: bigint, quoteDecimals: number, roundUp: boolean) => bigint;
  export const quoteProblem: (quote: object, now: number, maxAgeMs: number) => string | null;
  export const moneyOf: (mode: string) => (c: { units: bigint; decimals: number; price: bigint; quoteDecimals: number; side: string; words: { openSide: string; closeSide: string }; feeBps: number; feeIn: string }) => { needs: bigint; needsAsset: "quote" | "base"; fee: bigint; feeAsset: "quote" | "base"; base: bigint; quote: bigint };
  export const slipped: (price: bigint, bps: number, askward: boolean) => bigint;
  export const volumeCap: (units: bigint, decimals: number, volume: number | null, shareBps: number) => bigint;
  export const walkBook: (depth: object, askward: boolean, units: bigint, decimals: number) => { units: bigint; price: bigint } | null;
}
declare module "*/binance-testnet/logic/binance.js" {
  export const barsFrom: (klines: unknown[][], stepMs: number, from: number, to: number, now: number) => number[][];
  export const decimalOf: (amount: string | bigint, decimals: number) => string;
  export const instrumentOf: (s: unknown) => unknown;
  export const reportFrom: (id: string, order: unknown, trades: unknown[], qty: { amount: string; asset: string; decimals: number }) => { filled: unknown; state: string; price?: string; fee?: unknown; moved: { amount: string; asset: string; decimals: number }[] };
  export const statementFrom: (account: unknown, open: unknown[], began: number, listOf: (symbol: string) => readonly string[], trades?: unknown[]) => unknown;
  export const changedTradeSymbols: (prev: Map<string, bigint> | null, next: Map<string, bigint>, symbols: { symbol: string; baseAsset: string; quoteAsset: string }[], limit?: number) => string[];
  export const clockTickAt: (at: number | { time?: number } | undefined, now?: number) => number;
  export const createClockBackoff: () => { ready: (key: string, at: number) => boolean; ok: (key: string) => void; fail: (key: string, at: number, error?: { kind?: string; retry_after_ms?: number } | null) => void };
  export const units: (decimal: string, decimals?: number) => bigint;
  export const whyFrom: (status: number, retrySeconds: number, body: unknown) => { kind: string; retry_after_ms?: number } | null;
  export const orderRequest: (a: any, symbol: string) => { method: string; path: string; params: Record<string, string> };
  export const reportFromOco: (id: string, list: unknown, legOrders: unknown[], trades: unknown[], qty: { amount: string; asset: string; decimals: number }) => { filled: unknown; state: string; price?: string; fee?: unknown; moved: { amount: string; asset: string; decimals: number }[] };
}
