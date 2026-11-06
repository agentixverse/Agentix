// The paper venue's fill functions are plain JavaScript, since they run in its sandbox. A test's engine uses them too.
declare module "*/paper-venue/logic/fill.js" {
  export const cantSimulate: (kind: string, opensSide?: string) => string | null;
  export const decimal: (n: bigint) => string;
  export const e18: (value: string | number) => bigint;
  export const feeOf: (amount: bigint, bps: number) => bigint;
  export const firedAtQuote: (order: object, quote: object) => bigint | null;
  export const firedInBar: (order: object, bar: readonly number[]) => bigint | null;
  export const notional: (units: bigint, unitDecimals: number, price: bigint, quoteDecimals: number, roundUp: boolean) => bigint;
  export const quoteProblem: (quote: object, now: number, maxAgeMs: number) => string | null;
  export const settle: (c: { units: bigint; decimals: number; price: bigint; quoteDecimals: number; side: string; feeBps: number; feeIn: string }) => { needs: bigint; needsAsset: "quote" | "base"; fee: bigint; feeAsset: "quote" | "base"; base: bigint; quote: bigint };
  export const slipped: (price: bigint, bps: number, side: string) => bigint;
  export const volumeCap: (units: bigint, decimals: number, volume: number, shareBps: number) => bigint;
  export const walkBook: (depth: object, side: string, units: bigint, decimals: number) => { units: bigint; price: bigint } | null;
}
