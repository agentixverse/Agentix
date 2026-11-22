// Pure, deterministic measurement helpers for 9.6a. No network calls, no side effects.
//
// Every function takes plain numbers in and returns plain numbers/strings out,
// so a recorded testnet run can be re-scored offline without a host or a venue.

export type EntrySample = {
  side: "buy" | "sell";
  fillPrice: number;
  quoteBid: number;
  quoteAsk: number;
  decidedAtMs: number;
  filledAtMs: number;
};

const sortedCopy = (values: readonly number[]): number[] => [...values].sort((a, b) => a - b);

/** Exact median of a sorted copy. Empty input is 0 (no measurement, not a guess). */
export function median(values: readonly number[]): number {
  const s = sortedCopy(values);
  if (s.length === 0) return 0;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Percentile by linear interpolation on a sorted copy (the `p`-quantile sits at
 * rank `p * (n - 1)`, between the surrounding order statistics). `p` outside
 * [0, 1] clamps to the ends. Empty input is 0.
 */
export function percentile(values: readonly number[], p: number): number {
  const s = sortedCopy(values);
  if (s.length === 0) return 0;
  if (s.length === 1) return s[0]!;
  const rank = Math.min(1, Math.max(0, p)) * (s.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return s[lo]! + (s[hi]! - s[lo]!) * (rank - lo);
}

export function computeSlippageAndDelay(entries: readonly EntrySample[]): {
  count: number;
  medianSlippageVsMidBps: number;
  medianSlippageVsAskOrBidBps: number;
  medianDelayMs: number;
  p95DelayMs: number;
  meanSpreadBps: number;
  worseThanTouchCount: number;
  decision22Summary: string;
} {
  if (entries.length === 0) {
    return {
      count: 0,
      medianSlippageVsMidBps: 0,
      medianSlippageVsAskOrBidBps: 0,
      medianDelayMs: 0,
      p95DelayMs: 0,
      meanSpreadBps: 0,
      worseThanTouchCount: 0,
      decision22Summary: "n=0: no live entries recorded; decision 22 undecided",
    };
  }
  const vsMid: number[] = [];
  const vsTouch: number[] = [];
  const delays: number[] = [];
  const spreads: number[] = [];
  let worseThanTouchCount = 0;
  for (const e of entries) {
    const mid = (e.quoteBid + e.quoteAsk) / 2;
    if (e.side === "buy") {
      vsMid.push(((e.fillPrice - mid) / mid) * 10_000);
      vsTouch.push(((e.fillPrice - e.quoteAsk) / e.quoteAsk) * 10_000);
      if (e.fillPrice > e.quoteAsk) worseThanTouchCount++;
    } else {
      vsMid.push(((mid - e.fillPrice) / mid) * 10_000);
      vsTouch.push(((e.quoteBid - e.fillPrice) / e.quoteBid) * 10_000);
      if (e.fillPrice < e.quoteBid) worseThanTouchCount++;
    }
    delays.push(Math.max(0, e.filledAtMs - e.decidedAtMs));
    spreads.push(((e.quoteAsk - e.quoteBid) / mid) * 10_000);
  }
  const medianSlippageVsMidBps = median(vsMid);
  const medianSlippageVsAskOrBidBps = median(vsTouch);
  const p95DelayMs = percentile(delays, 0.95);
  // Decision 22 (limits at mid vs at the touch) is decided from the fills: a
  // median fill at/inside the touch favours placing at the quote; one through
  // the touch favours the ask/bid. The summary carries the numbers either way.
  const touchVerdict =
    medianSlippageVsAskOrBidBps <= 0
      ? "fills at or better than the touch: limits at the quote are supported by the fills"
      : "fills through the touch on median: limits at the ask/bid are supported by the fills";
  return {
    count: entries.length,
    medianSlippageVsMidBps,
    medianSlippageVsAskOrBidBps,
    medianDelayMs: median(delays),
    p95DelayMs,
    meanSpreadBps: spreads.reduce((a, b) => a + b, 0) / spreads.length,
    worseThanTouchCount,
    decision22Summary:
      `n=${entries.length} medianSlippageVsMid=${medianSlippageVsMidBps.toFixed(2)}bps ` +
      `medianVsTouch=${medianSlippageVsAskOrBidBps.toFixed(2)}bps ` +
      `worseThanTouch=${worseThanTouchCount} p95Delay=${p95DelayMs.toFixed(1)}ms: ${touchVerdict}`,
  };
}

export function computeRoomGaps(
  timestampsMs: readonly number[],
  outlierMultiplier = 2,
): {
  samples: number;
  gaps: number;
  medianGapMs: number;
  p95GapMs: number;
  maxGapMs: number;
  spreadMs: number;
  outliersMs: number[];
} {
  const t = sortedCopy(timestampsMs);
  const diffs: number[] = [];
  for (let i = 1; i < t.length; i++) diffs.push(t[i]! - t[i - 1]!);
  const medianGapMs = median(diffs);
  const p95GapMs = percentile(diffs, 0.95);
  const maxGapMs = diffs.length ? Math.max(...diffs) : 0;
  return {
    samples: t.length,
    gaps: diffs.length,
    medianGapMs,
    p95GapMs,
    maxGapMs,
    spreadMs: p95GapMs - medianGapMs,
    outliersMs: medianGapMs > 0 ? diffs.filter((g) => g > medianGapMs * outlierMultiplier) : [],
  };
}

export function compareGateWait(
  retryAfterMs: number | null,
  observedWaitMs: number,
  maxMs = 300_000,
): { expectedMs: number | null; observedMs: number; deltaMs: number | null; withinTolerance: boolean } {
  if (retryAfterMs !== null) {
    const expectedMs = Math.min(retryAfterMs, maxMs);
    return {
      expectedMs,
      observedMs: observedWaitMs,
      deltaMs: observedWaitMs - expectedMs,
      withinTolerance: observedWaitMs >= expectedMs - 100 && observedWaitMs <= expectedMs + 5000,
    };
  }
  // No Retry-After from the venue: the gate's own fallback starts at 1s and
  // doubles to at most 60s (errors.mdx rule 8), so 0.9s..65s is the window.
  return {
    expectedMs: null,
    observedMs: observedWaitMs,
    deltaMs: null,
    withinTolerance: observedWaitMs >= 900 && observedWaitMs <= 65_000,
  };
}

export type ReportRow = { claim: string; specRule: string; observed: string; number: string; date: string };

const cell = (v: string): string => v.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** One row per claim (build-plan :1678): claim | spec rule | what the testnet did | number | date. */
export function formatReportTable(rows: readonly ReportRow[]): string {
  const lines = [
    "| Claim | Spec rule | What the testnet did | Number | Date |",
    "|---|---|---|---|---|",
    ...rows.map(
      (r) => `| ${cell(r.claim)} | ${cell(r.specRule)} | ${cell(r.observed)} | ${cell(r.number)} | ${cell(r.date)} |`,
    ),
  ];
  return lines.join("\n");
}
